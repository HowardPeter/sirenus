/**
 * Periodic and on-wake re-read, so a missed push or a silently dead socket never freezes the screen
 * (brief m8-drill-fix-2 3.2, m8-drill-fix-3).
 *
 * One shared scheduler for the whole tab: every RESYNC_MS while the tab is visible, and at once when
 * the tab becomes visible or the browser comes back online, it runs every registered job **one after
 * the other**, awaiting each. A job should also read sequentially. That keeps the web-read Lambda at
 * about one concurrent request per tab: the AWS account allows only 10 concurrent Lambdas, and parallel
 * resync bursts (7 web-read at once on 2026-11-29) tripped the drill safety alarm.
 *
 * No `focus` listener: it fired together with `visibilitychange` and doubled every wake-up read.
 * A trigger that arrives while a round is still running is dropped, never queued.
 */
import { useEffect, useRef } from "react";

export const RESYNC_MS = 30_000;

export type ResyncJob = () => unknown;

interface Entry {
  readonly run: () => unknown;
}

const jobs = new Set<Entry>();
let interval: ReturnType<typeof setInterval> | undefined;
let running = false;

const visible = () => typeof document === "undefined" || document.visibilityState !== "hidden";

/** Runs every job in order; resolves when the round is over. Exported for tests. */
export async function runResyncRound(): Promise<void> {
  if (running || !visible() || jobs.size === 0) return;
  running = true;
  try {
    for (const entry of [...jobs]) {
      if (!jobs.has(entry)) continue; // unmounted during the round
      try {
        await entry.run();
      } catch {
        // A failed read keeps the shown data (10.7); the next round tries again.
      }
    }
  } finally {
    running = false;
  }
}

const trigger = () => void runResyncRound();
const onVisibility = () => {
  if (visible()) trigger();
};

function start(): void {
  interval = setInterval(trigger, RESYNC_MS);
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("online", trigger);
}

function stop(): void {
  if (interval !== undefined) clearInterval(interval);
  interval = undefined;
  document.removeEventListener("visibilitychange", onVisibility);
  window.removeEventListener("online", trigger);
  running = false;
}

/** Registers `job` with the shared scheduler while the calling component is mounted. */
export function useResync(job: ResyncJob): void {
  // Latest callback without re-registering when the caller re-renders.
  const latest = useRef(job);
  latest.current = job;

  useEffect(() => {
    const entry: Entry = { run: () => latest.current() };
    jobs.add(entry);
    if (jobs.size === 1) start();
    return () => {
      jobs.delete(entry);
      if (jobs.size === 0) stop();
    };
  }, []);
}
