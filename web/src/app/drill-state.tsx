/**
 * Drill state of the Control_Room tab (design "Drill state and refresh" and "Scenario cache").
 * Mounts inside the live state provider and uses its Data_Source event stream, so no second Socket
 * is opened (2.8). Discovery runs once; while Drill_Off (pending, failed or absent) no DrillSource
 * exists and no Drill_API request is made (1.4, 1.5, 1.6).
 *
 * Reads: one timer re-armed after each read, a read when the tab becomes visible, after a start or
 * end, and on a pushed `opened` or `closed` (2.1, 2.5, 2.6, 2.7). Every Run applied gets a new
 * sequence number and a reply is applied only if it answers the newest request, so a late older
 * reply never overwrites a newer Run. A read asked for while one is in flight runs once after it.
 * An `unauthorized` error (renewal failed, the session shows its notice) raises no drill alert.
 */
import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Session } from "../auth/session";
import { useDataSource } from "../data/data-source";
import {
  type DrillResult,
  type DrillRun,
  type DrillScenario,
  type DrillSource,
} from "../data/drill-source";
import { loadDrillConfig, type DrillConfigState } from "../data/live/drill-config";
import { createLiveDrillSource } from "../data/live/drill-source";
import {
  drillStepState,
  findDrillIncident,
  EMPTY_FIRING_RECORD,
  checkReadTransition,
  checkStepTransition,
  markFired,
  isActiveRun,
  isSettlingRun,
  pollIntervalMs,
  type FiringRecord,
  type StepBaseline,
  type DrillIncidentInput,
  type DrillStepState,
} from "../state/drill-cadence";
import { useOptionalLiveState, type LiveState } from "./live-state";
import { introPlayer } from "./intro-player";

export type DrillScenarioState =
  | { readonly status: "idle" }
  | { readonly status: "loading" }
  | { readonly status: "loaded"; readonly scenarios: readonly DrillScenario[] }
  | { readonly status: "error" };

export interface DrillState {
  /** Drill_On: Drill_Config was read and is valid. False while pending (1.4). */
  readonly on: boolean;
  /** `callMode` as read; map it with `callNotice` (1.7). */
  readonly callMode: unknown;
  /** Valid https Audio_Url from the Drill_Config; undefined when missing or invalid (virtual-phone 2.2). */
  readonly operatorAudioUrl?: string | undefined;
  /** Latest Run; undefined when none or before the first read has finished. */
  readonly run: DrillRun | undefined;
  /** The Drill_Scenarios once loaded, else undefined. */
  readonly scenarios: readonly DrillScenario[] | undefined;
  readonly scenarioState: DrillScenarioState;
  /** True when the latest status read failed; the last Run is kept (10.5, 10.6). */
  readonly stale: boolean;
  /** Browser ms of the last good read; undefined before the first. */
  readonly lastReadAt: number | undefined;
  /** One immediate read (10.7). */
  refresh(): void;
  /** Loads the Drill_Scenarios if not yet tried; used when the Start_Dialog opens (4.1). */
  ensureScenarios(): void;
  /** Retry after a failed load (10.3, 10.4). */
  retryScenarios(): void;
  /** Sends start; on success the Run is applied at once and a read follows (2.6). */
  start(scenarioId: string): Promise<DrillResult<DrillRun>>;
  /** Sends end for the Run; on success the Run is applied at once and a read follows (2.6). */
  end(runId: string): Promise<DrillResult<DrillRun>>;
  /** Fault-on notice is showing (14.1); closes on Socket `opened` or when the Run leaves `injecting` (14.4). */
  readonly noticeVisible: boolean;
  closeNotice(): void;
  /** Counts up each time the Result_Popover should open (15.6); the UI opens on a change. */
  readonly resultPopoverRequest: number;
  /** Counts up each time the Running_Popover should open at step 2 (16.8); the UI opens on a change. */
  readonly runningPopoverRequest: number;
  /** Run ids whose Result_Popover was closed with ✕ in this tab session (15.2). */
  readonly dismissedRunIds: ReadonlySet<string>;
  dismissResult(runId: string): void;
  /** The Drill_Control reports whether the Start_Dialog is open; popovers do not open over it (15.6, 16.8). */
  setDialogOpen(open: boolean): void;
}

const DISMISSED_KEY = "sirenus.drill.dismissedRuns";
const DISMISSED_MAX = 50;

function readDismissed(): ReadonlySet<string> {
  try {
    const raw = window.sessionStorage.getItem(DISMISSED_KEY);
    const parsed: unknown = raw === null ? [] : JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((v): v is string => typeof v === "string").slice(-DISMISSED_MAX));
  } catch {
    return new Set();
  }
}

function writeDismissed(ids: ReadonlySet<string>): void {
  try {
    window.sessionStorage.setItem(DISMISSED_KEY, JSON.stringify([...ids].slice(-DISMISSED_MAX)));
  } catch {
    // Storage blocked: the chip may come back after a reload; harmless.
  }
}

const DrillStateContext = createContext<DrillState | undefined>(undefined);

export function useDrillState(): DrillState {
  const state = useContext(DrillStateContext);
  if (state === undefined) throw new Error("useDrillState needs a DrillStateProvider");
  return state;
}

/** For the Shell, which also renders without a provider (Drill_Off). */
export function useOptionalDrillState(): DrillState | undefined {
  return useContext(DrillStateContext);
}

/**
 * Opt-in "open on load" for fixture mode only (design "Fixture mode"). Only the fixture entry
 * provides a value, through `AppDeps.drill`; the live Web_App never does, so nothing opens on load.
 */
export interface DrillInitialOpen {
  /** `popover` is the Running_Popover; `result` the Result_Popover; `notice` the fault-on notice. */
  readonly surface: "dialog" | "popover" | "result" | "notice";
  /** Dialog: send start once the scenarios are loaded, so a refusal alert shows without a click. */
  readonly autoStart?: boolean;
  /** Popover: send End fault once, so its failure shows without a click. */
  readonly autoEnd?: boolean;
  /** One extra read after the first good read, so a failing source shows the stale line. */
  readonly refreshOnce?: boolean;
}

export const DrillInitialOpenContext = createContext<DrillInitialOpen | undefined>(undefined);

export function useDrillInitialOpen(): DrillInitialOpen | undefined {
  return useContext(DrillInitialOpenContext);
}

/**
 * Drill_Incident and step state (design "Step state and Drill_Incident", 16.2 to 16.4). Read only:
 * maps the live incident store to `DrillIncidentInput` and never writes to it. `occurredAt` comes from
 * the list summary, else the `opened` event's `sourceOccurredAt`; an incident with neither is skipped.
 */
export function useDrillStep(): {
  readonly incident: DrillIncidentInput | undefined;
  readonly step: DrillStepState;
} {
  const { run } = useDrillState();
  return useStepFor(run, useOptionalLiveState());
}

const NO_SUMMARIES: LiveState["summaries"] = {};

function useStepFor(
  run: DrillRun | undefined,
  live: Pick<LiveState, "store" | "summaries"> | undefined,
): {
  readonly incident: DrillIncidentInput | undefined;
  readonly step: DrillStepState;
} {
  const store = live?.store;
  const summaries = live?.summaries ?? NO_SUMMARIES;
  return useMemo(() => {
    const inputs: DrillIncidentInput[] = [];
    for (const record of Object.values(store?.incidents ?? {})) {
      const opened = record.events.find((e) => e.type === "opened");
      const fromEvent = typeof opened?.sourceOccurredAt === "string" ? opened.sourceOccurredAt : undefined;
      const occurredAt = summaries[record.id]?.occurredAt ?? fromEvent;
      if (occurredAt === undefined) continue;
      inputs.push({
        id: record.id,
        status: record.status,
        occurredAt,
        events: record.events.map((e) => ({ type: e.type, at: e.at, seq: e.seq, channel: e.channel })),
      });
    }
    return { incident: findDrillIncident(run, inputs), step: drillStepState(run, inputs) };
  }, [run, store, summaries]);
}

export interface DrillStateProviderProps {
  readonly session: Pick<Session, "getAccessToken" | "renew">;
  /** Injectable for tests and fixture mode; defaults to the `/drill.json` fetch. */
  readonly loadConfig?: () => Promise<DrillConfigState>;
  /** Injectable for tests and fixture mode; defaults to the live DrillSource. */
  readonly createSource?: (config: Extract<DrillConfigState, { status: "on" }>) => DrillSource;
  readonly children?: ReactNode;
}

function tabHidden(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "hidden";
}

export function DrillStateProvider(props: DrillStateProviderProps) {
  const dataSource = useDataSource();
  const { session, loadConfig, createSource } = props;

  const [config, setConfig] = useState<DrillConfigState | undefined>(undefined);
  const [run, setRun] = useState<DrillRun | undefined>(undefined);
  const [stale, setStale] = useState(false);
  const [lastReadAt, setLastReadAt] = useState<number | undefined>(undefined);
  const [scenarioState, setScenarioState] = useState<DrillScenarioState>({ status: "idle" });
  const [hidden, setHidden] = useState(tabHidden);
  // Bumped after every read so the timer is re-armed (one timer, never an overlapping interval).
  const [tick, setTick] = useState(0);
  const [firstReadDone, setFirstReadDone] = useState(false);
  const [noticeVisible, setNoticeVisible] = useState(false);
  const [resultPopoverRequest, setResultPopoverRequest] = useState(0);
  const [runningPopoverRequest, setRunningPopoverRequest] = useState(0);
  const [dismissedRunIds, setDismissedRunIds] = useState<ReadonlySet<string>>(readDismissed);
  // Read only (8.3). Without a live state (tests) there are no incidents and the store counts as loaded.
  const live = useOptionalLiveState();
  const storeLoaded = live === undefined ? true : live.store.listLoaded;
  const { step } = useStepFor(run, live);

  // Firing record and baselines live in refs: they are read inside async reads and effects (14.3, 16.9).
  const recordRef = useRef<FiringRecord>(EMPTY_FIRING_RECORD);
  const previousRef = useRef<{ readonly run: DrillRun | undefined } | undefined>(undefined);
  const baselineRef = useRef<StepBaseline | undefined>(undefined);
  const dialogOpenRef = useRef(false);

  const aliveRef = useRef(true);
  const seqRef = useRef(0);
  const inFlightRef = useRef(false);
  const againRef = useRef(false);
  const scenarioRef = useRef<DrillScenarioState["status"]>("idle");
  const sourceRef = useRef<DrillSource | undefined>(undefined);
  const discoveryRef = useRef<Promise<DrillConfigState> | undefined>(undefined);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  // Discovery: once per page load, no retry (1.1). StrictMode re-runs the effect, not the request.
  useEffect(() => {
    discoveryRef.current ??= (loadConfig ?? loadDrillConfig)();
    let current = true;
    void discoveryRef.current.then((c) => {
      if (current) setConfig(c);
    });
    return () => {
      current = false;
    };
  }, [loadConfig]);

  const on = config?.status === "on";
  const drillApiUrl = config?.status === "on" ? config.drillApiUrl : undefined;
  const callMode = config?.status === "on" ? config.callMode : undefined;
  const operatorAudioUrl = config?.status === "on" ? config.operatorAudioUrl : undefined;

  // The DrillSource exists only while Drill_On (1.6).
  const source = useMemo<DrillSource | undefined>(() => {
    if (config?.status !== "on") return undefined;
    if (createSource) return createSource(config);
    return createLiveDrillSource({
      drillApiUrl: config.drillApiUrl,
      session,
      ...(session.renew ? { renewToken: session.renew.bind(session) } : {}),
    });
    // `config` is stable once set; `drillApiUrl` keys the memo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drillApiUrl, session, createSource]);
  sourceRef.current = source;

  const loadScenarios = useCallback(async (from: "idle" | "idle-or-error") => {
    const src = sourceRef.current;
    if (src === undefined) return;
    const status = scenarioRef.current;
    if (status === "loading" || status === "loaded") return;
    if (status === "error" && from === "idle") return;
    scenarioRef.current = "loading";
    setScenarioState({ status: "loading" });
    const r = await src.listScenarios();
    if (!aliveRef.current) return;
    if (r.ok) {
      scenarioRef.current = "loaded";
      setScenarioState({ status: "loaded", scenarios: r.value });
    } else if (r.error.kind === "unauthorized") {
      // Not cached and no alert: the session notice says why. A later open or Retry tries again.
      scenarioRef.current = "idle";
      setScenarioState({ status: "idle" });
    } else {
      scenarioRef.current = "error";
      setScenarioState({ status: "error" });
    }
  }, []);

  /** Checks the notice and failed-result triggers for a Run now applied, then records it as previous. */
  const detectTransition = useCallback((next: DrillRun | undefined, fromStart: boolean) => {
    const previous = previousRef.current ?? (fromStart ? { run: undefined } : undefined);
    const result = checkReadTransition({
      previous,
      next,
      record: recordRef.current,
      gate: { tabVisible: !tabHidden(), dialogOpen: dialogOpenRef.current },
    });
    recordRef.current = result.record;
    previousRef.current = { run: next };
    if (result.showNotice) setNoticeVisible(true);
    if (result.openResultPopover) setResultPopoverRequest((n) => n + 1);
  }, []);

  const read = useCallback(async () => {
    if (sourceRef.current === undefined || !aliveRef.current) return;
    if (tabHidden()) return; // 2.4
    if (inFlightRef.current) {
      againRef.current = true;
      return;
    }
    inFlightRef.current = true;
    try {
      do {
        againRef.current = false;
        const src = sourceRef.current;
        if (src === undefined) return;
        const seq = ++seqRef.current;
        const r = await src.listRuns({ limit: 1 });
        if (!aliveRef.current) return;
        // A newer request or applied Run makes this reply stale: drop it, change nothing.
        if (seq !== seqRef.current) continue;
        if (r.ok) {
          const latest = r.value[0];
          detectTransition(latest, false);
          setRun(latest);
          setStale(false);
          setLastReadAt(Date.now());
          if (latest !== undefined) void loadScenarios("idle"); // 4.1
        } else if (r.error.kind !== "unauthorized") {
          setStale(true); // the last Run stays (10.5)
        }
      } while (againRef.current);
    } finally {
      inFlightRef.current = false;
      if (aliveRef.current) {
        setFirstReadDone(true);
        setTick((t) => t + 1);
      }
    }
  }, [loadScenarios, detectTransition]);

  const applyRun = useCallback(
    (next: DrillRun) => {
      seqRef.current += 1; // older in-flight reads are dropped
      detectTransition(next, true); // a Run first applied from a start reply is a transition (14.1)
      setRun(next);
    },
    [detectTransition],
  );

  // Step-2 popover: evaluated on every change of the step state, Run or incident store, so a Socket
  // `acked` counts too. The baseline waits for the first drill read and the first store load (16.8, 16.9).
  useEffect(() => {
    if (!on) return;
    const result = checkStepTransition({
      baseline: baselineRef.current,
      firstReadDone,
      firstStoreLoaded: storeLoaded,
      run,
      step,
      record: recordRef.current,
      gate: { tabVisible: !tabHidden(), dialogOpen: dialogOpenRef.current },
    });
    baselineRef.current = result.baseline;
    recordRef.current = result.record;
    if (result.openRunningPopover) setRunningPopoverRequest((n) => n + 1);
  }, [on, firstReadDone, storeLoaded, run, step]);

  // The notice closes when the Run leaves `injecting` (14.4); Socket `opened` closes it below.
  const injecting = run?.phase === "injecting";
  useEffect(() => {
    if (!injecting) setNoticeVisible(false);
  }, [injecting]);

  // Fixture mode only: show the notice for the first `injecting` Run as if it had just been seen,
  // and record it as fired so a later read does not fire it again.
  const noticeOnLoad = useDrillInitialOpen()?.surface === "notice";
  const noticeShown = useRef(false);
  useEffect(() => {
    if (!noticeOnLoad || noticeShown.current || run === undefined || run.phase !== "injecting") return;
    noticeShown.current = true;
    recordRef.current = markFired(recordRef.current, run.runId, "faultNotice");
    setNoticeVisible(true);
  }, [noticeOnLoad, run]);

  const closeNotice = useCallback(() => setNoticeVisible(false), []);
  const setDialogOpen = useCallback((open: boolean) => {
    dialogOpenRef.current = open;
  }, []);
  const dismissResult = useCallback((runId: string) => {
    setDismissedRunIds((prev) => {
      const next = new Set(prev).add(runId);
      writeDismissed(next);
      return next;
    });
  }, []);

  // First read when the drill turns on (2.1).
  useEffect(() => {
    if (source !== undefined) void read();
  }, [source, read]);

  // Timer: 5 s with an Active_Run, 30 s without, none while hidden (2.2 to 2.4).
  const hasActiveRun = isActiveRun(run) || isSettlingRun(run);
  useEffect(() => {
    if (source === undefined) return;
    const ms = pollIntervalMs({ hasActiveRun, tabHidden: hidden });
    if (ms === null) return;
    const id = setTimeout(() => void read(), ms);
    return () => clearTimeout(id);
  }, [source, hasActiveRun, hidden, tick, read]);

  // Visibility: a read at once when the tab becomes visible (2.5).
  useEffect(() => {
    if (source === undefined) return;
    const onChange = () => {
      const h = tabHidden();
      setHidden(h);
      if (!h) void read();
    };
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, [source, read]);

  // Socket: the existing event stream, no second Socket (2.7, 2.8).
  useEffect(() => {
    if (source === undefined) return;
    return dataSource.subscribeEvents((event) => {
      if (event.type === "opened") setNoticeVisible(false); // 14.4
      if (event.type === "opened" || event.type === "closed") void read();
    });
  }, [source, dataSource, read]);

  const start = useCallback(
    async (scenarioId: string): Promise<DrillResult<DrillRun>> => {
      const src = sourceRef.current;
      if (src === undefined) return { ok: false, error: { kind: "server" } };
      const r = await src.start(scenarioId);
      if (r.ok && aliveRef.current) {
        applyRun(r.value);
        void read();
        // Scenario intro, once per accepted start (owner request, outside this spec).
        void src.introAudio?.(scenarioId).then((blob) => {
          if (blob !== undefined) introPlayer.play(blob);
        });
      }
      return r;
    },
    [applyRun, read],
  );

  const end = useCallback(
    async (runId: string): Promise<DrillResult<DrillRun>> => {
      const src = sourceRef.current;
      if (src === undefined) return { ok: false, error: { kind: "server" } };
      const r = await src.end(runId);
      if (r.ok && aliveRef.current) {
        applyRun(r.value);
        void read();
      }
      return r;
    },
    [applyRun, read],
  );

  const value: DrillState = {
    on,
    callMode,
    operatorAudioUrl,
    run,
    scenarios: scenarioState.status === "loaded" ? scenarioState.scenarios : undefined,
    scenarioState,
    stale,
    lastReadAt,
    refresh: () => void read(),
    ensureScenarios: () => void loadScenarios("idle"),
    retryScenarios: () => void loadScenarios("idle-or-error"),
    start,
    end,
    noticeVisible,
    closeNotice,
    resultPopoverRequest,
    runningPopoverRequest,
    dismissedRunIds,
    dismissResult,
    setDialogOpen,
  };
  return createElement(DrillStateContext.Provider, { value }, props.children);
}
