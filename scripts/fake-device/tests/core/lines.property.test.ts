import fc from "fast-check";
import { describe, it } from "vitest";
import type { DeviceSignalV0 } from "../../../../contracts/device-signal/v0/types.ts";
import {
  dropLine,
  emptyPairs,
  invalidLine,
  levelLine,
  markPair,
  noSignalLine,
  offlineLine,
  readyLine,
  type AnnouncedPairs,
} from "../../src/core/lines.ts";

const RUNS = { numRuns: 100 };

const messageArb: fc.Arbitrary<DeviceSignalV0> = fc.record({
  schemaVersion: fc.constant("0" as const),
  level: fc.constantFrom(0, 1, 2, 3) as fc.Arbitrary<0 | 1 | 2 | 3>,
  incidentId: fc.oneof(
    fc.stringMatching(/^[A-Za-z0-9_-]{1,16}$/),
    fc.stringMatching(/^[a-c:]{1,4}$/),
  ),
  seq: fc.integer({ min: 1, max: 2147483647 }),
  at: fc
    .date({ min: new Date("2000-01-01T00:00:00Z"), max: new Date("2099-12-31T23:59:59Z"), noInvalidDate: true })
    .map((d) => d.toISOString()),
});

// Full range of Date: -8.64e15 .. 8.64e15 would give extended-year ISO strings, so stay in four-digit years.
const nowArb = fc.integer({ min: Date.UTC(1000, 0, 1), max: Date.UTC(9999, 11, 31) });

describe("line construction properties", () => {
  // Feature: fake-device, Property 6: each pair yields a level line once
  it("P6: each pair yields a level line once", () => {
    // **Validates: Requirements 6.1, 6.2, 7.3, 7.4**
    fc.assert(
      fc.property(fc.array(messageArb, { maxLength: 40 }), (messages) => {
        let seen: AnnouncedPairs = emptyPairs;
        const emitted: string[] = [];
        for (const m of messages) {
          const r = markPair(seen, m);
          seen = r.seen;
          if (r.isNew) emitted.push(JSON.stringify([m.incidentId, m.level]));
        }
        const distinct = new Set(messages.map((m) => JSON.stringify([m.incidentId, m.level])));
        return emitted.length === distinct.size && new Set(emitted).size === emitted.length;
      }),
      RUNS,
    );
  });

  // Feature: fake-device, Property 7: the level line has exactly seven fields with the right values
  it("P7: the level line has exactly seven fields with the right values", () => {
    // **Validates: Requirements 7.3, 7.5, 7.6, 7.7**
    fc.assert(
      fc.property(messageArb, fc.boolean(), nowArb, (m, retained, now) => {
        const withExtra = { ...m, extra: "x", calmMode: true } as unknown as DeviceSignalV0;
        const obj = JSON.parse(levelLine(withExtra, retained, now));
        const keys = Object.keys(obj).sort().join(",");
        return (
          keys === "at,event,incidentId,level,receivedAt,retained,seq" &&
          obj.event === "level" &&
          obj.incidentId === m.incidentId &&
          obj.level === m.level &&
          obj.seq === m.seq &&
          obj.at === m.at &&
          obj.retained === retained &&
          typeof obj.retained === "boolean" &&
          /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(obj.receivedAt) &&
          new Date(obj.receivedAt).getTime() === now
        );
      }),
      RUNS,
    );
  });

  // Feature: fake-device, Property 8: every line is one JSON object with event and no newline
  it("P8: every line is one JSON object with event and no newline", () => {
    // **Validates: Requirements 7.1, 9.3**
    fc.assert(
      fc.property(messageArb, fc.boolean(), nowArb, fc.string(), (m, retained, now, thing) => {
        const lines = [
          readyLine(thing),
          levelLine(m, retained, now),
          dropLine(m),
          invalidLine(),
          noSignalLine(),
          offlineLine(),
        ];
        return lines.every((l) => {
          if (l.includes("\n") || l.includes("\r")) return false;
          const parsed: unknown = JSON.parse(l);
          return (
            typeof parsed === "object" &&
            parsed !== null &&
            !Array.isArray(parsed) &&
            typeof (parsed as { event?: unknown }).event === "string"
          );
        });
      }),
      RUNS,
    );
  });
});
