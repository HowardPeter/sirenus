// Feature: beacon-firmware, Property 4: at most 3 publishes per call, each QoS 1, retained and schema-valid
// **Validates: Requirements 1.4, 1.5, 1.8**
import Ajv2020Module from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import schema from "../../../contracts/device-signal/v0/schema.json";
import { createIotPort } from "../../engine/iot-port";
import { MAX_PUBLISHES, publishCurrentState } from "../../engine/light-publish";
import { incidentKey } from "../../engine/table";
import { createFakeClock } from "../support/fake-clock";
import { createFakeLightReader } from "../support/fake-iot";
import { MemoryTable } from "../support/memory-table";

const TOPIC = "test/beacon/signal";
const ENV = { IOT_DATA_ENDPOINT: "iot.test.invalid", SIGNAL_TOPIC: TOPIC };

const Ajv2020 = (Ajv2020Module as any).default ?? Ajv2020Module;
const addFormats = (addFormatsModule as any).default ?? addFormatsModule;
const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats(ajv);
const validateSignal = ajv.compile(schema);

type Level = 0 | 1 | 2 | 3;
type Op = { kind: "light_set"; level: Level } | { kind: "ack" } | { kind: "close" };

const levelArb = fc.constantFrom<Level>(0, 1, 2, 3);
const opArb: fc.Arbitrary<Op> = fc.oneof(
  levelArb.map((level): Op => ({ kind: "light_set", level })),
  fc.constant<Op>({ kind: "ack" }),
  fc.constant<Op>({ kind: "close" }),
);

/** A batch of competing writes committed at one hook point of the call. */
const slotArb = fc.record({
  hook: fc.constantFrom("publish", "read"),
  nth: fc.integer({ min: 1, max: 4 }),
  ops: fc.array(opArb, { minLength: 1, maxLength: 3 }),
});

function apply(table: MemoryTable, id: string, ops: readonly Op[]): void {
  for (const op of ops) {
    const key = incidentKey(id);
    if (op.kind === "light_set") table.update({ key, set: { lightLevel: op.level }, add: { seqCounter: 1 } });
    else if (op.kind === "ack") table.update({ key, add: { seqCounter: 1 } });
    else table.update({ key, set: { status: "closed" }, add: { seqCounter: 1 } });
  }
}

interface SentInput {
  topic?: string;
  payload?: Uint8Array;
  qos?: number;
  retain?: boolean;
}

describe("Feature: beacon-firmware, Property 4: bounded valid publishes", () => {
  it("sends at most 3 publishes per call, each QoS 1, retained and valid against the device-signal schema", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.stringMatching(/^[a-z0-9-]{4,20}$/),
        levelArb,
        fc.array(slotArb, { maxLength: 6 }),
        // Which of the first sends fail (the publisher retries a failed publish once, within the bound).
        fc.array(fc.boolean(), { maxLength: 4 }),
        async (id, initialLevel, slots, failures) => {
          const clock = createFakeClock(1_700_000_000_000);
          const table = new MemoryTable();
          table.put({ ...incidentKey(id), status: "open", lightLevel: initialLevel, seqCounter: 1 });
          const reader = createFakeLightReader(table, { clock });

          const batches = new Map<string, readonly Op[]>();
          for (const s of slots) {
            const key = `${s.hook}:${s.nth}`;
            if (!batches.has(key)) batches.set(key, s.ops);
          }
          const sent: SentInput[] = [];
          const client = {
            send: async (command: { input: SentInput }): Promise<unknown> => {
              sent.push(command.input);
              const ops = batches.get(`publish:${sent.length}`);
              if (ops !== undefined) apply(table, id, ops);
              if (failures[sent.length - 1] === true) throw new Error("publish failed");
              return {};
            },
          };
          reader.setBeforeReadHook((index) => {
            const ops = batches.get(`read:${index}`);
            if (ops !== undefined) apply(table, id, ops);
          });
          const port = createIotPort({ endpoint: ENV.IOT_DATA_ENDPOINT, client: client as never });

          await publishCurrentState(id, { env: ENV, reader, port, now: clock.now });

          expect(sent.length).toBeLessThanOrEqual(MAX_PUBLISHES);
          for (const input of sent) {
            expect(input.topic).toBe(TOPIC);
            expect(input.qos).toBe(1);
            expect(input.retain).toBe(true);
            const body: unknown = JSON.parse(Buffer.from(input.payload ?? new Uint8Array()).toString("utf8"));
            expect(validateSignal(body), JSON.stringify(validateSignal.errors)).toBe(true);
            expect((body as { incidentId: string }).incidentId).toBe(id);
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});
