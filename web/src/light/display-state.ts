// Pure Display_State computation. See design "Levels, light and countdown".
// No clock, no randomness (17.7).

export type Level = 0 | 1 | 2 | 3;

/** One of level 0..3, no-data, offline (spec virtual-light). */
export type DisplayState = Level | 'no-data' | 'offline';

/** What is known about the Level of one incident. */
export interface IncidentLevelInput {
  /** `light_set` events received for the incident, any order. */
  readonly lightSets?: readonly { readonly seq: number; readonly level: Level }[];
  /** `lightLevel` of the list or incident reply, if any. */
  readonly listLevel?: Level;
}

export interface DisplayStateInput {
  /** True once the open list has loaded successfully at least once. */
  readonly listLoaded: boolean;
  readonly socketUp: boolean;
  /** Level of each open incident; undefined when it has none. */
  readonly openLevels: readonly (Level | undefined)[];
}

/**
 * Level of one incident: the `light_set` with the highest `seq` (17.4),
 * else the list `lightLevel` (17.5), else undefined (13.7).
 */
export function incidentLevel(input: IncidentLevelInput): Level | undefined {
  let best: { seq: number; level: Level } | undefined;
  for (const e of input.lightSets ?? []) {
    if (best === undefined || e.seq > best.seq) best = e;
  }
  return best !== undefined ? best.level : input.listLevel;
}

/**
 * Current Level (13.1): highest known Level over open incidents that have
 * one. 0 when none is open; open incidents without a Level are left out
 * (13.7), so the result is also 0 when none of them has one.
 */
export function currentLevel(openLevels: readonly (Level | undefined)[]): Level {
  let max: Level = 0;
  for (const l of openLevels) {
    if (l !== undefined && l > max) max = l;
  }
  return max;
}

/**
 * Order of checks: list never loaded gives no-data, even when the socket is
 * down (17.1, 17.8); socket down gives offline (17.2); otherwise the highest
 * Level, level 0 only when no incident is open (17.3). Open incidents with no
 * Level give no-data, never level 0 (17.9).
 */
export function displayState(input: DisplayStateInput): DisplayState {
  if (!input.listLoaded) return 'no-data';
  if (!input.socketUp) return 'offline';
  if (input.openLevels.length === 0) return 0;
  if (input.openLevels.every((l) => l === undefined)) return 'no-data';
  return currentLevel(input.openLevels);
}

/**
 * Display_State of the Incident screen (17.6): 17.1 and 17.2 first, else the
 * Level of that incident alone; no-data when it has none.
 */
export function incidentDisplayState(
  listLoaded: boolean,
  socketUp: boolean,
  level: Level | undefined,
): DisplayState {
  if (!listLoaded) return 'no-data';
  if (!socketUp) return 'offline';
  return level === undefined ? 'no-data' : level;
}
