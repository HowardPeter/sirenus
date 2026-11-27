// Argument parsing for the Fake_Device. Pure: no I/O, no clock.
// Design: "Argument parsing". Requirements 1.1 to 1.5, 2.1 to 2.5.

import { fileURLToPath } from 'node:url';

export type Mode = 'show' | 'probe' | 'retained';

export type Settings = {
  mode: Mode;
  name: string;
  /** Seconds from process start. `null` when no Timeout applies (show without --timeout). */
  timeoutSeconds: number | null;
  outputsPath: string;
  /** Colour flag from the shell (stdout is a terminal). */
  color: boolean;
};

export type ArgsErrorKind =
  | 'invalid-mode'
  | 'invalid-name'
  | 'invalid-timeout'
  | 'unknown-flag'
  | 'missing-value';

export type ArgsError = {
  kind: ArgsErrorKind;
  /** The user-typed mode, name, timeout value or flag that caused the error. */
  value: string;
  /** One line that names the cause; contains only fixed text and `value`. */
  message: string;
};

export type ParseResult = { ok: true; settings: Settings } | { ok: false; error: ArgsError };

export const DEFAULT_NAME = 'sim-1';
/** Absolute path to `infra/outputs/core.json`, resolved from this file (repo root is four levels up). */
export const DEFAULT_OUTPUTS_PATH = fileURLToPath(
  new URL('../../../../infra/outputs/core.json', import.meta.url),
);
export const DEFAULT_TIMEOUT_SECONDS = { probe: 600, retained: 10 } as const;

const MODES: readonly string[] = ['show', 'probe', 'retained'];
const NAME_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const NUMBER_PATTERN = /^\d+(\.\d+)?$/;
const VALUE_FLAGS: readonly string[] = ['--name', '--outputs', '--timeout'];

function fail(kind: ArgsErrorKind, value: string, message: string): ParseResult {
  return { ok: false, error: { kind, value, message } };
}

/**
 * Parse the arguments after the script name.
 * `color` is passed by the shell; the parser does not look at the terminal.
 */
export function parseArgs(argv: readonly string[], color = false): ParseResult {
  let mode: string | undefined;
  let name = DEFAULT_NAME;
  let outputsPath = DEFAULT_OUTPUTS_PATH;
  let timeoutText: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg.startsWith('-')) {
      if (!VALUE_FLAGS.includes(arg)) {
        return fail('unknown-flag', arg, `unknown flag: ${arg}`);
      }
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
        return fail('missing-value', arg, `flag needs a value: ${arg}`);
      }
      i++;
      if (arg === '--name') name = next;
      else if (arg === '--outputs') outputsPath = next;
      else timeoutText = next;
    } else if (mode === undefined) {
      mode = arg;
    } else {
      return fail('invalid-mode', arg, `invalid mode: ${arg}`);
    }
  }

  const chosen = mode ?? 'show';
  if (!MODES.includes(chosen)) {
    return fail('invalid-mode', chosen, `invalid mode: ${chosen}`);
  }
  if (!NAME_PATTERN.test(name)) {
    return fail('invalid-name', name, `invalid name: ${name}`);
  }

  let timeoutSeconds: number | null = null;
  if (timeoutText !== undefined) {
    const parsed = NUMBER_PATTERN.test(timeoutText) ? Number(timeoutText) : NaN;
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return fail('invalid-timeout', timeoutText, `invalid timeout: ${timeoutText}`);
    }
    timeoutSeconds = parsed;
  } else if (chosen === 'probe' || chosen === 'retained') {
    timeoutSeconds = DEFAULT_TIMEOUT_SECONDS[chosen];
  }

  return {
    ok: true,
    settings: { mode: chosen as Mode, name, timeoutSeconds, outputsPath, color },
  };
}
