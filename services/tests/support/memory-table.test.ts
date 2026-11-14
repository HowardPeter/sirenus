import { describe, expect, it } from "vitest";
import { incidentKey, stepMarkerKey, timelineEventKey } from "../../engine/table";
import {
  cond,
  ConditionalCheckFailedError,
  MemoryTable,
  TableFaultError,
  TransactionCancelledError,
} from "./memory-table";

const key = incidentKey("inc-1");

function cancelled(fn: () => void): TransactionCancelledError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(TransactionCancelledError);
    return error as TransactionCancelledError;
  }
  throw new Error("expected the transaction to be cancelled");
}

describe("MemoryTable basic operations", () => {
  it("puts, gets copies and deletes", () => {
    const table = new MemoryTable();
    table.put({ ...key, status: "open" });
    const read = table.get(key);
    expect(read).toEqual({ ...key, status: "open" });
    (read as Record<string, unknown>).status = "mutated";
    expect(table.get(key)?.status).toBe("open");
    table.delete(key);
    expect(table.get(key)).toBeUndefined();
  });

  it("enforces a put condition with ConditionalCheckFailedError", () => {
    const table = new MemoryTable();
    table.put({ ...key, n: 1 }, cond.notExists);
    expect(() => table.put({ ...key, n: 2 }, cond.notExists)).toThrow(ConditionalCheckFailedError);
    expect(table.get(key)?.n).toBe(1);
  });

  it("update creates a missing item, sets, removes and adds", () => {
    const table = new MemoryTable();
    table.update({ key, set: { status: "open", tmp: "x" }, add: { seqCounter: 1 } });
    table.update({ key, remove: ["tmp"], add: { seqCounter: 2 }, condition: cond.attrEquals("status", "open") });
    expect(table.get(key)).toEqual({ ...key, status: "open", seqCounter: 3 });
    expect(() => table.update({ key, set: { a: 1 }, condition: cond.attrEquals("status", "closed") })).toThrow(
      ConditionalCheckFailedError,
    );
  });

  it("queries one partition by sort-key prefix in sort order", () => {
    const table = new MemoryTable();
    table.put({ ...timelineEventKey("inc-1", 10), type: "b" });
    table.put({ ...timelineEventKey("inc-1", 2), type: "a" });
    table.put({ ...stepMarkerKey("inc-1", "light_set#2"), seq: 2 });
    table.put({ ...incidentKey("inc-1") });
    table.put({ ...timelineEventKey("inc-2", 1), type: "other" });
    expect(table.query("inc-1", "E#").map((i) => i.type)).toEqual(["a", "b"]);
    expect(table.query("inc-1")).toHaveLength(4);
  });
});

describe("MemoryTable transactions", () => {
  it("applies all operations together", () => {
    const table = new MemoryTable();
    table.put({ ...key, seqCounter: 0 });
    table.transactWrite([
      { kind: "update", key, add: { seqCounter: 1 }, condition: cond.attrEquals("seqCounter", 0) },
      { kind: "put", item: { ...timelineEventKey("inc-1", 1), type: "opened" }, condition: cond.notExists },
    ]);
    expect(table.get(key)?.seqCounter).toBe(1);
    expect(table.get(timelineEventKey("inc-1", 1))?.type).toBe("opened");
  });

  it("applies nothing and reports per-operation reasons when a condition fails", () => {
    const table = new MemoryTable();
    table.put({ ...key, seqCounter: 5 });
    const error = cancelled(() =>
      table.transactWrite([
        { kind: "update", key, add: { seqCounter: 1 }, condition: cond.attrEquals("seqCounter", 4) },
        { kind: "put", item: { ...timelineEventKey("inc-1", 5), type: "x" } },
      ]),
    );
    expect(error.reasons).toEqual(["ConditionalCheckFailed", "None"]);
    expect(table.get(key)?.seqCounter).toBe(5);
    expect(table.get(timelineEventKey("inc-1", 5))).toBeUndefined();
  });

  it("evaluates check and delete operations", () => {
    const table = new MemoryTable();
    table.put({ ...key, status: "open" });
    const other = stepMarkerKey("inc-1", "s");
    table.put({ ...other, seq: 1 });
    table.transactWrite([
      { kind: "check", key, condition: cond.attrEquals("status", "open") },
      { kind: "delete", key: other, condition: cond.exists },
    ]);
    expect(table.get(other)).toBeUndefined();
    expect(
      cancelled(() => table.transactWrite([{ kind: "check", key, condition: cond.attrEquals("status", "closed") }]))
        .reasons,
    ).toEqual(["ConditionalCheckFailed"]);
  });

  it("rejects two operations on one item", () => {
    const table = new MemoryTable();
    expect(() =>
      table.transactWrite([
        { kind: "put", item: { ...key } },
        { kind: "update", key, set: { a: 1 } },
      ]),
    ).toThrow(/same item twice/);
  });
});

describe("MemoryTable injection", () => {
  it("injected conflicts cancel with TransactionConflict, apply nothing, then clear", () => {
    const table = new MemoryTable();
    table.conflictNext(1);
    const put = [{ kind: "put", item: { ...key } }] as const;
    expect(cancelled(() => table.transactWrite(put)).reasons).toEqual(["TransactionConflict"]);
    expect(table.get(key)).toBeUndefined();
    table.transactWrite(put);
    expect(table.get(key)).toBeDefined();
  });

  it("fails the nth write before the commit and applies nothing", () => {
    const table = new MemoryTable();
    table.failWriteAt(2);
    table.put({ ...key, n: 1 });
    expect(() => table.put({ ...key, n: 2 })).toThrow(TableFaultError);
    expect(table.get(key)?.n).toBe(1);
    table.put({ ...key, n: 3 });
    expect(table.get(key)?.n).toBe(3);
    expect(table.writes).toBe(3);
  });

  it("fails after the commit to model a lost response, for transactions too", () => {
    const table = new MemoryTable();
    table.failWriteAt(1, "after");
    expect(() => table.transactWrite([{ kind: "put", item: { ...key } }])).toThrow(TableFaultError);
    expect(table.get(key)).toBeDefined();
  });

  it("lets a hook commit a competing write first, so the condition fails", () => {
    const table = new MemoryTable();
    table.put({ ...key, seqCounter: 4 });
    table.setBeforeWriteHook(() => table.update({ key, add: { seqCounter: 1 } }));
    const error = cancelled(() =>
      table.transactWrite([{ kind: "update", key, add: { seqCounter: 1 }, condition: cond.attrEquals("seqCounter", 4) }]),
    );
    expect(error.reasons).toEqual(["ConditionalCheckFailed"]);
    expect(table.get(key)?.seqCounter).toBe(5);
  });

  it("clearInjection removes all rules", () => {
    const table = new MemoryTable();
    table.conflictNext(5);
    table.failWriteAt(1);
    table.clearInjection();
    table.put({ ...key });
    table.transactWrite([{ kind: "update", key, set: { a: 1 } }]);
    expect(table.get(key)?.a).toBe(1);
  });
});
