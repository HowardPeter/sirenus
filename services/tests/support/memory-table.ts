// In-memory model of the single table: conditions, transactions, conflict and fault injection.
// See design.md "Correctness Properties" and "Testing Strategy". Mirrors DynamoDB semantics that matter
// here: a transaction applies all operations or none, a failed condition cancels it with per-operation
// reasons, and an update on a missing key creates the item.
import type { ItemKey } from "../../engine/table";

export type Item = ItemKey & Record<string, unknown>;

/** A condition sees the current item (undefined when absent). */
export type Condition = (current: Item | undefined) => boolean;

export const cond = {
  notExists: ((current) => current === undefined) as Condition,
  exists: ((current) => current !== undefined) as Condition,
  attrEquals:
    (attr: string, value: unknown): Condition =>
    (current) =>
      current !== undefined && current[attr] === value,
  /** Absent item or absent attribute passes, like `attribute_not_exists`. */
  attrNotExists:
    (attr: string): Condition =>
    (current) =>
      current === undefined || current[attr] === undefined,
  and:
    (...conditions: Condition[]): Condition =>
    (current) =>
      conditions.every((c) => c(current)),
};

export interface PutOp {
  readonly kind: "put";
  readonly item: Item;
  readonly condition?: Condition;
}

export interface UpdateOp {
  readonly kind: "update";
  readonly key: ItemKey;
  readonly set?: Readonly<Record<string, unknown>>;
  readonly remove?: readonly string[];
  /** Numeric increments; an absent attribute counts as 0. */
  readonly add?: Readonly<Record<string, number>>;
  readonly condition?: Condition;
}

export interface DeleteOp {
  readonly kind: "delete";
  readonly key: ItemKey;
  readonly condition?: Condition;
}

export interface CheckOp {
  readonly kind: "check";
  readonly key: ItemKey;
  readonly condition: Condition;
}

export type WriteOp = PutOp | UpdateOp | DeleteOp | CheckOp;

export type CancellationReason = "None" | "ConditionalCheckFailed" | "TransactionConflict";

export class TransactionCancelledError extends Error {
  override readonly name = "TransactionCanceledException";
  constructor(readonly reasons: readonly CancellationReason[]) {
    super(`Transaction cancelled: ${reasons.join(",")}`);
  }
}

export class ConditionalCheckFailedError extends Error {
  override readonly name = "ConditionalCheckFailedException";
  constructor() {
    super("The conditional request failed");
  }
}

export class TableFaultError extends Error {
  override readonly name = "InjectedTableFault";
  constructor(readonly writeIndex: number) {
    super(`Injected fault at write ${writeIndex}`);
  }
}

export interface WriteContext {
  /** 1-based count of write calls made so far, including this one. */
  readonly index: number;
  readonly kind: "transact" | "put" | "update" | "delete";
  readonly keys: readonly ItemKey[];
}

/** `before`: nothing is applied. `after`: the write commits, then the caller sees an error (lost response). */
export type FaultMode = "before" | "after";

export class MemoryTable {
  private readonly items = new Map<string, Item>();
  private writeCount = 0;
  private conflictRule: ((ctx: WriteContext) => boolean) | undefined;
  private faultRule: ((ctx: WriteContext) => FaultMode | undefined) | undefined;
  private beforeWriteHook: ((ctx: WriteContext) => void) | undefined;

  // ---- reads ----

  get(key: ItemKey): Item | undefined {
    const found = this.items.get(keyId(key));
    return found === undefined ? undefined : clone(found);
  }

  /** Items of one partition ordered by sort key, optionally restricted to a sort-key prefix. */
  query(pk: string, skPrefix = ""): Item[] {
    return [...this.items.values()]
      .filter((item) => item.pk === pk && item.sk.startsWith(skPrefix))
      .sort((a, b) => (a.sk < b.sk ? -1 : a.sk > b.sk ? 1 : 0))
      .map(clone);
  }

  /** All items, for whole-table assertions such as the no-phone-data scan. */
  scan(): Item[] {
    return [...this.items.values()].map(clone);
  }

  /** Number of write calls made so far, including failed and injected ones. */
  get writes(): number {
    return this.writeCount;
  }

  // ---- writes ----

  put(item: Item, condition?: Condition): void {
    this.single("put", { kind: "put", item, ...(condition && { condition }) });
  }

  update(op: Omit<UpdateOp, "kind">): void {
    this.single("update", { kind: "update", ...op });
  }

  delete(key: ItemKey, condition?: Condition): void {
    this.single("delete", { kind: "delete", key, ...(condition && { condition }) });
  }

  transactWrite(ops: readonly WriteOp[]): void {
    if (ops.length === 0 || ops.length > 100) {
      throw new RangeError("a transaction holds 1 to 100 operations");
    }
    const keys = ops.map(opKey);
    if (new Set(keys.map(keyId)).size !== keys.length) {
      throw new Error("ValidationException: transaction targets the same item twice");
    }
    const ctx = this.begin("transact", keys);
    if (this.conflictRule?.(ctx)) {
      throw new TransactionCancelledError(ops.map(() => "TransactionConflict"));
    }
    const fault = this.faultRule?.(ctx);
    if (fault === "before") throw new TableFaultError(ctx.index);

    const reasons = ops.map((op): CancellationReason => {
      if (op.condition === undefined) return "None";
      return op.condition(this.items.get(keyId(opKey(op)))) ? "None" : "ConditionalCheckFailed";
    });
    if (reasons.some((r) => r !== "None")) throw new TransactionCancelledError(reasons);

    this.applyAll(ops);
    if (fault === "after") throw new TableFaultError(ctx.index);
  }

  // ---- injection ----

  /** Cancel matching transactions with TransactionConflict; nothing is applied. Single writes ignore it. */
  setConflictRule(rule: ((ctx: WriteContext) => boolean) | undefined): void {
    this.conflictRule = rule;
  }

  /** Fail matching write calls with a TableFaultError, before or after the commit. */
  setFaultRule(rule: ((ctx: WriteContext) => FaultMode | undefined) | undefined): void {
    this.faultRule = rule;
  }

  /** Conflict the next `count` transactions. */
  conflictNext(count: number): void {
    let remaining = count;
    this.conflictRule = () => remaining-- > 0;
  }

  /** Fail the write call with this 1-based index (counted from the table's creation). */
  failWriteAt(index: number, mode: FaultMode = "before"): void {
    this.faultRule = (ctx) => (ctx.index === index ? mode : undefined);
  }

  /**
   * Runs before the write is evaluated, so a test can commit a competing write first and so
   * simulate an interleaving. Writes made from the hook are counted like any other.
   */
  setBeforeWriteHook(hook: ((ctx: WriteContext) => void) | undefined): void {
    this.beforeWriteHook = hook;
  }

  clearInjection(): void {
    this.conflictRule = undefined;
    this.faultRule = undefined;
    this.beforeWriteHook = undefined;
  }

  // ---- internals ----

  private begin(kind: WriteContext["kind"], keys: readonly ItemKey[]): WriteContext {
    const hook = this.beforeWriteHook;
    if (hook !== undefined) {
      // Disarm while the hook runs so its own writes do not recurse into it.
      this.beforeWriteHook = undefined;
      try {
        hook({ index: this.writeCount + 1, kind, keys });
      } finally {
        this.beforeWriteHook = hook;
      }
    }
    this.writeCount += 1;
    return { index: this.writeCount, kind, keys };
  }

  private single(kind: "put" | "update" | "delete", op: PutOp | UpdateOp | DeleteOp): void {
    const ctx = this.begin(kind, [opKey(op)]);
    const fault = this.faultRule?.(ctx);
    if (fault === "before") throw new TableFaultError(ctx.index);
    if (op.condition !== undefined && !op.condition(this.items.get(keyId(opKey(op))))) {
      throw new ConditionalCheckFailedError();
    }
    this.applyAll([op]);
    if (fault === "after") throw new TableFaultError(ctx.index);
  }

  private applyAll(ops: readonly WriteOp[]): void {
    for (const op of ops) {
      switch (op.kind) {
        case "put":
          this.items.set(keyId(op.item), clone(op.item));
          break;
        case "delete":
          this.items.delete(keyId(op.key));
          break;
        case "update": {
          const next: Item = clone(this.items.get(keyId(op.key)) ?? { pk: op.key.pk, sk: op.key.sk });
          for (const [attr, value] of Object.entries(op.set ?? {})) next[attr] = structuredClone(value);
          for (const attr of op.remove ?? []) delete next[attr];
          for (const [attr, delta] of Object.entries(op.add ?? {})) {
            const base = next[attr] ?? 0;
            if (typeof base !== "number") throw new Error(`ValidationException: ${attr} is not a number`);
            next[attr] = base + delta;
          }
          this.items.set(keyId(op.key), next);
          break;
        }
        case "check":
          break;
      }
    }
  }
}

function opKey(op: WriteOp): ItemKey {
  return op.kind === "put" ? { pk: op.item.pk, sk: op.item.sk } : op.key;
}

function keyId(key: ItemKey): string {
  return `${key.pk}\u0000${key.sk}`;
}

function clone(item: Item): Item {
  return structuredClone(item);
}
