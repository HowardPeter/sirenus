// Feature: escalation-adapter, Property 20: Log lines are single-line JSON without secrets
// **Validates: Requirements 11.8, 20.1, 20.2, 20.7, 20.8**
// Importing ingest from an adapter test is allowed only in this file.
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import type { ErrorObject } from "ajv";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createIngestHandler } from "../../../ingest/handler";
import { validateIncidentEvent } from "../../../shared/validator";
import { captureConsole, type ConsoleCapture } from "../../support/console-capture";
import { anyStateAlarmEventArb, messyTextArb } from "../../support/generators";
import { createHandler } from "../../../cloudwatch-adapter/handler";
import { toIncidentEvent } from "../../../cloudwatch-adapter/mapper";
import { createSender, type FetchLike } from "../../../cloudwatch-adapter/sender";
import type { Signer } from "../../../cloudwatch-adapter/signer";

// Fake secrets. Built by concatenation so no real-looking literal sits in the file.
const FAKE_SECRET_KEY = "FAKE" + "SECRETKEY" + "Sentinel0123456789abcdef";
const FAKE_SESSION_TOKEN = "FAKE" + "SESSIONTOKEN" + "Sentinel9876543210fedcba";
const FAKE_AUTH_VALUE =
  "AWS4-HMAC-SHA256 Credential=FAKEKEYID/20261121/us-east-1/execute-api/aws4_request, Signature=" +
  FAKE_SECRET_KEY;

let capture: ConsoleCapture;
beforeEach(() => {
  capture = captureConsole();
});
afterEach(() => {
  capture.restore();
});

// Fixed seed: every run replays the same 200 cases, so the suite cannot flake.
const RUNS = { numRuns: 200, seed: 20261122 };

type Behavior =
  | "ok"
  | "reject_400"
  | "retry_500_then_ok"
  | "always_503"
  | "network_throw_secret"
  | "timeout"
  | "signer_throw_secret";

const behaviorArb: fc.Arbitrary<Behavior> = fc.constantFrom<Behavior>(
  "ok",
  "reject_400",
  "retry_500_then_ok",
  "always_503",
  "network_throw_secret",
  "timeout",
  "signer_throw_secret",
);

function makeSender(behavior: Behavior) {
  let calls = 0;
  const signer: Signer = async () => {
    if (behavior === "signer_throw_secret") {
      throw new Error(`cannot sign ${FAKE_SECRET_KEY} ${FAKE_SESSION_TOKEN}`);
    }
    return {
      authorization: FAKE_AUTH_VALUE,
      "x-amz-security-token": FAKE_SESSION_TOKEN,
      "x-amz-date": "20261122T000000Z",
    };
  };
  const fetchImpl: FetchLike = async () => {
    calls += 1;
    switch (behavior) {
      case "reject_400":
        return { status: 400, text: async () => '{"accepted":false}' };
      case "retry_500_then_ok":
        return { status: calls === 1 ? 500 : 202, text: async () => "" };
      case "always_503":
        return { status: 503, text: async () => "" };
      case "network_throw_secret":
        throw new Error(`connect failed ${FAKE_SECRET_KEY} ${FAKE_SESSION_TOKEN} ${FAKE_AUTH_VALUE}`);
      case "timeout": {
        const e = new Error(`timed out ${FAKE_SESSION_TOKEN}`);
        e.name = "TimeoutError";
        throw e;
      }
      default:
        return { status: 202, text: async () => "" };
    }
  };
  return createSender({
    url: "https://abc123.execute-api.us-east-1.amazonaws.com/events",
    signer,
    fetchImpl,
    delay: async () => {},
    retryDelayMs: 0,
  });
}

const failingValidate = () => ({
  ok: false as const,
  errors: [
    {
      instancePath: "/summary",
      keyword: "pattern",
      schemaPath: "#/x",
      message: "must match pattern",
      params: { pattern: "^x$", leaked: FAKE_SESSION_TOKEN, other: FAKE_SECRET_KEY },
    } as unknown as ErrorObject,
  ],
});

/** Every captured line must satisfy the log contract and keep secrets out. */
function assertSafe(lines: ReturnType<ConsoleCapture["lines"]>, forbidden: readonly string[]) {
  for (const line of lines) {
    expect(line.raw).not.toMatch(/[\r\n]/);
    expect(line.parsed, `not a JSON object: ${line.raw}`).toBeDefined();
    const parsed = line.parsed as Record<string, unknown>;
    const keys = Object.keys(parsed);
    expect(keys[0]).toBe("msg");
    const msg = parsed["msg"];
    expect(typeof msg).toBe("string");
    expect((msg as string).length).toBeGreaterThan(0);
    expect((msg as string).length).toBeLessThanOrEqual(500);
    expect(keys).not.toContain("severity");
    if (msg !== "incident_event_received") expect(keys).not.toContain("level");

    const lower = line.raw.toLowerCase();
    expect(lower).not.toContain("authorization");
    expect(lower).not.toContain("x-amz-security-token");
    expect(line.raw).not.toContain(FAKE_SECRET_KEY);
    expect(line.raw).not.toContain(FAKE_SESSION_TOKEN);
    for (const text of forbidden) {
      if (text.length >= 20) {
        expect(line.raw).not.toContain(text);
        expect(line.raw).not.toContain(JSON.stringify(text).slice(1, -1));
      }
    }
  }
}

const junkInputArb: fc.Arbitrary<unknown> = fc.oneof(
  anyStateAlarmEventArb,
  fc.anything(),
  anyStateAlarmEventArb.map((e) => ({ ...e, detail: "x" })),
);

describe("Feature: escalation-adapter, Property 20: Log lines are single-line JSON without secrets", () => {
  it("adapter runs: every line is single-line JSON, msg first, no severity key, no secrets", async () => {
    let lineCount = 0;
    await fc.assert(
      fc.asyncProperty(junkInputArb, behaviorArb, fc.boolean(), async (input, behavior, validateFails) => {
        capture.clear();
        const handler = createHandler({
          sender: makeSender(behavior),
          validate: validateFails ? failingValidate : validateIncidentEvent,
        });
        await handler(input).catch(() => {});

        const forbidden: string[] = [];
        try {
          forbidden.push(JSON.stringify(input) ?? "");
        } catch {
          // unserializable input: nothing to compare against
        }
        try {
          const mapped = toIncidentEvent(input);
          if (!("skip" in mapped)) forbidden.push(mapped.summary, JSON.stringify(mapped));
        } catch {
          // the handler logs this case; nothing extra to forbid
        }

        const lines = capture.lines();
        lineCount += lines.length;
        assertSafe(lines, forbidden);
      }),
      RUNS,
    );
    expect(lineCount).toBeGreaterThan(0);
  });

  it("ingest runs: every line is single-line JSON, msg first, no severity key, no secrets", async () => {
    const bodyArb: fc.Arbitrary<{ body: string; b64: boolean; acceptFails: boolean }> = fc
      .tuple(
        anyStateAlarmEventArb,
        messyTextArb,
        fc.constantFrom("valid", "broken_json", "bad_schema", "garbage"),
        fc.boolean(),
        fc.boolean(),
      )
      .map(([cw, noise, shape, b64, acceptFails]) => {
        const mapped = toIncidentEvent(cw);
        let body: string;
        if (shape === "valid" && !("skip" in mapped)) body = JSON.stringify(mapped);
        else if (shape === "bad_schema") body = JSON.stringify({ ...cw, summary: noise, secret: FAKE_SECRET_KEY });
        else if (shape === "broken_json") body = `{"summary": "${noise}${FAKE_SESSION_TOKEN}`;
        else body = noise + FAKE_SECRET_KEY;
        return { body, b64: shape === "garbage" ? false : b64, acceptFails };
      });

    let lineCount = 0;
    await fc.assert(
      fc.asyncProperty(bodyArb, async ({ body, b64, acceptFails }) => {
        capture.clear();
        const ingest = createIngestHandler({
          accept: async () => {
            if (acceptFails) throw new Error(`store down ${FAKE_SECRET_KEY} ${FAKE_SESSION_TOKEN}`);
          },
        });
        const sent = b64 ? Buffer.from(body, "utf8").toString("base64") : body;
        await ingest({ body: sent, isBase64Encoded: b64 } as unknown as APIGatewayProxyEventV2);

        const forbidden = [body, sent];
        try {
          const parsed = JSON.parse(body) as { summary?: unknown };
          if (typeof parsed.summary === "string") forbidden.push(parsed.summary);
        } catch {
          // not JSON
        }

        const lines = capture.lines();
        lineCount += lines.length;
        expect(lines.length).toBeGreaterThan(0);
        assertSafe(lines, forbidden);
      }),
      RUNS,
    );
    expect(lineCount).toBeGreaterThan(0);
  });
});
