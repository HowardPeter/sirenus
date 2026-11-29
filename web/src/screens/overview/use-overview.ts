/**
 * Overview data: reads only through the Data_Source (18.1) and keeps the shared
 * incident store (design "Realtime"). A failed read keeps shown data (10.7).
 * Recently closed comes from `getReview({ limit: 5 })` alone and is read again when a
 * `closed` Timeline_Event arrives (control-room-ux 3.4).
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  useDataSource,
  type IncidentSummary as ApiIncident,
  type ReviewItem,
  type TimelineEvent,
} from "../../data/data-source";
import type { PushedTimelineEvent } from "../../data/live/parse-message";
import {
  applyEvent,
  emptyStore,
  mergeIncident,
  mergeOpenList,
  type IncidentStoreState,
  type StoreEffect,
} from "../../state/incident-store";
import { serverOffsetMs } from "../../state/countdown";
import { useResync } from "../../state/resync";

export interface IncidentMeta {
  readonly summary: string;
  readonly occurredAt: string;
}

export interface OverviewData {
  readonly store: IncidentStoreState;
  readonly meta: Readonly<Record<string, IncidentMeta>>;
  readonly socketUp: boolean;
  /** Offset to add to the browser clock to get server time (13.4). */
  readonly offsetMs: number;
  /** The open list reply was flagged incomplete (13.8). */
  readonly incomplete: boolean;
  /** A read failed; data already shown is kept (10.7). */
  readonly failed: boolean;
  /** The open list has loaded successfully at least once (Data_Held). */
  readonly dataHeld: boolean;
  readonly loading: boolean;
  /** Last five closed incidents; undefined until the first review read succeeds. */
  readonly closed: readonly ReviewItem[] | undefined;
  readonly retry: () => void;
}

const CLOSED_LIMIT = 5;
const OPEN_LIMIT = 50;

const toStoreSummary = (i: ApiIncident) => ({
  id: i.incidentId,
  status: i.status,
  ...(i.lightLevel !== undefined ? { lightLevel: i.lightLevel } : {}),
});

export function useOverviewData(): OverviewData {
  const source = useDataSource();
  const storeRef = useRef<IncidentStoreState>(emptyStore);
  const [store, setStoreState] = useState<IncidentStoreState>(emptyStore);
  const [meta, setMeta] = useState<Readonly<Record<string, IncidentMeta>>>({});
  const [offsetMs, setOffsetMs] = useState(0);
  const [incomplete, setIncomplete] = useState(false);
  const [openFailed, setOpenFailed] = useState(false);
  const [reviewFailed, setReviewFailed] = useState(false);
  const [closed, setClosed] = useState<readonly ReviewItem[] | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const alive = useRef(true);

  const socketStatus = useSyncExternalStore(
    useCallback((listener: () => void) => source.subscribeConnection(listener), [source]),
    () => source.getConnectionStatus(),
  );

  const commit = useCallback((next: IncidentStoreState) => {
    storeRef.current = next;
    if (alive.current) setStoreState(next);
  }, []);

  const noteMeta = useCallback((items: readonly ApiIncident[]) => {
    if (!alive.current) return;
    setMeta((prev) => {
      const next = { ...prev };
      for (const i of items) next[i.incidentId] = { summary: i.summary, occurredAt: i.occurredAt };
      return next;
    });
  }, []);

  const noteServerTime = useCallback((serverTime: number) => {
    if (alive.current) setOffsetMs(serverOffsetMs(serverTime, Date.now()));
  }, []);

  const loadIncident = useCallback(
    async (incidentId: string): Promise<boolean> => {
      const r = await source.getIncident(incidentId);
      if (!r.ok) return false;
      commit(
        mergeIncident(
          storeRef.current,
          toStoreSummary(r.value.incident),
          r.value.timeline as unknown as readonly PushedTimelineEvent[],
        ),
      );
      noteMeta([r.value.incident]);
      noteServerTime(r.value.serverTime);
      return true;
    },
    [source, commit, noteMeta, noteServerTime],
  );

  /** `sequential` (resync): one incident read at a time, to keep Lambda concurrency low. */
  const loadOpenList = useCallback(async (sequential = false): Promise<boolean> => {
    const r = await source.listIncidents({ status: "open", limit: OPEN_LIMIT });
    if (!r.ok) return false;
    commit(mergeOpenList(storeRef.current, r.value.incidents.map(toStoreSummary)));
    noteMeta(r.value.incidents);
    noteServerTime(r.value.serverTime);
    if (alive.current) setIncomplete(r.value.incomplete === true);
    if (sequential) {
      let ok = true;
      for (const i of r.value.incidents) {
        if (!alive.current) return ok;
        ok = (await loadIncident(i.incidentId)) && ok;
      }
      return ok;
    }
    const results = await Promise.all(r.value.incidents.map((i) => loadIncident(i.incidentId)));
    return results.every(Boolean);
  }, [source, commit, noteMeta, noteServerTime, loadIncident]);

  const loadReview = useCallback(async (): Promise<boolean> => {
    const r = await source.getReview({ limit: CLOSED_LIMIT });
    if (!r.ok) return false;
    if (alive.current) setClosed(r.value.items.slice(0, CLOSED_LIMIT));
    return true;
  }, [source]);

  const loadAll = useCallback(async (sequential = false) => {
    const [openOk, reviewOk] = sequential
      ? [await loadOpenList(true), await loadReview()]
      : await Promise.all([loadOpenList(), loadReview()]);
    if (!alive.current) return;
    setOpenFailed(!openOk);
    setReviewFailed(!reviewOk);
    setLoading(false);
  }, [loadOpenList, loadReview]);

  useEffect(() => {
    alive.current = true;
    void loadAll();
    return () => {
      alive.current = false;
    };
  }, [loadAll]);

  useResync(() => loadAll(true));
  // Refetch on every (re)connect (10.3).
  useEffect(
    () =>
      source.subscribeConnection((status) => {
        if (status === "connected") void loadAll();
      }),
    [source, loadAll],
  );

  useEffect(
    () =>
      source.subscribeEvents((event: TimelineEvent) => {
        const result = applyEvent(storeRef.current, event as unknown as PushedTimelineEvent);
        commit(result.state);
        const run = async (effect: StoreEffect) => {
          const ok = effect.kind === "refetch-open-list" ? await loadOpenList() : await loadIncident(effect.incidentId);
          if (!alive.current) return;
          if (!ok) setOpenFailed(true);
          else if (effect.kind === "refetch-open-list") setOpenFailed(false);
        };
        for (const effect of result.effects) void run(effect);
        if (event.type === "closed") {
          void loadReview().then((ok) => {
            if (alive.current) setReviewFailed(!ok);
          });
        }
      }),
    [source, commit, loadOpenList, loadIncident, loadReview],
  );

  return {
    store,
    meta,
    socketUp: socketStatus === "connected",
    offsetMs,
    incomplete,
    failed: openFailed || reviewFailed,
    dataHeld: store.listLoaded,
    loading,
    closed,
    retry: () => void loadAll(),
  };
}
