// Human-readable `show` lines. Pure: the shell passes the clock value and the colour flag.
import type { DeviceSignalV0, Level } from "../../../../contracts/device-signal/v0/types.ts";

// Level names from the Contract level table (contracts/device-signal/README.md).
export const LEVEL_NAMES: Readonly<Record<Level, string>> = {
  0: "Quiet",
  1: "Whisper",
  2: "Awake",
  3: "Lost control",
};

// ANSI SGR colour per level: green, yellow, red, bright red. Used only when colour is on (6.9).
const LEVEL_COLOURS: Readonly<Record<Level, string>> = {
  0: "32",
  1: "33",
  2: "31",
  3: "91",
};

export type ShowMessage = Pick<DeviceSignalV0, "incidentId" | "level" | "seq">;

function paint(text: string, code: string, colour: boolean): string {
  return colour ? `\u001b[${code}m${text}\u001b[0m` : text;
}

// Local wall-clock time as HH:MM:SS.
function formatTime(now: Date): string {
  const p = (n: number): string => String(n).padStart(2, "0");
  return `${p(now.getHours())}:${p(now.getMinutes())}:${p(now.getSeconds())}`;
}

function prefix(now: Date): string {
  return formatTime(now);
}

export function levelName(level: Level): string {
  return LEVEL_NAMES[level];
}

// 6.1: a newly applied (incidentId, level) pair.
export function levelLine(msg: ShowMessage, now: Date, colour: boolean): string {
  const text = `level ${msg.level} ${levelName(msg.level)}`;
  return `${prefix(now)} ${paint(text, LEVEL_COLOURS[msg.level], colour)} incident ${msg.incidentId} seq ${msg.seq}`;
}

// 6.3
export function connectedLine(now: Date): string {
  return `${prefix(now)} connected`;
}

// 6.4
export function droppedLine(msg: Pick<ShowMessage, "incidentId" | "seq">, now: Date): string {
  return `${prefix(now)} dropped older message incident ${msg.incidentId} seq ${msg.seq}`;
}

// 6.5
export function invalidLine(now: Date): string {
  return `${prefix(now)} ignored invalid payload`;
}

// 6.6
export function noSignalLine(now: Date): string {
  return `${prefix(now)} no signal`;
}

// 6.7
export function offlineLine(now: Date): string {
  return `${prefix(now)} offline`;
}
