// Async table port used by the engine. The real DynamoDB document client and the in-memory test model
// both satisfy it. Conditions are declarative so each side compiles them its own way.
import {
  GetCommand,
  TransactWriteCommand,
  type DynamoDBDocumentClient,
  type TransactWriteCommandInput,
} from "@aws-sdk/lib-dynamodb";
import type { ItemKey } from "./table.js";

export type Clause =
  | { readonly kind: "itemNotExists" }
  | { readonly kind: "itemExists" }
  | { readonly kind: "attrEquals"; readonly attr: string; readonly value: string | number | boolean }
  | { readonly kind: "attrNotExists"; readonly attr: string };

/** All clauses must hold. */
export type Condition = readonly Clause[];

export type StoreItem = ItemKey & Readonly<Record<string, unknown>>;

export type TxOp =
  | { readonly kind: "put"; readonly item: StoreItem; readonly when?: Condition }
  | {
      readonly kind: "update";
      readonly key: ItemKey;
      readonly set?: Readonly<Record<string, unknown>>;
      readonly remove?: readonly string[];
      /** Numeric increments; an absent attribute counts as 0. */
      readonly add?: Readonly<Record<string, number>>;
      readonly when?: Condition;
    }
  | { readonly kind: "delete"; readonly key: ItemKey; readonly when?: Condition }
  | { readonly kind: "check"; readonly key: ItemKey; readonly when: Condition };

export interface TableStore {
  /** One strongly consistent read. */
  getItem(key: ItemKey): Promise<Readonly<Record<string, unknown>> | undefined>;
  /** All operations apply or none. A cancelled transaction throws an error named `TransactionCanceledException`. */
  transactWrite(ops: readonly TxOp[]): Promise<void>;
}

export function isTransactionCancelled(error: unknown): boolean {
  return error instanceof Error && error.name === "TransactionCanceledException";
}

interface Expression {
  expression: string | undefined;
  names: Record<string, string>;
  values: Record<string, unknown>;
}

function compileCondition(when: Condition | undefined): Expression {
  const names: Record<string, string> = {};
  const values: Record<string, unknown> = {};
  const parts = (when ?? []).map((clause, i) => {
    switch (clause.kind) {
      case "itemNotExists":
        names["#pk"] = "pk";
        return "attribute_not_exists(#pk)";
      case "itemExists":
        names["#pk"] = "pk";
        return "attribute_exists(#pk)";
      case "attrEquals":
        names[`#c${i}`] = clause.attr;
        values[`:c${i}`] = clause.value;
        return `#c${i} = :c${i}`;
      case "attrNotExists":
        names[`#c${i}`] = clause.attr;
        return `attribute_not_exists(#c${i})`;
    }
  });
  return { expression: parts.length === 0 ? undefined : parts.join(" AND "), names, values };
}

function compileUpdate(op: Extract<TxOp, { kind: "update" }>): Expression {
  const names: Record<string, string> = {};
  const values: Record<string, unknown> = {};
  const sets: string[] = [];
  const removes: string[] = [];
  const adds: string[] = [];
  Object.entries(op.set ?? {}).forEach(([attr, value], i) => {
    names[`#s${i}`] = attr;
    values[`:s${i}`] = value;
    sets.push(`#s${i} = :s${i}`);
  });
  (op.remove ?? []).forEach((attr, i) => {
    names[`#r${i}`] = attr;
    removes.push(`#r${i}`);
  });
  Object.entries(op.add ?? {}).forEach(([attr, delta], i) => {
    names[`#a${i}`] = attr;
    values[`:a${i}`] = delta;
    adds.push(`#a${i} :a${i}`);
  });
  const clauses = [
    sets.length > 0 ? `SET ${sets.join(", ")}` : "",
    removes.length > 0 ? `REMOVE ${removes.join(", ")}` : "",
    adds.length > 0 ? `ADD ${adds.join(", ")}` : "",
  ].filter((c) => c !== "");
  return { expression: clauses.join(" "), names, values };
}

function withExpressions(base: Record<string, unknown>, ...parts: Expression[]): Record<string, unknown> {
  const names = Object.assign({}, ...parts.map((p) => p.names));
  const values = Object.assign({}, ...parts.map((p) => p.values));
  return {
    ...base,
    ...(Object.keys(names).length > 0 && { ExpressionAttributeNames: names }),
    ...(Object.keys(values).length > 0 && { ExpressionAttributeValues: values }),
  };
}

/** Compiles one operation to a DynamoDB TransactWriteItem. Exported for tests. */
export function toTransactItem(
  tableName: string,
  op: TxOp,
): NonNullable<TransactWriteCommandInput["TransactItems"]>[number] {
  const cond = compileCondition(op.when);
  const condExpr = cond.expression === undefined ? {} : { ConditionExpression: cond.expression };
  switch (op.kind) {
    case "put":
      return { Put: withExpressions({ TableName: tableName, Item: op.item, ...condExpr }, cond) as never };
    case "delete":
      return { Delete: withExpressions({ TableName: tableName, Key: op.key, ...condExpr }, cond) as never };
    case "check":
      return { ConditionCheck: withExpressions({ TableName: tableName, Key: op.key, ...condExpr }, cond) as never };
    case "update": {
      const upd = compileUpdate(op);
      return {
        Update: withExpressions(
          { TableName: tableName, Key: op.key, UpdateExpression: upd.expression, ...condExpr },
          upd,
          cond,
        ) as never,
      };
    }
  }
}

export function createDynamoStore(client: DynamoDBDocumentClient, tableName: string): TableStore {
  return {
    async getItem(key) {
      const out = await client.send(new GetCommand({ TableName: tableName, Key: key, ConsistentRead: true }));
      return out.Item;
    },
    async transactWrite(ops) {
      await client.send(
        new TransactWriteCommand({ TransactItems: ops.map((op) => toTransactItem(tableName, op)) }),
      );
    },
  };
}
