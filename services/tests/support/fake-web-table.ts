// Fake web table (control-room-ui design "Data Models": CONN, CTX#, MET# items; keys `pk`, `sk`, TTL
// attribute `expiresAt` in epoch seconds). Like the real table, an expired item is still returned
// until the sweep runs, because DynamoDB TTL can lag by hours; code under test must check freshness
// itself (8.1). Tests run the sweep with `purgeExpired`. Faults can be injected per operation.
import type { FakeClock } from "./fake-clock";

export interface WebItem {
  readonly pk: string;
  readonly sk: string;
  /** Epoch seconds, the table's TTL attribute. */
  readonly expiresAt?: number;
  readonly [attr: string]: unknown;
}

export interface WebKey {
  readonly pk: string;
  readonly sk: string;
}

export type WebTableOperation = "get" | "put" | "delete" | "query" | "batchGet";

export interface WebTableCall {
  readonly operation: WebTableOperation;
  /** Keys or partition the call touched. */
  readonly keys: readonly WebKey[];
  /** Fake time at which the call started, 0 without a clock. */
  readonly at: number;
}

export interface FakeWebTable {
  get(key: WebKey): Promise<WebItem | undefined>;
  put(item: WebItem): Promise<void>;
  delete(key: WebKey): Promise<void>;
  /** All items of one partition ordered by sort key. */
  query(pk: string): Promise<WebItem[]>;
  /** Items found, in the order asked; missing keys are left out. */
  batchGet(keys: readonly WebKey[]): Promise<WebItem[]>;

  /** Direct view for assertions; bypasses faults and the call log. */
  peek(key: WebKey): WebItem | undefined;
  /** Every stored item, for whole-table assertions. */
  all(): WebItem[];
  /** Deletes items whose `expiresAt` is at or before `nowSeconds`, like the TTL sweep. Returns the count. */
  purgeExpired(nowSeconds: number): number;

  /** The next calls of this operation reject with these errors, one per call, then answer normally. */
  failNext(operation: WebTableOperation, ...errors: Error[]): void;
  /** Every call of this operation rejects with this error until `clearFaults`. */
  failAll(operation: WebTableOperation, error: Error): void;
  clearFaults(): void;

  /** Every call in order, including failed ones. */
  readonly calls: readonly WebTableCall[];
}

export interface FakeWebTableOptions {
  readonly items?: readonly WebItem[];
  readonly clock?: FakeClock;
}

const idOf = (key: WebKey): string => `${key.pk}\u0000${key.sk}`;

export function createFakeWebTable(options: FakeWebTableOptions = {}): FakeWebTable {
  const { clock } = options;
  const items = new Map<string, WebItem>();
  const calls: WebTableCall[] = [];
  const queued = new Map<WebTableOperation, Error[]>();
  const fixed = new Map<WebTableOperation, Error>();
  for (const item of options.items ?? []) items.set(idOf(item), structuredClone(item));

  /** Logs the call, then throws a queued or fixed fault for the operation, if any. */
  const enter = (operation: WebTableOperation, keys: readonly WebKey[]): void => {
    calls.push({ operation, keys: keys.map(({ pk, sk }) => ({ pk, sk })), at: clock?.now() ?? 0 });
    const fault = queued.get(operation)?.shift() ?? fixed.get(operation);
    if (fault !== undefined) throw fault;
  };

  return {
    async get(key) {
      enter("get", [key]);
      const found = items.get(idOf(key));
      return found === undefined ? undefined : structuredClone(found);
    },
    async put(item) {
      enter("put", [item]);
      items.set(idOf(item), structuredClone(item));
    },
    async delete(key) {
      enter("delete", [key]);
      items.delete(idOf(key));
    },
    async query(pk) {
      enter("query", [{ pk, sk: "" }]);
      return [...items.values()]
        .filter((item) => item.pk === pk)
        .sort((a, b) => (a.sk < b.sk ? -1 : a.sk > b.sk ? 1 : 0))
        .map((item) => structuredClone(item));
    },
    async batchGet(keys) {
      enter("batchGet", keys);
      return keys.flatMap((key) => {
        const found = items.get(idOf(key));
        return found === undefined ? [] : [structuredClone(found)];
      });
    },
    peek(key) {
      const found = items.get(idOf(key));
      return found === undefined ? undefined : structuredClone(found);
    },
    all: () => [...items.values()].map((item) => structuredClone(item)),
    purgeExpired(nowSeconds) {
      let removed = 0;
      for (const [id, item] of items) {
        if (item.expiresAt !== undefined && item.expiresAt <= nowSeconds) {
          items.delete(id);
          removed += 1;
        }
      }
      return removed;
    },
    failNext(operation, ...errors) {
      queued.set(operation, [...(queued.get(operation) ?? []), ...errors]);
    },
    failAll: (operation, error) => void fixed.set(operation, error),
    clearFaults() {
      queued.clear();
      fixed.clear();
    },
    calls,
  };
}
