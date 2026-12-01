/**
 * Shared live state of the Control_Room tab (design "Realtime" and "Levels, light and countdown").
 * Loads the open and closed lists through the Data_Source, applies pushed Timeline_Events through
 * the incident store, refetches on gaps, unknown incidents and every (re)connect (10.2, 10.3, 10.6),
 * and computes the current Level and the Display_State (13.1, 17.x). It feeds the light sender
 * through the Light_Channel port only (20.1, 20.7, 20.8). Screens read this through `useLiveState`.
 */
import {
  createContext,
  createElement,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useDataSource, type ConnectionStatus, type IncidentSummary as SourceSummary } from "../data/data-source";
import type { PushedTimelineEvent } from "../data/live/parse-message";
import { currentLevel, displayState, type DisplayState, type Level } from "../light/display-state";
import { createLightSender, type HeartbeatWorkerFactory } from "../light/light-sender";
import { useLightChannel } from "../light/ports";
import { useResync } from "../state/resync";
import {
  applyEvent,
  emptyStore,
  mergeClosedList,
  mergeIncident,
  mergeOpenList,
  openLevels,
  type IncidentStoreState,
  type IncidentSummary as StoreSummary,
} from "../state/incident-store";

/** Closed incidents shown on the Overview (13.3). */
export const CLOSED_LIST_LIMIT = 5;

export interface LiveState {
  readonly store: IncidentStoreState;
  /** Summaries from the latest reads, by incident id. */
  readonly summaries: Readonly<Record<string, SourceSummary>>;
  readonly connection: ConnectionStatus;
  readonly level: Level;
  readonly displayState: DisplayState;
  /** Offset to add to `Date.now()` to get server time (13.4). */
  readonly serverOffsetMs: number;
  readonly openListIncomplete: boolean;
  /** True when the latest open-list read failed; shown data is kept (10.7). */
  readonly listError: boolean;
  /** Browser ms of the last successful read or push; undefined before the first (2.1). */
  readonly updatedAt: number | undefined;
  /** Re-reads the open and closed lists. */
  refresh(): void;
  /** Re-reads one incident and merges it by `seq`. */
  refreshIncident(incidentId: string): void;
}

const LiveStateContext = createContext<LiveState | undefined>(undefined);

export function useLiveState(): LiveState {
  const state = useContext(LiveStateContext);
  if (state === undefined) throw new Error("useLiveState needs a LiveStateProvider");
  return state;
}

/** For the drill provider, which also mounts without the live state (tests): undefined then. */
export function useOptionalLiveState(): LiveState | undefined {
  return useContext(LiveStateContext);
}

function toStore(s: SourceSummary): StoreSummary {
  return { id: s.incidentId, status: s.status, ...(s.lightLevel !== undefined ? { lightLevel: s.lightLevel } : {}) };
}

export interface LiveStateProviderProps {
  /** Injectable for tests; defaults to the real Worker factory. */
  readonly createWorker?: HeartbeatWorkerFactory;
  readonly children?: ReactNode;
}

export function LiveStateProvider(props: LiveStateProviderProps) {
  const source = useDataSource();
  const channel = useLightChannel();
  const connection = useSyncExternalStore(
    (l) => source.subscribeConnection(l),
    () => source.getConnectionStatus(),
  );

  const [store, setStore] = useState<IncidentStoreState>(emptyStore);
  const [summaries, setSummaries] = useState<Record<string, SourceSummary>>({});
  const [serverOffsetMs, setServerOffsetMs] = useState(0);
  const [openListIncomplete, setIncomplete] = useState(false);
  const [listError, setListError] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<number | undefined>(undefined);
  // Every store change goes through `update`, which reads and writes this ref synchronously,
  // so a pushed event and a list merge that land in the same tick cannot overwrite each other.
  const storeRef = useRef(store);

  const actions = useMemo(() => {
    let alive = true;
    const update = (fn: (s: IncidentStoreState) => IncidentStoreState) => {
      storeRef.current = fn(storeRef.current);
      setStore(storeRef.current);
    };
    const remember = (items: readonly SourceSummary[]) =>
      setSummaries((prev) => {
        const next = { ...prev };
        for (const i of items) next[i.incidentId] = i;
        return next;
      });
    const offset = (serverTime: number) => setServerOffsetMs(serverTime - Date.now());
    const touch = () => setUpdatedAt(Date.now());

    const loadIncident = async (incidentId: string) => {
      const r = await source.getIncident(incidentId);
      if (!alive || !r.ok) return;
      touch();
      offset(r.value.serverTime);
      remember([r.value.incident]);
      const timeline = r.value.timeline as unknown as readonly PushedTimelineEvent[];
      update((s) => mergeIncident(s, toStore(r.value.incident), timeline));
    };
    /** `sequential` (resync): one incident read at a time, to keep Lambda concurrency low. */
    const loadOpen = async (sequential = false) => {
      const r = await source.listIncidents({ status: "open" });
      if (!alive) return;
      if (!r.ok) {
        setListError(true);
        return;
      }
      setListError(false);
      touch();
      setIncomplete(r.value.incomplete === true);
      offset(r.value.serverTime);
      remember(r.value.incidents);
      update((s) => mergeOpenList(s, r.value.incidents.map(toStore)));
      // The Overview needs each open timeline for ack state, countdown and level.
      if (sequential) {
        for (const i of r.value.incidents) {
          if (!alive) return;
          await loadIncident(i.incidentId);
        }
      } else {
        for (const i of r.value.incidents) void loadIncident(i.incidentId);
      }
    };
    const loadClosed = async () => {
      const r = await source.listIncidents({ status: "closed", limit: CLOSED_LIST_LIMIT });
      if (!alive || !r.ok) return;
      remember(r.value.incidents);
      update((s) => mergeClosedList(s, r.value.incidents.map(toStore)));
    };
    const apply = (event: PushedTimelineEvent) => {
      touch();
      let effects: ReturnType<typeof applyEvent>["effects"] = [];
      update((s) => {
        const result = applyEvent(s, event);
        effects = result.effects;
        return result.state;
      });
      for (const e of effects) {
        if (e.kind === "refetch-open-list") void loadOpen();
        else void loadIncident(e.incidentId);
      }
    };
    return {
      loadOpen,
      loadClosed,
      loadIncident,
      apply,
      // Re-entrant: StrictMode runs effect, cleanup, effect on the same memoized `actions`.
      attach: () => {
        alive = true;
        return () => {
          alive = false;
        };
      },
    };
  }, [source]);

  useEffect(() => actions.attach(), [actions]);

  // First load; the config was read before this provider mounts (2.1).
  useEffect(() => {
    void actions.loadOpen();
    void actions.loadClosed();
  }, [actions]);

  // A missed push or a silently dead socket must not freeze the shell: re-read on a timer and on wake.
  // Reads one at a time: the shared scheduler awaits this before the screens' own jobs.
  useResync(async () => {
    await actions.loadOpen(true);
    await actions.loadClosed();
  });
  const levels = openLevels(store);
  const level = currentLevel(levels);
  const state = displayState({
    listLoaded: store.listLoaded,
    socketUp: connection === "connected",
    openLevels: levels,
  });

  // Light sender: one per tab, fed through the Light_Channel port only.
  const createWorker = props.createWorker;
  const sender = useMemo(
    () => createLightSender({ channel, ...(createWorker ? { createWorker } : {}) }),
    [channel, createWorker],
  );
  useEffect(() => {
    sender.start();
    return () => sender.stop();
  }, [sender]);
  useEffect(() => sender.setState(state), [sender, state]);

  // Pushed events (10.1, 10.2, 10.6, 20.7).
  useEffect(
    () =>
      source.subscribeEvents((event) => {
        actions.apply(event as unknown as PushedTimelineEvent);
        sender.notifyTimelineEvent();
      }),
    [source, actions, sender],
  );

  // Socket changes (10.3, 20.8). A change to `connected` refetches the open list and each incident held.
  const lastConnection = useRef(connection);
  useEffect(() => {
    if (lastConnection.current === connection) return;
    lastConnection.current = connection;
    if (connection === "connected") {
      void actions.loadOpen();
      for (const id of Object.keys(storeRef.current.incidents)) void actions.loadIncident(id);
    }
    sender.notifySocketChange();
  }, [connection, actions, sender]);

  const value: LiveState = {
    store,
    summaries,
    connection,
    level,
    displayState: state,
    serverOffsetMs,
    openListIncomplete,
    listError,
    updatedAt,
    refresh: () => {
      void actions.loadOpen();
      void actions.loadClosed();
    },
    refreshIncident: (id) => void actions.loadIncident(id),
  };
  return createElement(LiveStateContext.Provider, { value }, props.children);
}
