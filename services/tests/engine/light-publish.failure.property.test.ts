// Feature: beacon-firmware, Property 5: failures and skips return normally with one log line and an unchanged table
// **Validates: Requirements 1.5, 1.6, 1.7, 2.1, 2.2, 2.3, 2.7, 2.9, 2.10**
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { CALL_DEADLINE_MS, publishCurrentState } from "../../engine/light-publish";
import { incidentKey } from "../../engine/table";
import { captureConsole, type ConsoleCapture } from "../support/console-capture";
import { createFakeClock } from "../support/fake-clock";
import { createFakeIot, createFakeLightReader } from "../support/fake-iot";
import { MemoryTable } from "../support/memory-table";

const TOPIC = "test/beacon/signal";
const GOOD_ENDPOINT = "iot.test.invalid";

type Level = 0 | 1 | 2 | 3;
const levelArb = fc.constantFrom<Level>(0, 1, 2, 3);
const idArb = fc.stringMatching(/^[a-z0-9-]{4,20}$/);
const missingArb = fc.constantFrom<string | undefined>(undefined, "");

type Scenario =
  | { kind: "config"; endpoint: string | undefined; topic: string | undefined }
  | { kind: "read_fail"; level: Level; timeout: boolean }
  | { kind: "no_seq"; level: Level }
  | { kind: "missing_item" }
  | { kind: "no_light_level"; bad: unknown }
  | { kind: "deadline_before_publish"; level: Level }
  | { kind: "publish_fail"; level: Level; delays: [number, number]; closed: boolean }
  | { kind: "publish_fail_no_time"; level: Level };

const scenarioArb: fc.Arbitrary<Scenario> = fc.oneof(
  fc
    .record({ endpoint: missingArb, topic: missingArb, goodEndpoint: fc.boolean(), goodTopic: fc.boolean() })
    .filter((c) => !(c.goodEndpoint && c.goodTopic))
    .map((c): Scenario => ({
      kind: "config",
      endpoint: c.goodEndpoint ? GOOD_ENDPOINT : c.endpoint,
      topic: c.goodTopic ? TOPIC : c.topic,
    })),
  fc.record({ kind: fc.constant("read_fail" as const), level: levelArb, timeout: fc.boolean() }),
  fc.record({ kind: fc.constant("no_seq" as const), level: levelArb }),
  fc.constant<Scenario>({ kind: "missing_item" }),
  fc.record({
    kind: fc.constant("no_light_level" as const),
    bad: fc.constantFrom<unknown>(undefined, null, 4, -1, 1.5, "2", true),
  }),
  fc.record({ kind: fc.constant("deadline_before_publish" as const), level: levelArb }),
  fc.record({
    kind: fc.constant("publish_fail" as const),
    level: levelArb,
    delays: fc.tuple(fc.integer({ min: 0, max: 999 }), fc.integer({ min: 0, max: 999 })),
    closed: fc.boolean(),
  }),
  fc.record({ kind: fc.constant("publish_fail_no_time" as const), level: levelArb }),
);

let capture: ConsoleCapture | undefined;
afterEach(() => capture?.restore());

describe("Feature: beacon-firmware, Property 5: failures and skips", () => {
  it("returns normally with exactly one log line, an unchanged table and at most one retry", async () => {
    await fc.assert(
      fc.asyncProperty(idArb, scenarioArb, async (id, sc) => {
        capture?.restore();
        const cap = (capture = captureConsole());
        const clock = createFakeClock(1_700_000_000_000);
        const table = new MemoryTable();
        const iot = createFakeIot({ clock });
        const reader = createFakeLightReader(table, { clock });
        let env: Record<string, string | undefined> = { IOT_DATA_ENDPOINT: GOOD_ENDPOINT, SIGNAL_TOPIC: TOPIC };

        const put = (item: Record<string, unknown>): void => table.put({ ...incidentKey(id), ...item });
        let expectedMsg = "";
        let expectedFields: Record<string, unknown> = {};
        let publishes: [number, number] = [0, 0];

        switch (sc.kind) {
          case "config":
            put({ status: "open", lightLevel: 2, seqCounter: 1 });
            env = { IOT_DATA_ENDPOINT: sc.endpoint, SIGNAL_TOPIC: sc.topic };
            expectedMsg = "light_config_missing";
            expectedFields = { variable: sc.endpoint ? "SIGNAL_TOPIC" : "IOT_DATA_ENDPOINT" };
            break;
          case "read_fail":
            put({ status: "open", lightLevel: sc.level, seqCounter: 1 });
            reader.next(sc.timeout ? { delayMs: 1000 } : { fail: new Error("read boom") });
            expectedMsg = "light_read_failed";
            break;
          case "no_seq":
            put({ status: "open", lightLevel: sc.level });
            expectedMsg = "light_read_failed";
            break;
          case "missing_item":
            expectedMsg = "light_publish_skipped";
            expectedFields = { reason: "incident_not_found" };
            break;
          case "no_light_level":
            put({ status: "open", seqCounter: 1, ...(sc.bad === undefined ? {} : { lightLevel: sc.bad }) });
            expectedMsg = "light_publish_skipped";
            expectedFields = { reason: "no_light_level" };
            break;
          case "deadline_before_publish":
            put({ status: "open", lightLevel: sc.level, seqCounter: 1 });
            // The read starts with time left, then the whole deadline passes before the first publish.
            reader.setBeforeReadHook(() => clock.advance(CALL_DEADLINE_MS));
            expectedMsg = "light_publish_skipped";
            expectedFields = { reason: "deadline" };
            break;
          case "publish_fail":
            put(sc.closed ? { status: "closed", seqCounter: 1 } : { status: "open", lightLevel: sc.level, seqCounter: 1 });
            // Each failure takes under one request timeout, so time is left for exactly one retry.
            iot.next(
              { delayMs: sc.delays[0], fail: new Error("publish boom") },
              { delayMs: sc.delays[1], fail: new Error("publish boom") },
            );
            iot.failAll(new Error("publish boom"));
            expectedMsg = "light_publish_failed";
            publishes = [2, 2];
            break;
          case "publish_fail_no_time":
            put({ status: "open", lightLevel: sc.level, seqCounter: 1 });
            // The deadline passes during the first publish, so there is no retry.
            iot.setBeforePublishHook(() => clock.advance(CALL_DEADLINE_MS));
            iot.failAll(new Error("publish boom"));
            expectedMsg = "light_publish_failed";
            publishes = [1, 1];
            break;
        }

        const before = table.scan();
        const startedAt = clock.now();

        await expect(publishCurrentState(id, { env, reader, port: iot, now: clock.now })).resolves.toBeUndefined();

        const lines = cap.lines();
        expect(lines).toHaveLength(1);
        expect(lines[0]?.parsed?.["msg"]).toBe(expectedMsg);
        expect(lines[0]?.parsed).toMatchObject({ incidentId: id, ...expectedFields });
        expect(table.scan()).toEqual(before);

        expect(iot.published).toHaveLength(publishes[0]);
        // No publish starts after the 2 s deadline.
        for (const p of iot.published) expect(p.at - startedAt).toBeLessThan(CALL_DEADLINE_MS);
        if (sc.kind === "publish_fail") {
          expect(iot.published.every((p) => !p.delivered)).toBe(true);
          expect(iot.retained(TOPIC)).toBeUndefined();
        }
      }),
      { numRuns: 200 },
    );
  });
});
