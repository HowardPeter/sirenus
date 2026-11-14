import { readFileSync } from "node:fs";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createIngestHandler } from "../../ingest/handler";
import { validateIncidentEvent } from "../../shared/validator";
import { captureConsole, type ConsoleCapture } from "../support/console-capture";
import { containsContactData } from "../support/contact-data";
import { createHandler } from "../../cloudwatch-adapter/handler";
import { createSender, type FetchLike } from "../../cloudwatch-adapter/sender";

type AlarmType = "metric" | "composite";
type Transition =
  | "OK -> ALARM"
  | "ALARM -> OK"
  | "ALARM -> INSUFFICIENT_DATA"
  | "INSUFFICIENT_DATA -> OK"
  | "INSUFFICIENT_DATA -> ALARM";

interface Expected {
  readonly fixture: string;
  readonly alarmType: AlarmType;
  readonly transition: Transition;
  /** Absent means the transition yields no event. */
  readonly outcome?: { action: "open" | "resolve"; level?: 2 };
  readonly eventId: string;
  readonly occurredAt: string;
}

const ACCOUNT = "arn:aws:cloudwatch:us-east-1:111122223333:alarm:";
const ARN: Record<AlarmType, string> = {
  metric: `${ACCOUNT}example-service-errors`,
  composite: `${ACCOUNT}example-service-page`,
};

const OPEN = { action: "open", level: 2 } as const;
const RESOLVE = { action: "resolve" } as const;

const TRANSITIONS: readonly {
  slug: string;
  transition: Transition;
  outcome?: Expected["outcome"];
  occurredAt: string;
}[] = [
  { slug: "ok-to-alarm", transition: "OK -> ALARM", outcome: OPEN, occurredAt: "2026-11-03T08:10:30.123Z" },
  { slug: "alarm-to-ok", transition: "ALARM -> OK", outcome: RESOLVE, occurredAt: "2026-11-03T08:11:30.123Z" },
  { slug: "alarm-to-insufficient-data", transition: "ALARM -> INSUFFICIENT_DATA", occurredAt: "" },
  { slug: "insufficient-data-to-ok", transition: "INSUFFICIENT_DATA -> OK", outcome: RESOLVE, occurredAt: "2026-11-03T08:13:30.123Z" },
  { slug: "insufficient-data-to-alarm", transition: "INSUFFICIENT_DATA -> ALARM", outcome: OPEN, occurredAt: "2026-11-03T08:14:30.123Z" },
];

/** Fixture event ids are 000...001 to 010: metric 1 to 5, composite 6 to 10, in TRANSITIONS order. */
const TABLE: readonly Expected[] = (["metric", "composite"] as const).flatMap((alarmType, t) =>
  TRANSITIONS.map((tr, i): Expected => {
    const n = t * 5 + i + 1;
    return {
      fixture: `${alarmType}-${tr.slug}.json`,
      alarmType,
      transition: tr.transition,
      ...(tr.outcome ? { outcome: tr.outcome } : {}),
      eventId: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
      occurredAt: tr.occurredAt,
    };
  }),
);

const FIXTURE_URL = (name: string): URL => new URL(`./fixtures/${name}`, import.meta.url);
const title = (c: Expected): string => `${c.fixture} (${c.alarmType} alarm, ${c.transition})`;

let capture: ConsoleCapture;
beforeEach(() => {
  capture = captureConsole();
});
afterEach(() => {
  capture.restore();
});

/** Real sender and validator; fake signer and fetch that record every call. */
function rig() {
  const bodies: string[] = [];
  const fetchImpl: FetchLike = async (_url, init) => {
    bodies.push(init.body);
    return { status: 202, text: async () => "" };
  };
  const sender = createSender({
    url: "https://abc123.execute-api.us-east-1.amazonaws.com/ingest",
    signer: async () => ({ authorization: "test-signature" }),
    fetchImpl,
    delay: async () => {},
  });
  const handler = createHandler({ sender, validate: validateIncidentEvent });
  return { bodies, handler };
}

describe("contract: real-shaped CloudWatch events", () => {
  it("covers 5 transitions for both alarm types", () => {
    expect(TABLE).toHaveLength(10);
  });

  it.each(TABLE.map((c) => [title(c), c] as const))("%s", async (_title, c) => {
    const input: unknown = JSON.parse(readFileSync(FIXTURE_URL(c.fixture), "utf8"));
    const { bodies, handler } = rig();

    await handler(input);

    if (c.outcome === undefined) {
      expect(bodies, `${title(c)}: fetch calls`).toHaveLength(0);
      const lines = capture.byMsg("alarm_state_ignored");
      expect(lines, `${title(c)}: alarm_state_ignored lines`).toHaveLength(1);
      expect(lines[0]?.parsed).toMatchObject({ eventId: c.eventId });
      return;
    }

    expect(bodies, `${title(c)}: fetch calls`).toHaveLength(1);
    const body = bodies[0] as string;
    const sent: unknown = JSON.parse(body);

    const validation = validateIncidentEvent(sent);
    expect(validation.ok, `${title(c)}: schema validation`).toBe(true);

    const event = sent as Record<string, unknown> & {
      summary: string;
      details?: Record<string, unknown>;
    };
    expect(event["action"], `${title(c)}: action`).toBe(c.outcome.action);
    if (c.outcome.level === undefined) {
      expect(event, `${title(c)}: level`).not.toHaveProperty("level");
    } else {
      expect(event["level"], `${title(c)}: level`).toBe(c.outcome.level);
    }
    expect(event["eventId"], `${title(c)}: eventId`).toBe(c.eventId);
    expect(event["dedupKey"], `${title(c)}: dedupKey`).toBe(ARN[c.alarmType]);
    expect(event["source"], `${title(c)}: source`).toEqual({
      kind: "cloudwatch-alarm",
      ref: ARN[c.alarmType],
    });
    expect(event["occurredAt"], `${title(c)}: occurredAt`).toBe(c.occurredAt);

    // No phone number or email in summary or any details value.
    const texts = [event.summary, ...Object.values(event.details ?? {}).map(String)];
    for (const text of texts) {
      expect(containsContactData(text), `${title(c)}: contact data in "${text}"`).toBe(false);
    }

    // Adapter-to-stub round trip on the serialized output.
    const ingest = createIngestHandler({ accept: async () => {} });
    const res = await ingest({ body, isBase64Encoded: false } as unknown as APIGatewayProxyEventV2);
    expect(res, `${title(c)}: ingest response`).toMatchObject({ statusCode: 202 });
    expect(JSON.parse((res as { body: string }).body)).toEqual({
      accepted: true,
      eventId: c.eventId,
    });
  });
});
