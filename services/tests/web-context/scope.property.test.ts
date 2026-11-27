// Feature: control-room-ui, Property 7: A logs section only for an own-account alarm ARN of a kind with a reader and a matching tag; another account or region gives "other account" and no sections
// **Validates: Requirements 6.1, 6.5, 6.6, 7.5**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { IncidentSource } from "../../../contracts/incident-event/v0/types";
import {
  ALARM_LOGS_TAG,
  createReaderRegistry,
  logGroupPrefixFromTags,
  resolveScope,
  type OwnScope,
} from "../../web-context/scope.js";

const READER_KIND = "cloudwatch-alarm";
const registry = createReaderRegistry<true>({ [READER_KIND]: true });

const accountArb = fc.stringMatching(/^[0-9]{12}$/);
const regionArb = fc.constantFrom("us-east-1", "us-west-2", "eu-west-1", "ap-southeast-1");
const nameArb = fc.stringMatching(/^[A-Za-z0-9_-]{1,30}$/);

const ownArb: fc.Arbitrary<OwnScope> = fc.record({ account: accountArb, region: regionArb });

type RefShape = "alarm" | "composite-alarm" | "other-service" | "not-arn" | "alarm-no-name";

const refArb = (own: OwnScope) =>
  fc
    .record({
      shape: fc.constantFrom<RefShape>("alarm", "composite-alarm", "other-service", "not-arn", "alarm-no-name"),
      account: fc.oneof(fc.constant(own.account), accountArb),
      region: fc.oneof(fc.constant(own.region), regionArb),
      name: nameArb,
      junk: fc.string({ maxLength: 20 }).filter((s) => !s.startsWith("arn:")),
    })
    .map(({ shape, account, region, name, junk }) => {
      const ref =
        shape === "alarm"
          ? `arn:aws:cloudwatch:${region}:${account}:alarm:${name}`
          : shape === "composite-alarm"
            ? `arn:aws:cloudwatch:${region}:${account}:alarm:composite-${name}`
            : shape === "other-service"
              ? `arn:aws:lambda:${region}:${account}:function:${name}`
              : shape === "alarm-no-name"
                ? `arn:aws:cloudwatch:${region}:${account}:alarm:`
                : junk;
      const isArn = shape !== "not-arn";
      const foreign = isArn && (account !== own.account || region !== own.region);
      return { shape, ref, foreign };
    });

const tagsArb = fc.oneof(
  fc.constant(undefined),
  fc.array(
    fc.record({
      Key: fc.oneof(fc.constant(ALARM_LOGS_TAG), fc.constant("other"), nameArb),
      Value: fc.oneof(fc.constant(""), fc.constant("   "), nameArb),
    }),
    { maxLength: 4 },
  ),
);

const kindArb = fc.oneof(fc.constant(READER_KIND), nameArb);

describe("Property 7: context scope", () => {
  it("gives a logs section only for an own-account alarm ARN of a kind with a reader and a matching tag", () => {
    fc.assert(
      fc.property(
        ownArb.chain((own) => fc.tuple(fc.constant(own), refArb(own), kindArb, tagsArb)),
        ([own, { shape, ref, foreign }, kind, tags]) => {
          const source = { kind, ref } as unknown as IncidentSource;
          const decision = resolveScope(source, own, registry);
          const prefix = logGroupPrefixFromTags(tags);
          const hasLogs = decision.sections === "logs" && prefix !== null;

          const isAlarmArn = shape === "alarm" || shape === "composite-alarm";
          const expectedLogs = !foreign && kind === READER_KIND && isAlarmArn && prefix !== null;
          expect(hasLogs).toBe(expectedLogs);

          if (foreign) {
            // 6.6: other account or region, no sections at all
            expect(decision).toEqual({ sections: "none", skipped: "other_account" });
          } else {
            // 6.5, 7.5: CloudTrail only unless an own-account alarm of a kind with a reader
            expect(decision.sections).toBe(kind === READER_KIND && isAlarmArn ? "logs" : "cloudtrail");
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it("matches the tag only by its exact key and ignores an empty value", () => {
    fc.assert(
      fc.property(tagsArb, (tags) => {
        const found = tags?.find((t) => t.Key === ALARM_LOGS_TAG);
        const expected = found?.Value?.trim() ? found.Value.trim() : null;
        expect(logGroupPrefixFromTags(tags)).toBe(expected);
      }),
      { numRuns: 100 },
    );
  });
});
