// Fake SSM `GetParameters` (voice-operator 2.1, 3.3). Like the real service, a missing name is not
// an error: it is listed in `InvalidParameters` of a successful answer. Faults can still be injected.
import type { FakeClock } from "./fake-clock";

export interface FakeSsmInput {
  readonly Names: readonly string[];
  readonly WithDecryption?: boolean;
}

export interface FakeSsmOutput {
  readonly Parameters: { Name: string; Value: string }[];
  readonly InvalidParameters: string[];
}

export interface FakeSsmOptions {
  /** Stored parameters by name. */
  readonly values?: Readonly<Record<string, string>>;
  /** Names always reported as invalid, even when a value is stored. */
  readonly invalidNames?: readonly string[];
  /** Used with `latencyMs` to spend fake time per call. */
  readonly clock?: FakeClock;
  readonly latencyMs?: number;
}

export interface FakeSsm {
  getParameters(input: FakeSsmInput): Promise<FakeSsmOutput>;
  setValue(name: string, value: string): void;
  /** Marks names as invalid from now on (replaces the earlier list). */
  setInvalid(names: readonly string[]): void;
  /** The next calls reject with these errors, one per call, then answer normally. */
  failNext(...errors: Error[]): void;
  readonly calls: readonly FakeSsmInput[];
}

/** Error with an SDK-style `name`, for fault injection. */
export function namedError(name: string, message = name): Error {
  const err = new Error(message);
  err.name = name;
  return err;
}

export function createFakeSsm(options: FakeSsmOptions = {}): FakeSsm {
  const values = new Map(Object.entries(options.values ?? {}));
  let invalid = new Set(options.invalidNames ?? []);
  const faults: Error[] = [];
  const calls: FakeSsmInput[] = [];

  return {
    async getParameters(input) {
      calls.push({ Names: [...input.Names], WithDecryption: input.WithDecryption });
      if (options.clock && options.latencyMs) options.clock.advance(options.latencyMs);
      const fault = faults.shift();
      if (fault) throw fault;
      const Parameters: { Name: string; Value: string }[] = [];
      const InvalidParameters: string[] = [];
      for (const name of input.Names) {
        const value = values.get(name);
        if (value === undefined || invalid.has(name)) InvalidParameters.push(name);
        else Parameters.push({ Name: name, Value: value });
      }
      return { Parameters, InvalidParameters };
    },
    setValue: (name, value) => void values.set(name, value),
    setInvalid(names) {
      invalid = new Set(names);
    },
    failNext: (...errors) => void faults.push(...errors),
    calls,
  };
}
