// All words of the Phone_Window, in one file (design "Phone_Window"). Own file: web/virtual/
// imports nothing from web/src/, so this is not web/src/text/ui-text.ts (10.6).
// Words follow wireframes 2c, 2d, 2e and the requirements text (3.1, 4.9, 5.x, 6.x, 7.3).

import type { MissedReason, Screen } from "./phone-machine";

export const PHONE_TEXT = {
  appName: "Sirenus phone",
  modeLabel: "Judge mode",
  /** Window title per state: `<state> — Sirenus phone` (10.1). */
  titleSuffix: "Sirenus phone",
  stateName: {
    waiting: "Waiting",
    ringing: "Incoming call",
    in_call: "In call",
    missed: "Missed call",
    result: "Call ended",
    closed: "Incident closed",
  } satisfies Record<Screen, string>,
  waiting: {
    line: "Waiting for The Operator…", // 3.1
    hint: "The call usually arrives 30–60 s after the incident starts.",
    footer: "Keep this window open",
  },
  offlineNotice: "Open the control room to receive calls.", // 7.3, 7.4
  operator: "The Operator",
  operatorInitials: "OP",
  ringing: {
    label: "Incoming call",
    source: "Sirenus",
    calling: "calling",
    answer: "Answer",
    decline: "Decline",
    // Owner request: the siren drowns the Operator.
    lightTip: "The virtual light goes quiet while you are on the call. Still loud? Press Mute on the light.",
  },
  inCall: {
    playing: "Playing message",
    replaysLeft: "Replays left:",
    promptPress: "Press",
    promptAck: "to acknowledge",
    promptReplay: "to replay",
    keypadLabel: "Keypad",
    hangUp: "Hang up",
    lastReplayTitle: "Last replay",
    lastReplay: "Replay 3 of 3. The call ends after this message.", // 4.6
    lastReplayFooter: "Press 1 to acknowledge",
    audioFailed: "Audio could not play", // 4.9
  },
  missed: {
    title: "Missed call",
    footer: "Call ended",
    reason: {
      declined: "You declined the call.",
      hung_up: "You hung up.",
      no_key: "No key was pressed.",
      audio_ended: "The message ended with no key pressed.",
      escalated: "The Operator is calling the next on-call.", // 6.1
      unacknowledged: "No one answered. The incident stays at level 3.", // 6.8
    } satisfies Record<MissedReason, string>,
  },
  result: {
    footer: "Call ended",
    acknowledged: { title: "Acknowledged. Escalation stopped.", detail: "You pressed 1." }, // 5.1
    acknowledgedElsewhere: { title: "Acknowledged. Escalation stopped.", detail: "" }, // 5.5
    too_late: { title: "Too late", detail: "This call is no longer waiting for an answer." }, // 5.2
    ack_error: {
      title: "Could not acknowledge", // 5.3, 5.4
      detail: "Use the control room to acknowledge this incident.",
    },
  },
  closed: {
    title: "Incident closed", // 6.4
    detail: "Back to waiting for the next call.",
    footer: "Returning to Waiting…",
  },
} as const;

/** Window title for a state (10.1). */
export function windowTitle(screen: Screen): string {
  return `${PHONE_TEXT.stateName[screen]} — ${PHONE_TEXT.titleSuffix}`;
}

/** The "calling Linh N., Primary on-call" line of wireframe 2c; no phone number. */
export function callingLine(name: string | undefined, role: string | undefined): string {
  const who = [name, role].filter((p): p is string => p !== undefined && p !== "");
  if (who.length === 0) return "";
  const text = name !== undefined && role !== undefined ? `${name}, ${role}` : who[0];
  return `${PHONE_TEXT.ringing.calling} ${text}`;
}

/** `mm:ss` for the call timer. */
export function formatTimer(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = String(Math.floor(total / 60)).padStart(2, "0");
  const s = String(total % 60).padStart(2, "0");
  return `${m}:${s}`;
}
