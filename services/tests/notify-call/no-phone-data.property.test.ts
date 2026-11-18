import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { incidentKey, rosterEntryKey } from "../../engine/table";
import {
  FLOW_ID_SUFFIX,
  INSTANCE_ID_SUFFIX,
  SOURCE_NUMBER_SUFFIX,
  VOICE_SUFFIX,
} from "../../notify-call/config";
import { notifyCall, type NotifyCallDeps } from "../../notify-call/handler";
import type { ConnectStarter } from "../../notify-call/real-call";
import { asyncStore } from "../support/async-memory-store";
import { captureConsole, type ConsoleCapture } from "../support/console-capture";
import { createFakeClock } from "../support/fake-clock";
import { connectFault, createFakeConnect } from "../support/fake-connect";
import { createFakeSsm, namedError } from "../support/fake-ssm";
import { MemoryTable } from "../support/memory-table";

// Feature: voice-operator, Property 4: No phone or source number in any item, event, log, input, attribute or response
// Validates: Requirements 2.8, 3.7, 7.3

const NUM_RUNS = 100;
const ID = "inc-1";
const PREFIX = "/sirenus/dev";
const TOKEN = "TOKEN-abc123";

type Tier = 1 | 2;
type Mode = "ok" | "ssm-error" | "connect-error" | "lost-answer" | "invalid-name";

const numberArb = fc.stringMatching(/^[0-9]{11}$/).map((d) => `+9${d}`);
const lettersArb = fc.stringMatching(/^[A-Za-z][A-Za-z ]{2,30}$/);

const scenarioArb = fc.record({
  tier: fc.constantFrom<Tier>(1, 2),
  mode: fc.constantFrom<Mode>("ok", "ssm-error", "connect-error", "lost-answer", "invalid-name"),
  dest: numberArb,
  source: numberArb,
  summary: lettersArb,
  name: lettersArb,
  level: fc.constantFrom(1, 2, 3),
});

const starter = (c: ReturnType<typeof createFakeConnect>): ConnectStarter => ({
  startOutboundVoiceContact: (input) => c.startOutboundVoiceContact({ ...input }),
});

let logs: ConsoleCapture;
beforeEach(() => {
  logs = captureConsole();
});
afterEach(() => logs.restore());

describe("Property 4: no phone data", () => {
  it("no number appears in any item, event, log, task input, response or call attribute", async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, async (s) => {
        logs.clear();
        // The message of every injected error echoes both numbers, so a leak through it would show.
        const leak = `raw ${s.dest} ${s.source}`;
        const phoneName = `${PREFIX}/oncall/tier${s.tier}`;
        const table = new MemoryTable();
        table.put({
          ...incidentKey(ID),
          status: "open",
          seqCounter: 1,
          level: s.level,
          tierStage: `tier${s.tier}`,
          started: true,
          summary: s.summary,
          occurredAt: "2026-01-01T00:00:00Z",
        });
        table.put({
          ...rosterEntryKey(s.tier),
          name: s.name,
          role: s.tier === 1 ? "primary" : "secondary",
          tier: s.tier,
          phoneParameterName: phoneName,
        });

        const ssm = createFakeSsm({
          values: {
            [phoneName]: s.dest,
            [`${PREFIX}${INSTANCE_ID_SUFFIX}`]: "instance-x",
            [`${PREFIX}${FLOW_ID_SUFFIX}`]: "flow-x",
            [`${PREFIX}${SOURCE_NUMBER_SUFFIX}`]: s.source,
            [`${PREFIX}${VOICE_SUFFIX}`]: JSON.stringify({ voiceId: "Matthew", engine: "generative" }),
          },
          invalidNames: s.mode === "invalid-name" ? [phoneName] : [],
        });
        const connect = createFakeConnect();
        if (s.mode === "ssm-error") {
          ssm.failNext(namedError("AccessDeniedException", leak));
        }
        if (s.mode === "connect-error") {
          connect.failNext(connectFault.reject(namedError("InvalidParameterException", leak)));
        }
        if (s.mode === "lost-answer") {
          connect.failNext(connectFault.loseAnswer(namedError("ThrottlingException", leak)));
        }

        const signals: unknown[] = [];
        const clock = createFakeClock();
        const deps: NotifyCallDeps = {
          store: asyncStore(table),
          failures: {
            async sendTaskFailure(token, error, cause) {
              signals.push({ token, error, cause });
            },
          },
          timeline: { sleep: async () => {}, now: () => new Date("2026-01-01T00:01:00Z") },
          env: { CALL_MODE: "real", SSM_PREFIX: PREFIX },
          real: { ssm, connect: starter(connect) },
          clock,
        };
        const taskInput = { incidentId: ID, tier: s.tier, taskToken: TOKEN };
        const settled = await clock.settle(notifyCall(deps, taskInput));
        if (!settled.ok) throw settled.error;

        // Everything except the Connect request itself, which legitimately carries both numbers.
        const surfaces = JSON.stringify({
          items: table.scan(),
          input: taskInput,
          response: settled.value,
          signals,
          logs: logs.lines().map((l) => l.raw),
        });
        expect(surfaces).not.toContain(s.dest);
        expect(surfaces).not.toContain(s.source);

        // The numbers are only the destination and source; the attributes (with the Script) hold none.
        for (const request of connect.requests) {
          const attributes = JSON.stringify(request.Attributes ?? {});
          expect(attributes).not.toContain(s.dest);
          expect(attributes).not.toContain(s.source);
          expect(request.DestinationPhoneNumber).toBe(s.dest);
          expect(request.SourcePhoneNumber).toBe(s.source);
        }
        if (s.mode === "ok") {
          expect(connect.requests).toHaveLength(1);
          expect(connect.requests[0]?.Attributes?.["script"]).toBeTypeOf("string");
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
