import type { DeviceSignalV0 } from "../../../../contracts/device-signal/v0/types.ts";

/** The last message acted on, or null before the first one (and after No_Signal). */
export type AppliedState = DeviceSignalV0 | null;

/** Compiled schema check, passed in by the shell so the core reads no files. */
export type Validator = (data: unknown) => boolean;

export type Decision =
  | { kind: "no-signal" }
  | { kind: "invalid" }
  | { kind: "dropped"; message: DeviceSignalV0 }
  | { kind: "applied"; message: DeviceSignalV0 };

export interface StepResult {
  decision: Decision;
  state: AppliedState;
}

const decoder = new TextDecoder("utf-8", { fatal: false });

/**
 * Classify one raw payload against the Applied_State.
 * Empty is checked before parsing; bad JSON and schema failure are both "invalid".
 * The seq comparison only applies within the same incidentId.
 */
export function step(
  state: AppliedState,
  payload: string | Uint8Array,
  validate: Validator,
): StepResult {
  const text = typeof payload === "string" ? payload : decoder.decode(payload);
  if (text.length === 0) {
    return { decision: { kind: "no-signal" }, state: null };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { decision: { kind: "invalid" }, state };
  }
  if (!validate(parsed)) {
    return { decision: { kind: "invalid" }, state };
  }

  const message = parsed as DeviceSignalV0;
  if (state !== null && state.incidentId === message.incidentId && message.seq < state.seq) {
    return { decision: { kind: "dropped", message }, state };
  }
  return { decision: { kind: "applied", message }, state: message };
}
