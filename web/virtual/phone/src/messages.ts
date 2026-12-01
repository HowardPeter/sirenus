// Phone_Channel message shapes and parser (design "Phone_Channel messages (catalogue)").
// Imports nothing from web/src/ (10.6). A value that is not exactly one pinned shape parses to
// undefined: the caller ignores it and sends no reply (8.7). No shape has a field for a phone
// number, token, wait handle or summary (8.9); extra fields are rejected.

export const CHANNEL_NAME = "sirenus-phone";

export const CALL_EVENT_TYPES = [
  "call_requested",
  "acked",
  "escalated",
  "unacknowledged",
  "closed",
] as const;
export type CallEventType = (typeof CALL_EVENT_TYPES)[number];

export const ACK_RESULTS = ["acked", "already_acked", "not_waiting", "error"] as const;
export type AckResult = (typeof ACK_RESULTS)[number];

export type Tier = 1 | 2;

/** The Call_Event fields without `kind`; also the `call` of a hello-reply (12.1). */
export interface CallInfo {
  readonly type: CallEventType;
  readonly incidentId: string;
  readonly at: string;
  readonly tier?: Tier;
  readonly name?: string;
  readonly role?: string;
}

export interface HelloMessage {
  readonly kind: "hello";
}
export interface HelloReplyMessage {
  readonly kind: "hello-reply";
  readonly call?: CallInfo;
}
export interface HeartbeatMessage {
  readonly kind: "heartbeat";
}
export interface CallEventMessage extends CallInfo {
  readonly kind: "call-event";
}
export interface AudioRequestMessage {
  readonly kind: "audio-request";
  readonly requestId: string;
  readonly incidentId: string;
  readonly tier: Tier;
}
export type AudioReplyMessage =
  | { readonly kind: "audio-reply"; readonly requestId: string; readonly ok: false }
  | {
      readonly kind: "audio-reply";
      readonly requestId: string;
      readonly ok: true;
      readonly bytes: ArrayBuffer;
      readonly mime: string;
    };
export interface AckRequestMessage {
  readonly kind: "ack-request";
  readonly requestId: string;
  readonly incidentId: string;
}
export interface AckResultMessage {
  readonly kind: "ack-result";
  readonly requestId: string;
  readonly result: AckResult;
}

export type PhoneMessage =
  | HelloMessage
  | HelloReplyMessage
  | HeartbeatMessage
  | CallEventMessage
  | AudioRequestMessage
  | AudioReplyMessage
  | AckRequestMessage
  | AckResultMessage;

export type MessageKind = PhoneMessage["kind"];

/** Messages the Phone_Relay sends and the Phone_Window accepts. */
export type RelayToPhoneMessage =
  | HelloReplyMessage
  | HeartbeatMessage
  | CallEventMessage
  | AudioReplyMessage
  | AckResultMessage;

/** Messages the Phone_Window sends and the Phone_Relay accepts. */
export type PhoneToRelayMessage = HelloMessage | AudioRequestMessage | AckRequestMessage;

type Obj = Record<string, unknown>;

function isObj(value: unknown): value is Obj {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** True when every key is allowed and every required key is present. */
function keysFit(o: Obj, required: readonly string[], optional: readonly string[] = []): boolean {
  const keys = Object.keys(o);
  return (
    required.every((k) => k in o) && keys.every((k) => required.includes(k) || optional.includes(k))
  );
}

const isStr = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const isTier = (v: unknown): v is Tier => v === 1 || v === 2;
const isType = (v: unknown): v is CallEventType =>
  typeof v === "string" && (CALL_EVENT_TYPES as readonly string[]).includes(v);
const isResult = (v: unknown): v is AckResult =>
  typeof v === "string" && (ACK_RESULTS as readonly string[]).includes(v);
const isBuffer = (v: unknown): v is ArrayBuffer =>
  Object.prototype.toString.call(v) === "[object ArrayBuffer]";

const CALL_REQUIRED = ["type", "incidentId", "at"] as const;
const CALL_OPTIONAL = ["tier", "name", "role"] as const;

/** Parses the fields of a Call_Event (without `kind`). `at` must be a parseable time. */
function parseCallInfo(o: Obj): CallInfo | undefined {
  if (!keysFit(o, CALL_REQUIRED, CALL_OPTIONAL)) return undefined;
  if (!isType(o.type) || !isStr(o.incidentId) || !isStr(o.at)) return undefined;
  if (Number.isNaN(Date.parse(o.at))) return undefined;
  if ("tier" in o && !isTier(o.tier)) return undefined;
  if ("name" in o && !isStr(o.name)) return undefined;
  if ("role" in o && !isStr(o.role)) return undefined;
  return {
    type: o.type,
    incidentId: o.incidentId,
    at: o.at,
    ...("tier" in o ? { tier: o.tier as Tier } : {}),
    ...("name" in o ? { name: o.name as string } : {}),
    ...("role" in o ? { role: o.role as string } : {}),
  };
}

/** Returns the typed message, or undefined to ignore it with no reply (8.7). */
export function parseMessage(data: unknown): PhoneMessage | undefined {
  if (!isObj(data)) return undefined;
  switch (data.kind) {
    case "hello":
      return keysFit(data, ["kind"]) ? { kind: "hello" } : undefined;
    case "heartbeat":
      return keysFit(data, ["kind"]) ? { kind: "heartbeat" } : undefined;
    case "hello-reply": {
      if (!keysFit(data, ["kind"], ["call"])) return undefined;
      if (!("call" in data)) return { kind: "hello-reply" };
      if (!isObj(data.call)) return undefined;
      const call = parseCallInfo(data.call);
      return call === undefined ? undefined : { kind: "hello-reply", call };
    }
    case "call-event": {
      const { kind: _kind, ...rest } = data;
      const call = parseCallInfo(rest);
      return call === undefined ? undefined : { kind: "call-event", ...call };
    }
    case "audio-request":
      if (!keysFit(data, ["kind", "requestId", "incidentId", "tier"])) return undefined;
      if (!isStr(data.requestId) || !isStr(data.incidentId) || !isTier(data.tier)) return undefined;
      return {
        kind: "audio-request",
        requestId: data.requestId,
        incidentId: data.incidentId,
        tier: data.tier,
      };
    case "audio-reply": {
      if (data.ok === false) {
        if (!keysFit(data, ["kind", "requestId", "ok"]) || !isStr(data.requestId)) return undefined;
        return { kind: "audio-reply", requestId: data.requestId, ok: false };
      }
      if (data.ok === true) {
        if (!keysFit(data, ["kind", "requestId", "ok", "bytes", "mime"])) return undefined;
        if (!isStr(data.requestId) || !isBuffer(data.bytes) || !isStr(data.mime)) return undefined;
        return {
          kind: "audio-reply",
          requestId: data.requestId,
          ok: true,
          bytes: data.bytes,
          mime: data.mime,
        };
      }
      return undefined;
    }
    case "ack-request":
      if (!keysFit(data, ["kind", "requestId", "incidentId"])) return undefined;
      if (!isStr(data.requestId) || !isStr(data.incidentId)) return undefined;
      return { kind: "ack-request", requestId: data.requestId, incidentId: data.incidentId };
    case "ack-result":
      if (!keysFit(data, ["kind", "requestId", "result"])) return undefined;
      if (!isStr(data.requestId) || !isResult(data.result)) return undefined;
      return { kind: "ack-result", requestId: data.requestId, result: data.result };
    default:
      return undefined;
  }
}

/** Phone side: accepts only what the relay sends; anything else is ignored. */
export function parseRelayMessage(data: unknown): RelayToPhoneMessage | undefined {
  const m = parseMessage(data);
  if (m === undefined) return undefined;
  switch (m.kind) {
    case "hello-reply":
    case "heartbeat":
    case "call-event":
    case "audio-reply":
    case "ack-result":
      return m;
    default:
      return undefined;
  }
}

/** Relay side: accepts only what the phone sends; anything else is ignored. */
export function parsePhoneMessage(data: unknown): PhoneToRelayMessage | undefined {
  const m = parseMessage(data);
  if (m === undefined) return undefined;
  switch (m.kind) {
    case "hello":
    case "audio-request":
    case "ack-request":
      return m;
    default:
      return undefined;
  }
}
