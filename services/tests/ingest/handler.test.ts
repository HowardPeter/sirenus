import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IncidentEventV0 } from "../../../contracts/incident-event/v0/types";
import { captureConsole, type ConsoleCapture } from "../support/console-capture";
import { readInvalidExamples, readValidExamples } from "../support/contract-examples";
import { MAX_BODY_BYTES } from "../../ingest/body";
import { createIngestHandler } from "../../ingest/handler";

const ev = (body: string | undefined, isBase64Encoded = false): APIGatewayProxyEventV2 =>
  ({ body, isBase64Encoded }) as unknown as APIGatewayProxyEventV2;

let capture: ConsoleCapture;
beforeEach(() => {
  capture = captureConsole();
});
afterEach(() => {
  capture.restore();
});

function setup(accept: (e: IncidentEventV0) => Promise<void> = async () => {}) {
  const acceptFn = vi.fn(accept);
  return { acceptFn, handler: createIngestHandler({ accept: acceptFn }) };
}

describe("ingest handler: contract examples", () => {
  it("finds examples to test", () => {
    expect(readValidExamples().length).toBeGreaterThan(0);
    expect(readInvalidExamples().length).toBeGreaterThan(0);
  });

  it.each(readValidExamples().map((e) => [e.name, e] as const))(
    "valid %s gives 202 and one received line",
    async (_name, example) => {
      const { handler, acceptFn } = setup();
      const res = await handler(ev(example.text));
      const eventId = (example.value as { eventId: string }).eventId;
      expect(res).toMatchObject({ statusCode: 202 });
      expect(res.headers).toMatchObject({ "content-type": "application/json" });
      expect(JSON.parse(res.body as string)).toEqual({ accepted: true, eventId });
      expect(acceptFn).toHaveBeenCalledTimes(1);
      const lines = capture.byMsg("incident_event_received");
      expect(lines).toHaveLength(1);
      expect(lines[0]?.parsed?.["eventId"]).toBe(eventId);
    },
  );

  it.each(readInvalidExamples().map((e) => [e.name, e] as const))(
    "invalid %s gives 400 with errors and no received line",
    async (_name, example) => {
      const { handler, acceptFn } = setup();
      const res = await handler(ev(example.text));
      expect(res.statusCode).toBe(400);
      const body = JSON.parse(res.body as string) as { accepted: boolean; errors: unknown[] };
      expect(body.accepted).toBe(false);
      expect(body.errors.length).toBeGreaterThan(0);
      expect(acceptFn).not.toHaveBeenCalled();
      expect(capture.byMsg("incident_event_received")).toHaveLength(0);
    },
  );
});

describe("ingest handler: body problems", () => {
  const cases: Array<[string, APIGatewayProxyEventV2]> = [
    ["missing body", ev(undefined)],
    ["non-JSON body", ev("not json")],
    ["invalid base64", ev("***not-base64***", true)],
    ["body over 256 KB", ev(JSON.stringify({ pad: "x".repeat(MAX_BODY_BYTES) }))],
  ];

  it.each(cases)("%s gives 400", async (_name, event) => {
    const { handler, acceptFn } = setup();
    const res = await handler(event);
    expect(res.statusCode).toBe(400);
    const body = JSON.parse(res.body as string) as { accepted: boolean; errors: unknown[] };
    expect(body.accepted).toBe(false);
    expect(body.errors.length).toBeGreaterThan(0);
    expect(acceptFn).not.toHaveBeenCalled();
    expect(capture.byMsg("incident_event_received")).toHaveLength(0);
    expect(capture.byMsg("incident_event_invalid")).toHaveLength(1);
  });

  it("accepts a valid base64 body", async () => {
    const example = readValidExamples()[0]!;
    const { handler } = setup();
    const res = await handler(ev(Buffer.from(example.text).toString("base64"), true));
    expect(res.statusCode).toBe(202);
  });
});

describe("ingest handler: accept and logging", () => {
  it("returns 500 and no received line when accept fails", async () => {
    const example = readValidExamples()[0]!;
    const { handler } = setup(async () => {
      throw new Error("boom secret");
    });
    const res = await handler(ev(example.text));
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain("boom");
    expect(capture.byMsg("incident_event_received")).toHaveLength(0);
    expect(capture.byMsg("incident_event_accept_failed")).toHaveLength(1);
  });

  it("writes the received line only after accept resolves", async () => {
    const example = readValidExamples()[0]!;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { handler } = setup(() => gate);
    const pending = handler(ev(example.text));
    await new Promise((r) => setTimeout(r, 5));
    expect(capture.byMsg("incident_event_received")).toHaveLength(0);
    release();
    const res = await pending;
    expect(res.statusCode).toBe(202);
    expect(capture.byMsg("incident_event_received")).toHaveLength(1);
  });

  it("logs exact keys for an open event", async () => {
    const example = readValidExamples().find((e) => (e.value as { action: string }).action === "open")!;
    const { handler } = setup();
    await handler(ev(example.text));
    const parsed = capture.byMsg("incident_event_received")[0]!.parsed!;
    expect(Object.keys(parsed)).toEqual(["msg", "eventId", "action", "dedupKey", "level"]);
  });

  it("logs exact keys for a resolve event, without level", async () => {
    const example = readValidExamples().find((e) => (e.value as { action: string }).action === "resolve")!;
    const { handler } = setup();
    await handler(ev(example.text));
    const parsed = capture.byMsg("incident_event_received")[0]!.parsed!;
    expect(Object.keys(parsed)).toEqual(["msg", "eventId", "action", "dedupKey"]);
  });
});
