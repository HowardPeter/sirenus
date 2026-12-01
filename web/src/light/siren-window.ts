/**
 * Whether the Light_Window siren is still sounding (owner request, outside the virtual-light spec).
 * The light sounds for the first 30 s of level 2 and the first 60 s of level 3 after the Level
 * changes, and an ack or the end of the fault does not stop it: the Light_Window only knows the
 * Level. The limits are copied from `web/virtual/beacon/src/constants.ts`, since this file must
 * not import from `web/virtual/`.
 */
import { useEffect, useState } from "react";
import type { Level } from "./display-state";

export const SIREN_LIMIT_MS: Readonly<Record<Level, number>> = { 0: 0, 1: 0, 2: 30_000, 3: 60_000 };

/** True from a change to level 2 or 3 until its sound limit has passed; a new Level restarts it. */
export function useSirenActive(level: Level): boolean {
  const [activeFor, setActiveFor] = useState<Level | undefined>(undefined);
  useEffect(() => {
    const limit = SIREN_LIMIT_MS[level];
    if (limit === 0) {
      setActiveFor(undefined);
      return undefined;
    }
    setActiveFor(level);
    const timer = window.setTimeout(() => setActiveFor(undefined), limit);
    return () => window.clearTimeout(timer);
  }, [level]);
  return activeFor === level && SIREN_LIMIT_MS[level] > 0;
}
