/**
 * Script_Builder (voice-operator design "Script_Builder").
 * Pure: no clock, no randomness, no AWS imports. Shared by the Call_Step and the virtual phone.
 */

export type ScriptLevel = 0 | 1 | 2 | 3;
export type ScriptTier = 1 | 2;

export interface ScriptInput {
  /** Incident severity, 0 to 3. */
  readonly level: ScriptLevel;
  /** Incident `summary`, read verbatim (escaped only). */
  readonly summary: string;
  /** Seconds from the alarm (`occurredAt`) to the `call_requested` event. */
  readonly elapsedSeconds: number;
  /** On-call position: 1 primary, 2 secondary. */
  readonly tier: ScriptTier;
  /** On-call name from the roster entry. */
  readonly onCallName: string;
  /**
   * M8 slot: optional lead-in sentence placed right after the opening sentence.
   * Plain text, escaped here. Nothing sets it yet.
   */
  readonly intro?: string;
}

export const OPENING_SENTENCE = "This is The Operator. Sirenus has detected an incident.";
export const PRIMARY_UNANSWERED_SENTENCE = "The primary did not answer.";
export const KEY_MENU_SENTENCE = "Press 1 to acknowledge. Press 9 to hear this again.";

const LEVEL_WORDS: Readonly<Record<ScriptLevel, string>> = {
  0: "zero",
  1: "one",
  2: "two",
  3: "three",
};

const PROSODY_OPEN = '<prosody rate="slow">';
const PROSODY_CLOSE = "</prosody>";

/** Escapes all five XML special characters. */
export function escapeSsml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Fixed buckets: under one minute, else whole minutes rounded down. */
export function elapsedWording(elapsedSeconds: number): string {
  const minutes = Number.isFinite(elapsedSeconds) ? Math.floor(elapsedSeconds / 60) : 0;
  if (minutes < 1) return "less than a minute ago";
  return minutes === 1 ? "1 minute ago" : `${minutes} minutes ago`;
}

/** One full sentence in its own prosody element. `ssmlBody` must already be escaped. */
function sentence(ssmlBody: string): string {
  return `${PROSODY_OPEN}${ssmlBody}${PROSODY_CLOSE}`;
}

export function buildScript(input: ScriptInput): string {
  const parts: string[] = [sentence(OPENING_SENTENCE)];

  if (input.intro !== undefined && input.intro !== "") {
    parts.push(sentence(escapeSsml(input.intro)));
  }

  parts.push(sentence(`Calling ${escapeSsml(input.onCallName)}.`));

  if (input.tier === 2) {
    parts.push(sentence(PRIMARY_UNANSWERED_SENTENCE));
  }

  parts.push(sentence(`Incident level ${LEVEL_WORDS[input.level]}.`));
  // The summary text sits verbatim between the fixed markup; the separator stop is outside it.
  parts.push(sentence(`${escapeSsml(input.summary)}.`));
  parts.push(sentence(`The alarm fired ${elapsedWording(input.elapsedSeconds)}.`));
  parts.push(sentence(KEY_MENU_SENTENCE));

  return `<speak>${parts.join(" ")}</speak>`;
}
