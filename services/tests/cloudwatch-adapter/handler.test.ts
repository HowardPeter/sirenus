import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { validateIncidentEvent, type ValidationResult } from "../../shared/validator";
import { captureConsole, type ConsoleCapture } from "../support/console-capture";
import { createHandler } from "../../cloudwatch-adapter/handler";
import type { SendOutcome, Sender } from "../../cloudwatch-adapter/sender";

const ARN = "arn:aws:cloudwatch:us-east-1:123456789012:alarm:checkout-burn-rate";

function cwEvent(overrides: Record<string, unknown> = {}, detail: Record<string, unknown> = {}) {
  return {
    version: "0",
    id: "evt-1",
    "detail-type": "CloudWatch Alarm State Change",
    source: "aws.cloudwatch",
    time: "2026-11-08T10:00:05Z",
    region: "us-east-1",
    resources: [ARN],
    detail: {
      alarmName: "checkout-burn-rate",
      state: {
        value: "ALARM",
        reason: "Threshold crossed",
        timestamp: "2026-11-08T10:00:00.000+0000",
      },
      previousState: { value: "OK" },
      configuration: { description: "Burn rate is high" },
      ...detail,
    },
    ...overrides,
  };
}

function setup(outcome: SendOutcome = { kind: "sent", status: 202, attempts: 1 }) {
  const send = vi.fn<Sender["send"]>().mockResolvedValue(outcome);
  const handler = createHandler({ sender: { send }, validate: validateIncidentEvent });
  return { send, handler };
}

function keys(line: { parsed: Record<string, unknown> | undefined } | undefined): string[] {
  return Object.keys(line?.parsed ?? {});
}

describe("cloudwatch-adapter handler", () => {
  let cap: ConsoleCapture;
  beforeEach(() => {
    cap = captureConsole();
  });
  afterEach(() => {
    cap.restore();
  });

  describe("ignored states", () => {
    it("logs alarm_state_ignored with exact keys and does not send", async () => {
      const { send, handler } = setup();
      await handler(cwEvent({}, { state: { value: "INSUFFICIENT_DATA" } }));
      expect(send).not.toHaveBeenCalled();
      const lines = cap.byMsg("alarm_state_ignored");
      expect(lines).toHaveLength(1);
      expect(lines[0]?.method).toBe("log");
      expect(keys(lines[0])).toEqual([
        "msg",
        "eventId",
        "alarmName",
        "state",
        "previousState",
      ]);
      expect(lines[0]?.parsed).toMatchObject({
        eventId: "evt-1",
        alarmName: "checkout-burn-rate",
        state: "INSUFFICIENT_DATA",
        previousState: "OK",
      });
    });

    it("logs null markers when state and previous state are absent", async () => {
      const { send, handler } = setup();
      await handler(cwEvent({}, { state: undefined, previousState: undefined, alarmName: undefined }));
      expect(send).not.toHaveBeenCalled();
      expect(cap.byMsg("alarm_state_ignored")[0]?.parsed).toMatchObject({
        state: null,
        previousState: null,
        alarmName: null,
      });
    });
  });

  describe("malformed input", () => {
    const cases: Array<[string, unknown, string, string | null]> = [
      ["wrong_source", cwEvent({ source: "aws.ec2" }), "wrong_source", "evt-1"],
      ["wrong_detail_type", cwEvent({ "detail-type": "Other" }), "wrong_detail_type", "evt-1"],
      ["missing_event_id", cwEvent({ id: undefined }), "missing_event_id", null],
      ["missing_alarm_arn", cwEvent({ resources: [] }), "missing_alarm_arn", "evt-1"],
      ["missing_detail", cwEvent({ detail: "x" }), "missing_detail", "evt-1"],
      ["non-object input", null, "wrong_source", null],
    ];
    it.each(cases)("%s logs incident_event_malformed and does not send", async (_n, input, reason, id) => {
      const { send, handler } = setup();
      await expect(handler(input)).resolves.toBeUndefined();
      expect(send).not.toHaveBeenCalled();
      const lines = cap.byMsg("incident_event_malformed");
      expect(lines).toHaveLength(1);
      expect(lines[0]?.method).toBe("error");
      expect(keys(lines[0])).toEqual(["msg", "eventId", "reason"]);
      expect(lines[0]?.parsed).toMatchObject({ eventId: id, reason });
    });
  });

  describe("timestamps", () => {
    it("logs timestamp_unparseable when neither timestamp parses", async () => {
      const { send, handler } = setup();
      await handler(
        cwEvent(
          { time: "garbage" },
          { state: { value: "ALARM", timestamp: "also garbage" } },
        ),
      );
      expect(send).not.toHaveBeenCalled();
      const lines = cap.byMsg("incident_event_timestamp_unparseable");
      expect(lines).toHaveLength(1);
      expect(lines[0]?.method).toBe("error");
      expect(keys(lines[0])).toEqual(["msg", "eventId"]);
    });

    it("warns and still sends when occurredAt falls back to time", async () => {
      const { send, handler } = setup();
      await handler(cwEvent({}, { state: { value: "ALARM", timestamp: "nope" } }));
      const warns = cap.byMsg("incident_event_timestamp_fallback");
      expect(warns).toHaveLength(1);
      expect(warns[0]?.method).toBe("warn");
      expect(keys(warns[0])).toEqual(["msg", "eventId"]);
      expect(send).toHaveBeenCalledTimes(1);
      expect(send.mock.calls[0]?.[0].occurredAt).toBe("2026-11-08T10:00:05.000Z");
    });

    it("does not warn when the state timestamp is used", async () => {
      const { handler } = setup();
      await handler(cwEvent());
      expect(cap.byMsg("incident_event_timestamp_fallback")).toHaveLength(0);
    });
  });

  it("logs summary_empty when description and alarm name are empty", async () => {
    const { send, handler } = setup();
    await handler(cwEvent({}, { alarmName: "", configuration: { description: "" } }));
    expect(send).not.toHaveBeenCalled();
    const lines = cap.byMsg("incident_event_summary_empty");
    expect(lines).toHaveLength(1);
    expect(lines[0]?.method).toBe("error");
    expect(keys(lines[0])).toEqual(["msg", "eventId"]);
  });

  describe("schema validation", () => {
    it("logs schema_invalid with at most 10 safe errors and does not send", async () => {
      const errors = Array.from({ length: 15 }, (_, i) => ({
        instancePath: `/f${i}`,
        schemaPath: "#/x",
        keyword: "type",
        params: { type: "string", secret: "do-not-log" },
        message: "must be string",
      }));
      const validate = vi.fn<(v: unknown) => ValidationResult>().mockReturnValue({ ok: false, errors });
      const send = vi.fn<Sender["send"]>();
      const handler = createHandler({ sender: { send }, validate });
      await expect(handler(cwEvent())).resolves.toBeUndefined();
      expect(send).not.toHaveBeenCalled();
      const lines = cap.byMsg("incident_event_schema_invalid");
      expect(lines).toHaveLength(1);
      expect(lines[0]?.method).toBe("error");
      expect(keys(lines[0])).toEqual(["msg", "eventId", "errors"]);
      expect(lines[0]?.parsed?.["errors"]).toHaveLength(10);
      expect(lines[0]?.raw).not.toContain("do-not-log");
    });

    it("logs the fallback warning before schema_invalid", async () => {
      const validate = (): ValidationResult => ({ ok: false, errors: [] });
      const handler = createHandler({ sender: { send: vi.fn() }, validate });
      await handler(cwEvent({}, { state: { value: "ALARM", timestamp: "nope" } }));
      expect(cap.byMsg("incident_event_timestamp_fallback")).toHaveLength(1);
      expect(cap.byMsg("incident_event_schema_invalid")).toHaveLength(1);
    });
  });

  describe("delivery outcomes", () => {
    it("logs sent with exact keys", async () => {
      const { send, handler } = setup({ kind: "sent", status: 202, attempts: 2 });
      await expect(handler(cwEvent())).resolves.toBeUndefined();
      expect(send).toHaveBeenCalledTimes(1);
      const lines = cap.byMsg("incident_event_sent");
      expect(lines).toHaveLength(1);
      expect(lines[0]?.method).toBe("log");
      expect(keys(lines[0])).toEqual(["msg", "eventId", "action", "dedupKey", "status"]);
      expect(lines[0]?.parsed).toMatchObject({
        eventId: "evt-1",
        action: "open",
        dedupKey: ARN,
        status: 202,
      });
    });

    it("sends a resolve event for OK", async () => {
      const { send, handler } = setup();
      await handler(cwEvent({}, { state: { value: "OK", timestamp: "2026-11-08T10:05:00.000+0000" } }));
      expect(send.mock.calls[0]?.[0].action).toBe("resolve");
      expect(cap.byMsg("incident_event_sent")[0]?.parsed).toMatchObject({ action: "resolve" });
    });

    it("logs rejected with a body cut to 500 characters and does not throw", async () => {
      const { handler } = setup({ kind: "rejected", status: 400, body: "x".repeat(900), attempts: 1 });
      await expect(handler(cwEvent())).resolves.toBeUndefined();
      const lines = cap.byMsg("incident_event_rejected");
      expect(lines).toHaveLength(1);
      expect(lines[0]?.method).toBe("error");
      expect(keys(lines[0])).toEqual(["msg", "eventId", "status", "body"]);
      expect(lines[0]?.parsed?.["status"]).toBe(400);
      expect((lines[0]?.parsed?.["body"] as string).length).toBe(500);
    });

    it("logs failed and throws a constant-message error", async () => {
      const { handler } = setup({ kind: "failed", reason: "http_503", attempts: 2 });
      const err = await handler(cwEvent()).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toBe("incident_event_delivery_failed");
      const lines = cap.byMsg("incident_event_failed");
      expect(lines).toHaveLength(1);
      expect(lines[0]?.method).toBe("error");
      expect(keys(lines[0])).toEqual(["msg", "eventId", "attempt", "reason"]);
      expect(lines[0]?.parsed).toMatchObject({ attempt: 2, reason: "http_503" });
    });

    it("keeps the error message constant across reasons and events", async () => {
      const messages = new Set<string>();
      for (const [reason, id] of [
        ["timeout", "evt-a"],
        ["network_error", "evt-b"],
        ["signing_error", "evt-c"],
      ] as const) {
        const { handler } = setup({ kind: "failed", reason, attempts: 1 });
        await handler(cwEvent({ id })).catch((e: Error) => messages.add(e.message));
      }
      expect([...messages]).toEqual(["incident_event_delivery_failed"]);
    });
  });

  describe("mapper failure", () => {
    it("logs incident_event_unhandled and does not throw or send", async () => {
      const { send, handler } = setup();
      const evil = new Proxy(
        {},
        {
          get() {
            throw new Error("boom");
          },
        },
      );
      await expect(handler(evil)).resolves.toBeUndefined();
      expect(send).not.toHaveBeenCalled();
      const lines = cap.byMsg("incident_event_unhandled");
      expect(lines).toHaveLength(1);
      expect(keys(lines[0])).toEqual(["msg", "step", "eventId"]);
      expect(lines[0]?.parsed).toMatchObject({ step: "map", eventId: null });
    });
  });
});
