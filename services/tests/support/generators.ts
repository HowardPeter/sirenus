// fast-check arbitraries for CloudWatch alarm state change events (metric and composite).
// Shared by the property tests. Names are generic on purpose.
import fc from "fast-check";

/** The five state values the tests care about, plus junk used for "other" states. */
export const KNOWN_STATES = ["ALARM", "OK", "INSUFFICIENT_DATA"] as const;
export const STATE_VALUES = [...KNOWN_STATES, "alarm", "ok"] as const;

const hex = (n: number): fc.Arbitrary<string> =>
  fc.array(fc.constantFrom(..."0123456789abcdef".split("")), { minLength: n, maxLength: n }).map((a) => a.join(""));

const pad = (n: number, width = 2): string => String(n).padStart(width, "0");

/** Event ids: UUID-shaped, as EventBridge produces. */
export const eventIdArb: fc.Arbitrary<string> = fc
  .tuple(hex(8), hex(4), hex(4), hex(4), hex(12))
  .map((p) => p.join("-"));

export const regionArb: fc.Arbitrary<string> = fc.constantFrom(
  "us-east-1",
  "us-west-2",
  "eu-west-1",
  "eu-central-1",
  "ap-southeast-1",
  "sa-east-1",
);

export const accountIdArb: fc.Arbitrary<string> = fc
  .array(fc.constantFrom(..."0123456789".split("")), { minLength: 12, maxLength: 12 })
  .map((a) => a.join(""));

const nameCharArb = fc.constantFrom(..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.".split(""));

/** Generic alarm names: 1 to 60 characters from a safe set. */
export const alarmNameArb: fc.Arbitrary<string> = fc
  .array(nameCharArb, { minLength: 1, maxLength: 60 })
  .map((a) => a.join(""));

/** Alarm ARN for the given (or generated) region, account and name. */
export const alarmArnArb: fc.Arbitrary<string> = fc
  .tuple(regionArb, accountIdArb, alarmNameArb)
  .map(([region, account, name]) => `arn:aws:cloudwatch:${region}:${account}:alarm:${name}`);

// Text pieces for descriptions and reasons.
const controlChars = [
  "\u0000", "\u0001", "\u0007", "\b", "\t", "\n", "\v", "\f", "\r", "\u001b", "\u001f", "\u007f",
  "\u0080", "\u0085", "\u009f", "\u2028", "\u2029", "\u00a0",
];
const markup = ["<", ">", "<b>", "</p>", "<speak>", "&amp;", "<break time=\"3s\"/>"];
const emoji = ["😀", "🔥", "🚨", "👍🏽", "👨‍👩‍👧", "𝒳", "𠜎", "é", "日本語"];
const lonePieces = ["\uD83D", "\uDE00"]; // lone surrogates, to stress cleaning
const words = ["error", "budget", "burn", "rate", "latency", "p99", "high", "service", "API", "alarm", "5xx", "threshold"];

const pieceArb = fc.oneof(
  { weight: 5, arbitrary: fc.constantFrom(...words) },
  { weight: 2, arbitrary: fc.constantFrom(" ", "  ", "   ") },
  { weight: 2, arbitrary: fc.constantFrom(...controlChars) },
  { weight: 2, arbitrary: fc.constantFrom(...markup) },
  { weight: 2, arbitrary: fc.constantFrom(...emoji) },
  { weight: 1, arbitrary: fc.constantFrom(...lonePieces) },
);

/** Free text with control characters, `<`, `>`, emoji and surrogate pairs. May be empty or blank. */
export const messyTextArb: fc.Arbitrary<string> = fc
  .array(pieceArb, { minLength: 0, maxLength: 20 })
  .map((a) => a.join(""));

/** Long text built from many pieces, well past 140 code points and 500 UTF-16 units. */
export const longTextArb: fc.Arbitrary<string> = fc
  .tuple(fc.array(pieceArb, { minLength: 60, maxLength: 200 }), fc.integer({ min: 1, max: 5 }))
  .map(([a, times]) => a.join("").repeat(times));

/** Emoji / surrogate pair placed so that it straddles the 140 code point and 500 unit cuts. */
export const boundaryTextArb: fc.Arbitrary<string> = fc
  .tuple(fc.constantFrom("😀", "👍🏽", "𠜎"), fc.integer({ min: 130, max: 145 }))
  .map(([pair, n]) => "a".repeat(n) + pair + "tail");

/** Alarm description: empty, plain, messy or long. */
export const descriptionArb: fc.Arbitrary<string> = fc.oneof(
  { weight: 1, arbitrary: fc.constantFrom("", " ", "\n\t ", "<>") },
  { weight: 3, arbitrary: messyTextArb },
  { weight: 1, arbitrary: longTextArb },
  { weight: 1, arbitrary: boundaryTextArb },
);

/** State reason text. Length can exceed 500 UTF-16 units; a pair may straddle the cut. */
export const reasonArb: fc.Arbitrary<string> = fc.oneof(
  { weight: 3, arbitrary: messyTextArb },
  { weight: 1, arbitrary: longTextArb },
  {
    weight: 1,
    arbitrary: fc
      .tuple(fc.constantFrom("😀", "👍🏽", "𠜎"), fc.integer({ min: 495, max: 500 }))
      .map(([pair, n]) => "r".repeat(n) + pair + "tail"),
  },
);

export type OffsetForm = "+HHMM" | "+HH:MM" | "Z";

export interface TimestampSample {
  /** The text to put in the event. */
  readonly text: string;
  /** The instant the text denotes, in epoch milliseconds. */
  readonly epochMs: number;
  readonly form: OffsetForm;
}

const OFFSET_MINUTES = [0, 30, 60, 120, 330, 420, 480, -60, -300, -480, -570, 840];

/**
 * Timestamps in the three forms the adapter must handle. Offsets are applied to the
 * local wall clock so `epochMs` stays the real instant. Years stay within 2000 to 2100.
 */
export const timestampArb: fc.Arbitrary<TimestampSample> = fc
  .tuple(
    fc.integer({ min: Date.UTC(2000, 0, 1), max: Date.UTC(2100, 0, 1) }),
    fc.constantFrom<OffsetForm>("+HHMM", "+HH:MM", "Z"),
    fc.constantFrom(...OFFSET_MINUTES),
    fc.boolean(),
  )
  .map(([epochMs, form, offsetMin, withMillis]) => {
    const offset = form === "Z" ? 0 : offsetMin;
    const d = new Date(epochMs + offset * 60_000);
    const base =
      `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` +
      `T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
    const frac = withMillis ? `.${pad(d.getUTCMilliseconds(), 3)}` : "";
    const abs = Math.abs(offset);
    const hh = pad(Math.floor(abs / 60));
    const mm = pad(abs % 60);
    const sign = offset < 0 ? "-" : "+";
    const suffix = form === "Z" ? "Z" : form === "+HHMM" ? `${sign}${hh}${mm}` : `${sign}${hh}:${mm}`;
    // Without millis the instant has none either.
    const instant = withMillis ? epochMs : Math.floor(epochMs / 1000) * 1000;
    return { text: base + frac + suffix, epochMs: instant, form };
  });

/** Strings that must never parse as a timestamp (no offset, wrong shape, junk). */
export const badTimestampArb: fc.Arbitrary<unknown> = fc.constantFrom(
  "",
  " ",
  "not a date",
  "2026-11-03T08:15:30",
  "2026-11-03",
  "2026-13-45T25:61:61Z",
  "0",
  null,
  undefined,
  12345,
  {},
);

/** The three real states plus junk strings and non-strings. */
export const stateValueArb: fc.Arbitrary<unknown> = fc.oneof(
  { weight: 6, arbitrary: fc.constantFrom<unknown>(...STATE_VALUES) },
  { weight: 1, arbitrary: fc.constantFrom<unknown>("", "UNKNOWN", "Alarm", " ALARM", "OK ", null, 1, {}) },
  { weight: 1, arbitrary: fc.string({ maxLength: 12 }) },
);

/** Only ALARM or OK, the states that map to an incident event. */
export const mappedStateArb: fc.Arbitrary<"ALARM" | "OK"> = fc.constantFrom("ALARM", "OK");

/** Any state that is not exactly ALARM or OK. */
export const ignoredStateArb: fc.Arbitrary<unknown> = stateValueArb.filter((s) => s !== "ALARM" && s !== "OK");

export type AlarmKind = "metric" | "composite";

export interface AlarmEventOptions {
  readonly kind?: AlarmKind;
  readonly state?: fc.Arbitrary<unknown>;
}

/** Plain JSON object; the mapper reads it as `unknown`. */
export type AlarmEvent = Record<string, unknown>;

/**
 * A CloudWatch "Alarm State Change" event in the EventBridge shape. Metric and composite
 * alarms differ in the extra `configuration` content. The state is `ALARM` or `OK` by
 * default. Pass `state: stateValueArb` for junk too.
 */
export function alarmEventArb(options: AlarmEventOptions = {}): fc.Arbitrary<AlarmEvent> {
  const kindArb: fc.Arbitrary<AlarmKind> = options.kind ? fc.constant(options.kind) : fc.constantFrom("metric", "composite");
  const stateArb: fc.Arbitrary<unknown> = options.state ?? mappedStateArb;
  return fc
    .record({
      kind: kindArb,
      id: eventIdArb,
      region: regionArb,
      account: accountIdArb,
      name: alarmNameArb,
      description: descriptionArb,
      reason: reasonArb,
      state: stateArb,
      previous: fc.option(stateValueArb, { nil: undefined }),
      stateTimestamp: timestampArb,
      time: timestampArb,
      extraArn: alarmArnArb,
    })
    .map((g): AlarmEvent => {
      const arn = `arn:aws:cloudwatch:${g.region}:${g.account}:alarm:${g.name}`;
      const configuration: Record<string, unknown> =
        g.kind === "composite"
          ? { description: g.description, alarmRule: `ALARM("${g.extraArn}")`, actionsSuppressor: "" }
          : {
              description: g.description,
              metrics: [{ id: "m1", metricStat: { metric: { namespace: "Generic", name: "Errors" }, period: 60, stat: "Sum" } }],
            };
      const detail: Record<string, unknown> = {
        alarmName: g.name,
        state: { value: g.state, reason: g.reason, timestamp: g.stateTimestamp.text },
        configuration,
      };
      if (g.previous !== undefined) detail["previousState"] = { value: g.previous };
      return {
        version: "0",
        id: g.id,
        "detail-type": "CloudWatch Alarm State Change",
        source: "aws.cloudwatch",
        account: g.account,
        time: g.time.text,
        region: g.region,
        resources: [arn],
        detail,
      };
    });
}

/** Metric alarm events, ALARM or OK. */
export const metricAlarmEventArb: fc.Arbitrary<AlarmEvent> = alarmEventArb({ kind: "metric" });
/** Composite alarm events, ALARM or OK. */
export const compositeAlarmEventArb: fc.Arbitrary<AlarmEvent> = alarmEventArb({ kind: "composite" });
/** Either kind, ALARM or OK. */
export const mappableAlarmEventArb: fc.Arbitrary<AlarmEvent> = alarmEventArb();
/** Either kind with any state, including junk. */
export const anyStateAlarmEventArb: fc.Arbitrary<AlarmEvent> = alarmEventArb({ state: stateValueArb });
