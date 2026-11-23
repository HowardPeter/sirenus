// Fake IoT port for the beacon publisher (beacon-firmware 1.4, 1.9, 2.1) and a fake LightReader over the
// in-memory table model. Time moves only on the fake clock, so a 2 s deadline runs in zero real time.
// Like the real port, every publish is QoS 1 and retained; a delivered publish replaces the topic's slot.
import type { IotPort, PublishParams } from "../../engine/iot-port";
import type { LightReader } from "../../engine/light-reader";
import { incidentKey } from "../../engine/table";
import type { FakeClock } from "./fake-clock";
import type { MemoryTable } from "./memory-table";

/** Longest a single request may take; same value as `PUBLISH_TIMEOUT_MS` and `READ_TIMEOUT_MS`. */
export const FAKE_REQUEST_TIMEOUT_MS = 1000;

export interface PublishRecord extends PublishParams {
  /** 1-based call number, counting failed and timed-out calls. */
  readonly index: number;
  /** Fake time at which the call started. */
  readonly at: number;
  /** The payload parsed as JSON, or undefined when it is not JSON. */
  readonly json: unknown;
  /** True when the broker took the message, including when the answer was lost. False for failed and timed-out calls. */
  readonly delivered: boolean;
}

/** What one call does. `delayMs` is how long the request takes on the fake clock. */
export interface IotBehaviour {
  readonly delayMs?: number;
  /** Rejects the call. With `after: true` the message is stored first (the answer is lost). */
  readonly fail?: Error;
  readonly after?: boolean;
}

export interface FakeIot extends IotPort {
  /** The retained message of a topic; undefined when none. */
  retained(topic: string): string | undefined;
  /** The retained message parsed as JSON; undefined when none or not JSON. */
  retainedJson(topic: string): unknown;
  /** Every call in order, delivered or not. */
  readonly published: readonly PublishRecord[];
  /** The next calls consume these, one per call; later calls answer at once. */
  next(...behaviours: IotBehaviour[]): void;
  /** Every call without a queued behaviour fails with this error until `clearFaults`. */
  failAll(error: Error): void;
  /** Every call without a queued behaviour takes this long until `clearFaults`. */
  delayAll(ms: number): void;
  clearFaults(): void;
  /**
   * Runs at the start of a call with its 1-based number, before behaviour is applied, so a test can
   * commit a competing table write between two publishes. Disarmed while it runs.
   */
  setBeforePublishHook(hook: ((index: number) => void) | undefined): void;
}

export interface FakeIotOptions {
  readonly clock?: FakeClock;
}

function parse(payload: string): unknown {
  try {
    return JSON.parse(payload) as unknown;
  } catch {
    return undefined;
  }
}

function timeoutError(): Error {
  const err = new Error("request timed out");
  err.name = "TimeoutError";
  return err;
}

/** Runs `hook` once with the index, disarmed while it runs so its own writes do not recurse into it. */
function runHook(hook: ((index: number) => void) | undefined, index: number, rearm: () => void, disarm: () => void): void {
  if (hook === undefined) return;
  disarm();
  try {
    hook(index);
  } finally {
    rearm();
  }
}

export function createFakeIot(options: FakeIotOptions = {}): FakeIot {
  const { clock } = options;
  const slots = new Map<string, string>();
  const published: PublishRecord[] = [];
  const queue: IotBehaviour[] = [];
  let fixed: IotBehaviour | undefined;
  let hook: ((index: number) => void) | undefined;

  return {
    async publish(params, timeLeftMs) {
      const index = published.length + 1;
      const at = clock?.now() ?? 0;
      const armed = hook;
      runHook(armed, index, () => void (hook = armed), () => void (hook = undefined));
      const record = (delivered: boolean): void => {
        published.push({ ...params, index, at, json: parse(params.payload), delivered });
      };

      const behaviour = queue.shift() ?? fixed ?? {};
      if (!(timeLeftMs > 0)) {
        record(false);
        throw new Error("no time left for the publish");
      }
      const limit = Math.min(FAKE_REQUEST_TIMEOUT_MS, timeLeftMs);
      const delay = behaviour.delayMs ?? 0;
      if (delay >= limit) {
        // The caller gives up at `limit`; the message never arrives.
        clock?.advance(limit);
        record(false);
        throw timeoutError();
      }
      clock?.advance(delay);
      if (behaviour.fail !== undefined) {
        const stored = behaviour.after === true;
        if (stored) slots.set(params.topic, params.payload);
        record(stored);
        throw behaviour.fail;
      }
      slots.set(params.topic, params.payload);
      record(true);
    },
    retained: (topic) => slots.get(topic),
    retainedJson: (topic) => {
      const body = slots.get(topic);
      return body === undefined ? undefined : parse(body);
    },
    published,
    next: (...b) => void queue.push(...b),
    failAll: (error) => void (fixed = { fail: error }),
    delayAll: (ms) => void (fixed = { delayMs: ms }),
    clearFaults() {
      queue.length = 0;
      fixed = undefined;
    },
    setBeforePublishHook: (h) => void (hook = h),
  };
}

export interface ReadBehaviour {
  readonly delayMs?: number;
  readonly fail?: Error;
}

export interface FakeLightReaderOptions {
  readonly clock?: FakeClock;
}

export interface FakeLightReader extends LightReader {
  /** Number of reads attempted, including failed and timed-out ones. */
  readonly reads: number;
  /** The next reads consume these, one per read, then answer from the table. */
  next(...behaviours: ReadBehaviour[]): void;
  /** Runs at the start of a read with its 1-based number, before it is served, to interleave a table write. */
  setBeforeReadHook(hook: ((index: number) => void) | undefined): void;
}

/** Serves `getIncident` from the in-memory table, with the same timeout rule as the real reader. */
export function createFakeLightReader(table: MemoryTable, options: FakeLightReaderOptions = {}): FakeLightReader {
  const { clock } = options;
  const queue: ReadBehaviour[] = [];
  let reads = 0;
  let hook: ((index: number) => void) | undefined;
  return {
    get reads() {
      return reads;
    },
    async getIncident(incidentId, timeLeftMs) {
      reads += 1;
      const armed = hook;
      runHook(armed, reads, () => void (hook = armed), () => void (hook = undefined));
      if (!(timeLeftMs > 0)) throw new Error("no time left for the read");
      const behaviour = queue.shift() ?? {};
      const limit = Math.min(FAKE_REQUEST_TIMEOUT_MS, timeLeftMs);
      const delay = behaviour.delayMs ?? 0;
      if (delay >= limit) {
        clock?.advance(limit);
        throw timeoutError();
      }
      clock?.advance(delay);
      if (behaviour.fail !== undefined) throw behaviour.fail;
      return table.get(incidentKey(incidentId));
    },
    next: (...b) => void queue.push(...b),
    setBeforeReadHook: (h) => void (hook = h),
  };
}
