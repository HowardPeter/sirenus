// Thin async adapter: lets the synchronous MemoryTable satisfy the engine's TableStore port.
import type { Clause, Condition as StoreCondition, TableStore, TxOp } from "../../engine/store";
import type { ItemKey } from "../../engine/table";
import { cond, type Condition, type MemoryTable, type WriteOp } from "./memory-table";

function clauseToCondition(clause: Clause): Condition {
  switch (clause.kind) {
    case "itemNotExists":
      return cond.notExists;
    case "itemExists":
      return cond.exists;
    case "attrEquals":
      return cond.attrEquals(clause.attr, clause.value);
    case "attrNotExists":
      return cond.attrNotExists(clause.attr);
  }
}

function toCondition(when: StoreCondition | undefined): Condition | undefined {
  return when === undefined || when.length === 0 ? undefined : cond.and(...when.map(clauseToCondition));
}

function toWriteOp(op: TxOp): WriteOp {
  const condition = toCondition(op.when);
  switch (op.kind) {
    case "put":
      return { kind: "put", item: op.item, ...(condition && { condition }) };
    case "delete":
      return { kind: "delete", key: op.key, ...(condition && { condition }) };
    case "check":
      return { kind: "check", key: op.key, condition: condition ?? cond.exists };
    case "update":
      return {
        kind: "update",
        key: op.key,
        ...(op.set && { set: op.set }),
        ...(op.remove && { remove: op.remove }),
        ...(op.add && { add: op.add }),
        ...(condition && { condition }),
      };
  }
}

export function asyncStore(table: MemoryTable): TableStore {
  return {
    async getItem(key: ItemKey) {
      return table.get(key);
    },
    async transactWrite(ops) {
      table.transactWrite(ops.map(toWriteOp));
    },
  };
}
