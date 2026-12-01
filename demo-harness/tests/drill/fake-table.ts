// In-memory DynamoDB stand-in for the store tests. It evaluates the small expression
// subset the store uses, so a condition written wrongly in the store fails here.
import {
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import type { TableLike } from "../../src/drill/store.js";

type Item = Record<string, any>;
type Ctx = { names: Record<string, string>; values: Record<string, any> };

export const key = (pk: string, sk: string) => `${pk}\u0000${sk}`;

function conditionFailed(): Error {
  const e = new Error("The conditional request failed");
  e.name = "ConditionalCheckFailedException";
  return e;
}

function evalTerm(term: string, item: Item | undefined, c: Ctx): boolean {
  const name = (n: string) => c.names[n] ?? n;
  let m = /^attribute_not_exists\((\S+)\)$/.exec(term);
  if (m) return !item || item[name(m[1])] === undefined;
  m = /^attribute_exists\((\S+)\)$/.exec(term);
  if (m) return !!item && item[name(m[1])] !== undefined;
  m = /^(\S+) IN \((.*)\)$/.exec(term);
  if (m) {
    const v = item?.[name(m[1])];
    return m[2].split(",").some((p) => c.values[p.trim()] === v);
  }
  m = /^(\S+) (=|<) (\S+)$/.exec(term);
  if (m) {
    const l = item?.[name(m[1])];
    const r = c.values[m[3]];
    if (l === undefined) return false;
    return m[2] === "=" ? l === r : l < r;
  }
  throw new Error(`fake table: unsupported condition term "${term}"`);
}

function evalCondition(expr: string | undefined, item: Item | undefined, c: Ctx): boolean {
  if (!expr) return true;
  return expr.split(" OR ").some((or) => or.split(" AND ").every((t) => evalTerm(t.trim(), item, c)));
}

function applyUpdate(expr: string, item: Item, c: Ctx): void {
  const body = expr.replace(/^SET\s+/, "");
  for (const part of body.split(/,\s*(?=[#\w.]+\s*=)/)) {
    const eq = part.indexOf("=");
    const lhs = part.slice(0, eq).trim();
    const rhs = part.slice(eq + 1).trim();
    const attr = c.names[lhs] ?? lhs;
    const m = /^if_not_exists\((\S+),\s*(\S+)\)(?:\s*\+\s*(\S+))?$/.exec(rhs);
    if (m) {
      const cur = item[c.names[m[1]] ?? m[1]];
      const base = cur === undefined ? c.values[m[2]] : cur;
      item[attr] = m[3] ? base + c.values[m[3]] : base;
    } else {
      item[attr] = c.values[rhs];
    }
  }
}

export interface FakeTable extends TableLike {
  items: Map<string, Item>;
  /** Commands seen, in order. */
  sent: unknown[];
  /** Runs once before the next UpdateCommand is applied (simulates a concurrent writer). */
  beforeNextUpdate?: () => void;
}

export function createFakeTable(): FakeTable {
  const items = new Map<string, Item>();
  const sent: unknown[] = [];
  const table: FakeTable = {
    items,
    sent,
    async send(command: unknown) {
      sent.push(command);
      if (command instanceof PutCommand) {
        const { Item, ConditionExpression, ExpressionAttributeNames, ExpressionAttributeValues } = command.input;
        const k = key(Item!.pk, Item!.sk);
        const ctx = { names: ExpressionAttributeNames ?? {}, values: ExpressionAttributeValues ?? {} };
        if (!evalCondition(ConditionExpression, items.get(k), ctx)) throw conditionFailed();
        items.set(k, structuredClone(Item!));
        return {};
      }
      if (command instanceof GetCommand) {
        const { pk, sk } = command.input.Key!;
        const it = items.get(key(pk, sk));
        return { Item: it ? structuredClone(it) : undefined };
      }
      if (command instanceof DeleteCommand) {
        const { Key, ConditionExpression, ExpressionAttributeNames, ExpressionAttributeValues } = command.input;
        const k = key(Key!.pk, Key!.sk);
        const ctx = { names: ExpressionAttributeNames ?? {}, values: ExpressionAttributeValues ?? {} };
        if (!evalCondition(ConditionExpression, items.get(k), ctx)) throw conditionFailed();
        items.delete(k);
        return {};
      }
      if (command instanceof UpdateCommand) {
        if (table.beforeNextUpdate) {
          const f = table.beforeNextUpdate;
          table.beforeNextUpdate = undefined;
          f();
        }
        const { Key, UpdateExpression, ConditionExpression, ExpressionAttributeNames, ExpressionAttributeValues } =
          command.input;
        const k = key(Key!.pk, Key!.sk);
        const ctx = { names: ExpressionAttributeNames ?? {}, values: ExpressionAttributeValues ?? {} };
        const existing = items.get(k);
        if (!evalCondition(ConditionExpression, existing, ctx)) throw conditionFailed();
        const next = existing ? structuredClone(existing) : { pk: Key!.pk, sk: Key!.sk };
        applyUpdate(UpdateExpression!, next, ctx);
        items.set(k, next);
        return {};
      }
      if (command instanceof QueryCommand) {
        const { ExpressionAttributeValues, ScanIndexForward, Limit } = command.input;
        const pk = ExpressionAttributeValues![":pk"];
        let rows = [...items.values()].filter((i) => i.pk === pk).sort((a, b) => (a.sk < b.sk ? -1 : 1));
        if (ScanIndexForward === false) rows.reverse();
        if (Limit) rows = rows.slice(0, Limit);
        return { Items: rows.map((r) => structuredClone(r)) };
      }
      throw new Error("fake table: unexpected command");
    },
  };
  return table;
}
