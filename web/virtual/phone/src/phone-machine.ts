// Phone_Window state machine (design "Phone_Window"): a pure reducer. Inputs are relay
// messages, button and key presses, audio events and timer ticks; the output is the next state
// plus commands for the page to run (play, stop, arm or clear a timer, post a message).
// Imports nothing from web/src/ (10.6). No clock, no randomness: `answer` carries the time.

import type {
  AckResult,
  CallInfo,
  PhoneToRelayMessage,
  RelayToPhoneMessage,
  Tier,
} from "./messages";

export type Screen = "waiting" | "ringing" | "in_call" | "missed" | "result" | "closed";

/** Why the phone shows Missed (picks the line the page shows). */
export type MissedReason =
  | "declined"
  | "hung_up"
  | "no_key"
  | "audio_ended"
  | "escalated"
  | "unacknowledged";

/** What the Result screen says (5.1 to 5.5). */
export type ResultKind = "acknowledged" | "too_late" | "ack_error";

/** Where the Call_Audio stands during a call (4.1, 4.9, 11.x). */
export type AudioState = "none" | "requesting" | "playing" | "ended" | "failed";

export type TimerName = "hello" | "link" | "key-wait" | "audio-wait" | "ack-wait" | "closed";

export const TIMER_MS: Readonly<Record<TimerName, number>> = {
  hello: 5000, // 7.3
  link: 15000, // 7.4
  "key-wait": 8000, // 4.8
  "audio-wait": 10000, // 4.9
  "ack-wait": 10000, // 5.4
  closed: 5000, // 6.5
};

export const MAX_REPLAYS = 3;

export interface PhoneState {
  readonly screen: Screen;
  readonly incidentId?: string;
  readonly tier?: Tier;
  readonly name?: string;
  readonly role?: string;
  /** Tiers of the followed Incident that already rang; none rings twice (6.2). */
  readonly ringedTiers: readonly Tier[];
  /** `unacknowledged` seen for the followed Incident: no more rings until closed (6.9). */
  readonly unacknowledged: boolean;
  readonly replaysLeft: number;
  readonly lastReplay: boolean;
  readonly audio: AudioState;
  readonly audioRequestId?: string;
  /** Key 1 was sent for this call (one `ack-request` per call, 4.3). */
  readonly ackSent: boolean;
  readonly ackRequestId?: string;
  /** True only after this phone's key 1 got an acknowledged result (5.1, 5.5). */
  readonly pressedOne: boolean;
  readonly result?: ResultKind;
  readonly missedReason?: MissedReason;
  /** Time of Answer in ms, for the call timer. */
  readonly answeredAt?: number;
  /** The relay went quiet (7.3, 7.4); the notice shows only while Waiting (see showNotice). */
  readonly linkLost: boolean;
  readonly seq: number;
}

export const initialState: PhoneState = {
  screen: "waiting",
  ringedTiers: [],
  unacknowledged: false,
  replaysLeft: MAX_REPLAYS,
  lastReplay: false,
  audio: "none",
  ackSent: false,
  pressedOne: false,
  linkLost: false,
  seq: 0,
};

export type PhoneEvent =
  | { readonly type: "load" }
  | { readonly type: "message"; readonly message: RelayToPhoneMessage }
  | { readonly type: "answer"; readonly now: number }
  | { readonly type: "decline" }
  | { readonly type: "hangup" }
  | { readonly type: "key"; readonly key: string }
  | { readonly type: "audio-ended" }
  | { readonly type: "audio-error" }
  | { readonly type: "timer"; readonly timer: TimerName };

export type PhoneCommand =
  | { readonly type: "play-ring" }
  | { readonly type: "stop-ring" }
  | { readonly type: "play-audio"; readonly bytes: ArrayBuffer; readonly mime: string }
  | { readonly type: "replay-audio" }
  | { readonly type: "stop-audio" }
  | { readonly type: "arm"; readonly timer: TimerName; readonly ms: number }
  | { readonly type: "clear"; readonly timer: TimerName }
  | { readonly type: "post"; readonly message: PhoneToRelayMessage };

export interface Step {
  readonly state: PhoneState;
  readonly commands: readonly PhoneCommand[];
}

/** The "Open the control room" notice shows only while Waiting (7.3, 7.4, 7.8). */
export function showNotice(state: PhoneState): boolean {
  return state.screen === "waiting" && state.linkLost;
}

const arm = (timer: TimerName): PhoneCommand => ({ type: "arm", timer, ms: TIMER_MS[timer] });
const clear = (timer: TimerName): PhoneCommand => ({ type: "clear", timer });
const none = (state: PhoneState): Step => ({ state, commands: [] });
const HELLO: PhoneCommand = { type: "post", message: { kind: "hello" } };

/** Back to Waiting: forget the Incident, keep the link state and the sequence counter. */
function toWaiting(s: PhoneState): PhoneState {
  return { ...initialState, linkLost: s.linkLost, seq: s.seq };
}

/** Commands that silence whatever the current screen is running. */
function stopAll(s: PhoneState): PhoneCommand[] {
  const cmds: PhoneCommand[] = [];
  if (s.screen === "ringing") cmds.push({ type: "stop-ring" });
  if (s.screen === "in_call") cmds.push({ type: "stop-audio" });
  cmds.push(clear("key-wait"), clear("audio-wait"), clear("ack-wait"));
  return cmds;
}

/** Enter Ringing for `call` (3.2, 6.2, 6.3, 12.3). */
function startRinging(s: PhoneState, call: CallInfo, sameIncident: boolean): Step {
  const tier: Tier = call.tier ?? 1;
  const state: PhoneState = {
    ...initialState,
    screen: "ringing",
    incidentId: call.incidentId,
    tier,
    ...(call.name !== undefined ? { name: call.name } : {}),
    ...(call.role !== undefined ? { role: call.role } : {}),
    ringedTiers: sameIncident ? [...s.ringedTiers, tier] : [tier],
    linkLost: s.linkLost,
    seq: s.seq,
  };
  return { state, commands: [{ type: "play-ring" }] };
}

function handleCall(s: PhoneState, call: CallInfo): Step {
  if (call.type === "call_requested") {
    if (s.screen === "waiting") return startRinging(s, call, false);
    const tier: Tier = call.tier ?? 1;
    // Missed, or a failed key 1 (ack_error): the ack did not stop escalation, so the next Tier of the
    // same Incident still rings (6.2). An acknowledged or too-late result never rings again.
    const canRingAgain = s.screen === "missed" || (s.screen === "result" && s.result === "ack_error");
    if (
      canRingAgain &&
      call.incidentId === s.incidentId &&
      !s.unacknowledged &&
      !s.ringedTiers.includes(tier)
    ) {
      return startRinging(s, call, true);
    }
    return none(s); // 3.3, 6.6, 6.9
  }

  if (s.screen === "waiting" || call.incidentId !== s.incidentId) return none(s); // 6.6

  switch (call.type) {
    case "closed": {
      if (s.screen === "closed") return none(s);
      return {
        state: { ...s, screen: "closed" },
        commands: [...stopAll(s), arm("closed")],
      };
    }
    case "acked": {
      if (s.screen !== "ringing" && s.screen !== "in_call") return none(s);
      if (s.ackSent) return none(s); // our own key 1: the ack-result decides the line
      return {
        state: { ...s, screen: "result", result: "acknowledged", pressedOne: false },
        commands: stopAll(s),
      };
    }
    case "escalated":
    case "unacknowledged": {
      const reason: MissedReason = call.type === "escalated" ? "escalated" : "unacknowledged";
      const unack = s.unacknowledged || call.type === "unacknowledged";
      if (s.screen === "missed") {
        // A declined or timed-out call: refine the line, keep Missed.
        return { state: { ...s, missedReason: reason, unacknowledged: unack }, commands: [] };
      }
      if (s.screen !== "ringing" && s.screen !== "in_call") return none(s);
      if (s.ackSent) return none(s); // key 1 already sent for this Tier (6.1, 6.8)
      return {
        state: { ...s, screen: "missed", missedReason: reason, unacknowledged: unack },
        commands: stopAll(s),
      };
    }
    default:
      return none(s);
  }
}

/** Audio could not play (4.9, 11.4, 11.5): keep the call, keep the keypad, arm the key wait. */
function audioFailed(s: PhoneState): Step {
  if (s.ackSent) return none(s); // key 1 sent: the ack-result decides, no key wait (11.2)
  return {
    state: { ...s, audio: "failed" },
    commands: [clear("audio-wait"), clear("key-wait"), arm("key-wait")],
  };
}

function toMissed(s: PhoneState, reason: MissedReason): Step {
  return { state: { ...s, screen: "missed", missedReason: reason }, commands: stopAll(s) };
}

/**
 * A hello-reply while Ringing repairs a missed call-event: a reply that matches the ring changes
 * nothing; no call, an ended call, or another Tier or Incident ends the ring.
 */
function ringingHelloReply(s: PhoneState, call: CallInfo | undefined): Step {
  const missed = (): Step => {
    const unack = call?.type === "unacknowledged";
    const reason: MissedReason = unack ? "unacknowledged" : "escalated";
    const step = toMissed(s, reason);
    return unack ? { ...step, state: { ...step.state, unacknowledged: true } } : step;
  };
  if (call === undefined) return missed();
  const tier: Tier = call.tier ?? 1;
  const sameIncident = call.incidentId === s.incidentId;
  if (sameIncident && tier === s.tier) {
    return call.type === "call_requested" ? none(s) : missed();
  }
  if (call.type !== "call_requested") return missed();
  if (!sameIncident) {
    const next = startRinging(s, call, false); // 6.6: follow the new Incident
    return { state: next.state, commands: [...stopAll(s), ...next.commands] };
  }
  if (s.unacknowledged || s.ringedTiers.includes(tier)) return missed();
  const next = startRinging(s, call, true);
  return { state: next.state, commands: [...stopAll(s), ...next.commands] };
}

function handleRelayMessage(s: PhoneState, m: RelayToPhoneMessage): Step {
  // Every relay message proves a relay exists: restart the watchdog, clear the notice, and
  // after a gap ask again for the Current_Call (7.5, 12.3).
  const pre: PhoneCommand[] = [clear("hello"), clear("link"), arm("link")];
  let cur: PhoneState = s;
  if (s.linkLost) {
    cur = { ...s, linkLost: false };
    if (m.kind !== "hello-reply") pre.push(HELLO);
  }

  let step: Step = none(cur);
  switch (m.kind) {
    case "heartbeat":
      break;
    case "hello-reply":
      if (m.call !== undefined && m.call.type === "call_requested" && cur.screen === "waiting") {
        step = startRinging(cur, m.call, false); // 12.3; other states ignore it (12.4)
      } else if (cur.screen === "ringing") {
        step = ringingHelloReply(cur, m.call);
      }
      break;
    case "call-event": {
      const { kind: _kind, ...call } = m;
      step = handleCall(cur, call);
      break;
    }
    case "audio-reply": {
      if (
        cur.screen !== "in_call" ||
        cur.audio !== "requesting" ||
        cur.ackSent ||
        cur.audioRequestId !== m.requestId
      ) {
        break;
      }
      if (!m.ok) {
        step = audioFailed(cur);
      } else {
        step = {
          state: { ...cur, audio: "playing" },
          commands: [clear("audio-wait"), { type: "play-audio", bytes: m.bytes, mime: m.mime }],
        };
      }
      break;
    }
    case "ack-result":
      step = handleAckResult(cur, m.requestId, m.result);
      break;
  }
  return { state: step.state, commands: [...pre, ...step.commands] };
}

function handleAckResult(s: PhoneState, requestId: string, result: AckResult): Step {
  if (s.screen !== "in_call" || !s.ackSent || s.ackRequestId !== requestId) return none(s); // 5.4
  const base = { ...s, screen: "result" as const };
  const commands = [clear("ack-wait")];
  switch (result) {
    case "acked":
    case "already_acked":
      return {
        state: { ...base, result: "acknowledged", pressedOne: true },
        commands,
      };
    case "not_waiting":
      return { state: { ...base, result: "too_late" }, commands };
    default:
      return { state: { ...base, result: "ack_error" }, commands };
  }
}

function handleKey(s: PhoneState, key: string): Step {
  if (s.screen !== "in_call" || s.ackSent) return none(s);
  if (key === "1") {
    const ackRequestId = `k${s.seq}`;
    return {
      state: { ...s, ackSent: true, ackRequestId, seq: s.seq + 1 },
      commands: [
        { type: "stop-audio" },
        clear("key-wait"),
        clear("audio-wait"),
        {
          type: "post",
          message: { kind: "ack-request", requestId: ackRequestId, incidentId: s.incidentId ?? "" },
        },
        arm("ack-wait"),
      ],
    };
  }
  if (key === "9") {
    // Nothing to replay before the audio arrived or after it failed; none left at 0 (4.5).
    if (s.replaysLeft <= 0 || (s.audio !== "playing" && s.audio !== "ended")) return none(s);
    const replaysLeft = s.replaysLeft - 1;
    return {
      state: { ...s, audio: "playing", replaysLeft, lastReplay: replaysLeft === 0 },
      commands: [clear("key-wait"), { type: "replay-audio" }],
    };
  }
  return none(s); // 4.7
}

function handleTimer(s: PhoneState, timer: TimerName): Step {
  switch (timer) {
    case "hello":
    case "link":
      // 7.3, 7.4: remembered in every state; shown only while Waiting (7.8).
      return s.linkLost ? none(s) : none({ ...s, linkLost: true });
    case "key-wait":
      if (s.screen !== "in_call" || s.ackSent || s.audio === "playing" || s.audio === "requesting") {
        return none(s); // 11.2
      }
      return toMissed(s, "no_key");
    case "audio-wait":
      if (s.screen !== "in_call" || s.audio !== "requesting") return none(s);
      return audioFailed(s);
    case "ack-wait":
      if (s.screen !== "in_call" || !s.ackSent) return none(s);
      return {
        state: { ...s, screen: "result", result: "ack_error", ackRequestId: undefined },
        commands: stopAll(s),
      };
    case "closed":
      if (s.screen !== "closed") return none(s);
      return none(toWaiting(s)); // 6.5
  }
}

export function reduce(state: PhoneState, event: PhoneEvent): Step {
  switch (event.type) {
    case "load":
      return { state, commands: [HELLO, arm("hello")] };
    case "message":
      return handleRelayMessage(state, event.message);
    case "answer": {
      if (state.screen !== "ringing" || state.incidentId === undefined) return none(state);
      const audioRequestId = `a${state.seq}`;
      return {
        state: {
          ...state,
          screen: "in_call",
          audio: "requesting",
          audioRequestId,
          answeredAt: event.now,
          seq: state.seq + 1,
        },
        commands: [
          { type: "stop-ring" },
          {
            type: "post",
            message: {
              kind: "audio-request",
              requestId: audioRequestId,
              incidentId: state.incidentId,
              tier: state.tier ?? 1,
            },
          },
          arm("audio-wait"),
        ],
      };
    }
    case "decline":
      return state.screen === "ringing" ? toMissed(state, "declined") : none(state); // 3.7
    case "hangup":
      // 11.3. After key 1 the result is already on its way, so Hang up waits for it.
      return state.screen === "in_call" && !state.ackSent ? toMissed(state, "hung_up") : none(state);
    case "key":
      return handleKey(state, event.key);
    case "audio-ended": {
      if (state.screen !== "in_call" || state.audio !== "playing" || state.ackSent) return none(state);
      if (state.lastReplay) return toMissed({ ...state, audio: "ended" }, "audio_ended"); // 4.6
      return {
        state: { ...state, audio: "ended" },
        commands: [clear("key-wait"), arm("key-wait")], // 4.8, 11.1
      };
    }
    case "audio-error": {
      if (state.screen !== "in_call") return none(state);
      if (state.audio !== "requesting" && state.audio !== "playing") return none(state);
      return audioFailed(state);
    }
    case "timer":
      return handleTimer(state, event.timer);
  }
}
