import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { validateIncidentEvent } from "../../shared/validator.js";
import { occurredAtSource, toIncidentEvent } from "../../cloudwatch-adapter/mapper.js";
import type { SkipReason } from "../../cloudwatch-adapter/mapper.js";

const ARN = "arn:aws:cloudwatch:us-east-1:111122223333:alarm:example-alarm";

type Json = Record<string, any>;

function readJson(url: URL): Json {
  return JSON.parse(readFileSync(url, "utf8")) as Json;
}

/** Builds an EventBridge alarm event; `over` is merged shallowly at the top, `detail` overrides at detail level. */
function alarmEvent(
  state: unknown,
  previous: unknown,
  over: Json = {},
  detailOver: Json = {},
): Json {
  const detail: Json = {
    alarmName: "example-alarm",
    state: { value: state, reason: "Threshold crossed", timestamp: "2026-11-03T08:15:30.123+0000" },
    configuration: { description: "Example alarm description" },
    ...detailOver,
  };
  if (previous !== undefined) detail["previousState"] = { value: previous };
  return {
    version: "0",
    id: "evt-1",
    "detail-type": "CloudWatch Alarm State Change",
    source: "aws.cloudwatch",
    account: "111122223333",
    time: "2026-11-03T08:15:31Z",
    region: "us-east-1",
    resources: [ARN],
    detail,
    ...over,
  };
}

function expectEvent(result: unknown): Json {
  expect(result).not.toHaveProperty("skip");
  const v = validateIncidentEvent(result);
  expect(v.ok).toBe(true);
  return result as Json;
}

function expectSkip(result: unknown): SkipReason {
  expect(result).toHaveProperty("skip");
  return result as SkipReason;
}

describe("state rows (Requirements 1 to 4)", () => {
  it.each([["OK"], ["INSUFFICIENT_DATA"], ["ALARM"], [undefined]])(
    "ALARM from %s opens at level 2",
    (prev) => {
      const e = expectEvent(toIncidentEvent(alarmEvent("ALARM", prev)));
      expect(e["action"]).toBe("open");
      expect(e["level"]).toBe(2);
    },
  );

  it.each([["ALARM"], ["INSUFFICIENT_DATA"], [undefined]])(
    "OK from %s resolves without level",
    (prev) => {
      const e = expectEvent(toIncidentEvent(alarmEvent("OK", prev)));
      expect(e["action"]).toBe("resolve");
      expect(e).not.toHaveProperty("level");
    },
  );

  it("open and resolve share dedupKey", () => {
    const o = expectEvent(toIncidentEvent(alarmEvent("ALARM", "OK")));
    const r = expectEvent(toIncidentEvent(alarmEvent("OK", "ALARM", { id: "evt-2" })));
    expect(o["dedupKey"]).toBe(r["dedupKey"]);
  });

  it.each([["OK"], ["ALARM"]])("INSUFFICIENT_DATA from %s is skipped", (prev) => {
    const s = expectSkip(toIncidentEvent(alarmEvent("INSUFFICIENT_DATA", prev)));
    expect(s).toEqual({
      skip: "ignored_state",
      state: "INSUFFICIENT_DATA",
      previousState: prev,
      alarmName: "example-alarm",
      eventId: "evt-1",
    });
  });
});

describe("unmapped states (Requirement 5)", () => {
  it.each([["alarm"], ["Ok"], [""], ["BOGUS"]])("skips state %j", (value) => {
    const s = expectSkip(toIncidentEvent(alarmEvent(value, "OK")));
    expect(s).toMatchObject({ skip: "ignored_state", state: value });
  });

  it("skips a non-string and an absent state with null markers", () => {
    expect(expectSkip(toIncidentEvent(alarmEvent(5, "OK")))).toMatchObject({ state: null });
    const e = alarmEvent("ALARM", undefined);
    delete e["detail"].state;
    delete e["detail"].alarmName;
    expect(expectSkip(toIncidentEvent(e))).toEqual({
      skip: "ignored_state",
      state: null,
      previousState: null,
      alarmName: null,
      eventId: "evt-1",
    });
  });
});

describe("malformed input (Requirement 6)", () => {
  it("wrong source", () => {
    expect(toIncidentEvent(alarmEvent("ALARM", "OK", { source: "aws.ec2" }))).toEqual({
      skip: "malformed",
      reason: "wrong_source",
      eventId: "evt-1",
    });
  });

  it("wrong detail-type", () => {
    expect(toIncidentEvent(alarmEvent("ALARM", "OK", { "detail-type": "Other" }))).toMatchObject({
      skip: "malformed",
      reason: "wrong_detail_type",
    });
  });

  it.each([[undefined], [""], [7]])("missing id %j", (id) => {
    expect(toIncidentEvent(alarmEvent("ALARM", "OK", { id }))).toEqual({
      skip: "malformed",
      reason: "missing_event_id",
      eventId: null,
    });
  });

  it.each([[[]], [["   "]], [[5]], ["x"], [undefined]])("missing alarm ARN %j", (resources) => {
    expect(toIncidentEvent(alarmEvent("ALARM", "OK", { resources }))).toMatchObject({
      skip: "malformed",
      reason: "missing_alarm_arn",
      eventId: "evt-1",
    });
  });

  it("missing detail", () => {
    expect(toIncidentEvent(alarmEvent("ALARM", "OK", { detail: "nope" }))).toMatchObject({
      skip: "malformed",
      reason: "missing_detail",
    });
  });

  it.each([[null], [undefined], ["str"], [42], [[]]])("non-object input %j", (input) => {
    expect(toIncidentEvent(input)).toMatchObject({ skip: "malformed", reason: "wrong_source" });
  });
});

describe("field rules", () => {
  it("copies identity fields exactly", () => {
    const arn = ` ${ARN.toUpperCase()} `;
    const e = expectEvent(
      toIncidentEvent(alarmEvent("ALARM", "OK", { id: "Evt-ID.1", resources: [arn, "other"] })),
    );
    expect(e["schemaVersion"]).toBe("0");
    expect(e["eventId"]).toBe("Evt-ID.1");
    expect(e["dedupKey"]).toBe(arn);
    expect(e["source"]).toEqual({ kind: "cloudwatch-alarm", ref: arn });
  });

  it("is deterministic", () => {
    const input = alarmEvent("ALARM", "OK");
    expect(JSON.stringify(toIncidentEvent(input))).toBe(JSON.stringify(toIncidentEvent(input)));
  });

  it.each([
    ["2026-11-03T08:15:30.123+0000", "2026-11-03T08:15:30.123Z"],
    ["2026-11-03T15:15:30.123+0700", "2026-11-03T08:15:30.123Z"],
    ["2026-11-03T08:15:30Z", "2026-11-03T08:15:30.000Z"],
    ["2026-11-03T03:15:30.123-05:00", "2026-11-03T08:15:30.123Z"],
  ])("normalizes %s", (raw, expected) => {
    const input = alarmEvent("ALARM", "OK");
    input["detail"].state.timestamp = raw;
    expect(expectEvent(toIncidentEvent(input))["occurredAt"]).toBe(expected);
    expect(occurredAtSource(input)).toBe("state_timestamp");
  });
});

describe("occurredAt fallback (Requirement 7)", () => {
  it.each([[undefined], [""], [5], ["garbage"], ["2026-11-03T08:15:30"]])(
    "falls back to time when timestamp is %j",
    (ts) => {
      const input = alarmEvent("ALARM", "OK", { time: "2026-11-03T08:15:31+0000" });
      input["detail"].state.timestamp = ts;
      expect(expectEvent(toIncidentEvent(input))["occurredAt"]).toBe("2026-11-03T08:15:31.000Z");
      expect(occurredAtSource(input)).toBe("event_time");
    },
  );

  it("skips with timestamp_unparseable when both are unusable", () => {
    const input = alarmEvent("ALARM", "OK", { time: "nope" });
    input["detail"].state.timestamp = "also nope";
    expect(toIncidentEvent(input)).toEqual({ skip: "timestamp_unparseable", eventId: "evt-1" });
    expect(occurredAtSource(input)).toBeUndefined();
  });

  it("skips when time is absent too", () => {
    const input = alarmEvent("OK", "ALARM", { time: undefined });
    delete input["detail"].state.timestamp;
    expect(toIncidentEvent(input)).toMatchObject({ skip: "timestamp_unparseable" });
  });
});

describe("summary (Requirement 8)", () => {
  it("uses the description", () => {
    const e = expectEvent(toIncidentEvent(alarmEvent("ALARM", "OK")));
    expect(e["summary"]).toBe("Example alarm description");
  });

  it.each([[undefined], [""], ["  \n "], ["<>"], [9]])(
    "falls back to the alarm name when description is %j",
    (description) => {
      const input = alarmEvent("ALARM", "OK", {}, { configuration: { description } });
      expect(expectEvent(toIncidentEvent(input))["summary"]).toBe("example-alarm");
    },
  );

  it("falls back to the name when configuration is absent", () => {
    const input = alarmEvent("OK", "ALARM", {}, { configuration: undefined });
    expect(expectEvent(toIncidentEvent(input))["summary"]).toBe("example-alarm");
  });

  it("cleans the text the same way for open and resolve", () => {
    const description = "  <b>High</b>\nerror\trate  ";
    for (const [s, p] of [["ALARM", "OK"], ["OK", "ALARM"]] as const) {
      const input = alarmEvent(s, p, {}, { configuration: { description } });
      expect(expectEvent(toIncidentEvent(input))["summary"]).toBe("bHigh/b error rate");
    }
  });

  it("cuts to 140 code points without splitting a surrogate pair", () => {
    const description = "a".repeat(139) + "😀" + "tail";
    const input = alarmEvent("ALARM", "OK", {}, { configuration: { description } });
    const summary = expectEvent(toIncidentEvent(input))["summary"] as string;
    expect(Array.from(summary)).toHaveLength(140);
    expect(summary.endsWith("😀")).toBe(true);
  });

  it("skips with summary_empty when description and name are empty", () => {
    const input = alarmEvent("ALARM", "OK", {}, { alarmName: " < > ", configuration: {} });
    expect(toIncidentEvent(input)).toEqual({ skip: "summary_empty", eventId: "evt-1" });
    const none = alarmEvent("ALARM", "OK", {}, { alarmName: undefined, configuration: undefined });
    expect(toIncidentEvent(none)).toMatchObject({ skip: "summary_empty" });
  });
});

describe("details (Requirement 9)", () => {
  it("holds exactly alarmName, region and reason", () => {
    const e = expectEvent(toIncidentEvent(alarmEvent("ALARM", "OK")));
    expect(e["details"]).toEqual({
      alarmName: "example-alarm",
      region: "us-east-1",
      reason: "Threshold crossed",
    });
  });

  it("omits keys whose source is absent, empty or not a string", () => {
    const input = alarmEvent("ALARM", "OK", { region: 5 }, { alarmName: "" });
    input["detail"].state.reason = undefined;
    expect(expectEvent(toIncidentEvent(input))["details"]).toEqual({});
  });

  it("truncates reason to at most 500 characters", () => {
    const input = alarmEvent("ALARM", "OK");
    input["detail"].state.reason = "r".repeat(900);
    const reason = expectEvent(toIncidentEvent(input))["details"].reason as string;
    expect(reason.length).toBeLessThanOrEqual(500);
  });

  it("does not copy configuration, reasonData or other fields", () => {
    const input = alarmEvent("ALARM", "OK");
    input["detail"].state.reasonData = '{"x":1}';
    input["detail"].alarmRule = "ALARM(x)";
    const e = expectEvent(toIncidentEvent(input));
    expect(Object.keys(e["details"]).sort()).toEqual(["alarmName", "reason", "region"]);
    expect(Object.keys(e).sort()).toEqual(
      ["action", "dedupKey", "details", "eventId", "level", "occurredAt", "schemaVersion", "source", "summary"],
    );
  });
});

describe("contract equality (Requirement 18.6)", () => {
  const fixtures = new URL("./fixtures/", import.meta.url);
  const examples = new URL("../../../contracts/incident-event/v0/examples/valid/", import.meta.url);

  it.each([
    ["contract-open-values.json", "cloudwatch-open.json"],
    ["contract-resolve-values.json", "cloudwatch-resolve.json"],
  ])("%s maps to %s on every field except details", (fixture, example) => {
    const mapped = expectEvent(toIncidentEvent(readJson(new URL(fixture, fixtures))));
    const expected = readJson(new URL(example, examples));
    const { details: _m, ...mappedRest } = mapped;
    const { details: _e, ...expectedRest } = expected;
    expect(mappedRest).toEqual(expectedRest);
  });
});
