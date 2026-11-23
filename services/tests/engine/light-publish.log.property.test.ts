// Feature: beacon-firmware, Property 6: One success log line per publish, without payload, endpoint or topic
// **Validates: Requirements 2.4**
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { publishCurrentState } from "../../engine/light-publish.js";
import { incidentKey } from "../../engine/table.js";
import { createFakeClock } from "../support/fake-clock";
import { createFakeIot, createFakeLightReader } from "../support/fake-iot";
import { MemoryTable } from "../support/memory-table";

const levelArb = fc.constantFrom(0, 1, 2, 3);
const idArb = fc.stringMatching(/^[a-z0-9][a-z0-9-]{3,30}$/);
const hexArb = fc.stringMatching(/^[0-9a-f]{12,24}$/);

describe("Feature: beacon-firmware, Property 6", () => {
  let logSpy: ReturnType<typeof vi.spyOn>;
  let warnSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it("logs one light_published line per publish with incident id, lightLevel and seq only", async () => {
    await fc.assert(
      fc.asyncProperty(
        idArb,
        levelArb,
        fc.integer({ min: 1, max: 100_000 }),
        hexArb,
        hexArb,
        async (id, level, seq, topicSuffix, endpointSuffix) => {
          logSpy.mockClear();
          warnSpy.mockClear();
          errorSpy.mockClear();
          const topic = `sig/${topicSuffix}`;
          const endpoint = `ep-${endpointSuffix}.invalid`;
          const clock = createFakeClock(Date.parse("2026-01-01T00:00:00.000Z"));
          const table = new MemoryTable();
          table.put({ ...incidentKey(id), status: "open", lightLevel: level, seqCounter: seq });
          const iot = createFakeIot({ clock });
          const reader = createFakeLightReader(table, { clock });

          await publishCurrentState(id, {
            env: { IOT_DATA_ENDPOINT: endpoint, SIGNAL_TOPIC: topic },
            reader,
            port: iot,
            now: () => clock.now(),
          });

          const lines = logSpy.mock.calls.map((call) => String(call[0]));
          const published = lines
            .map((line) => JSON.parse(line) as Record<string, unknown>)
            .filter((entry) => entry["msg"] === "light_published");

          // One line per publish.
          expect(iot.published.length).toBeGreaterThan(0);
          expect(published).toHaveLength(iot.published.length);
          for (const entry of published) {
            expect(entry).toEqual({ msg: "light_published", incidentId: id, lightLevel: level, seq });
          }

          // No payload, endpoint or topic in any log output.
          const everything = [
            ...lines,
            ...warnSpy.mock.calls.map((c) => String(c[0])),
            ...errorSpy.mock.calls.map((c) => String(c[0])),
          ];
          for (const line of everything) {
            expect(line).not.toContain(topic);
            expect(line).not.toContain(topicSuffix);
            expect(line).not.toContain(endpoint);
            expect(line).not.toContain(endpointSuffix);
            for (const record of iot.published) {
              expect(line).not.toContain(String(record.payload));
            }
            expect(line).not.toContain("schemaVersion");
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
