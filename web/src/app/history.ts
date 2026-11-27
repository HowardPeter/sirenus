/**
 * One writer of the URL (design "Router", items 1 and 2). `replaceState` and
 * `pushState` fire no event, so this module notifies its subscribers on both,
 * and on `popstate`. React reads the path through `useSyncExternalStore`.
 */
import { useSyncExternalStore } from "react";

const listeners = new Set<() => void>();
let popstateAttached = false;

function notify(): void {
  for (const l of [...listeners]) l();
}

export function subscribePath(listener: () => void): () => void {
  if (!popstateAttached && typeof window !== "undefined") {
    window.addEventListener("popstate", notify);
    popstateAttached = true;
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Current path plus query, as in the address bar. */
export function getPath(): string {
  return `${window.location.pathname}${window.location.search}`;
}

export function pushUrl(path: string): void {
  window.history.pushState(null, "", path);
  notify();
}

export function replaceUrl(path: string): void {
  window.history.replaceState(null, "", path);
  notify();
}

export function usePath(): string {
  return useSyncExternalStore(subscribePath, getPath, getPath);
}
