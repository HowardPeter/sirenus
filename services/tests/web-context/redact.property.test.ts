// Feature: control-room-ui, Property 8: Only permitted fields survive; no source IP, key id, user agent, parameters or ARN
// **Validates: Requirements 7.2, 7.3**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { MAX_TRAIL_EVENTS, redactTrailEvent, redactTrailEvents } from "../../web-context/redact.js";

const PERMITTED_KEYS = ["actor", "eventName", "eventSource", "resources", "time"];

const nameArb = fc.stringMatching(/^[A-Za-z][A-Za-z0-9_-]{0,20}$/);
const tagArb = fc.stringMatching(/^[a-z0-9]{6,12}$/);
const accountArb = fc.stringMatching(/^[0-9]{12}$/);

/** A generated CloudTrail event plus the forbidden values planted in it. */
const trailArb = fc
  .record({
    eventName: nameArb,
    eventSource: nameArb.map((n) => `${n.toLowerCase()}.amazonaws.com`),
    time: fc.date({ min: new Date("2020-01-01"), max: new Date("2030-01-01"), noInvalidDate: true }),
    account: accountArb,
    role: nameArb,
    session: nameArb,
    resources: fc.array(fc.record({ name: nameArb, asArn: fc.boolean() }), { maxLength: 5 }),
    ip: tagArb,
    keyId: tagArb,
    agent: tagArb,
    request: tagArb,
    response: tagArb,
    extraKey: nameArb,
    extraValue: tagArb,
  })
  .map((g) => {
    const secrets = {
      ip: `IP${g.ip}`,
      keyId: `AKIA${g.keyId}`,
      agent: `UA${g.agent}`,
      request: `REQ${g.request}`,
      response: `RES${g.response}`,
      extra: `EXTRA${g.extraValue}`,
    };
    const raw = JSON.stringify({
      userIdentity: {
        type: "AssumedRole",
        arn: `arn:aws:sts::${g.account}:assumed-role/${g.role}/${g.session}`,
        accessKeyId: secrets.keyId,
      },
      sourceIPAddress: secrets.ip,
      userAgent: secrets.agent,
      requestParameters: { value: secrets.request },
      responseElements: { value: secrets.response },
    });
    const event = {
      EventName: g.eventName,
      EventSource: g.eventSource,
      EventTime: g.time,
      Username: g.session,
      AccessKeyId: secrets.keyId,
      CloudTrailEvent: raw,
      Resources: g.resources.map((r) => ({
        ResourceType: "AWS::Any::Thing",
        ResourceName: r.asArn ? `arn:aws:any:us-east-1:${g.account}:thing/${r.name}` : r.name,
      })),
      [`X${g.extraKey}`]: secrets.extra,
    };
    return { event, secrets, role: g.role, names: g.resources.map((r) => r.name) };
  });

describe("Property 8: redaction keeps only permitted fields", () => {
  it("outputs only the whitelisted keys and none of the planted forbidden values", () => {
    fc.assert(
      fc.property(trailArb, ({ event, secrets, role, names }) => {
        const out = redactTrailEvent(event);
        expect(Object.keys(out).sort()).toEqual(PERMITTED_KEYS);

        const json = JSON.stringify(out);
        for (const secret of Object.values(secrets)) expect(json).not.toContain(secret);
        expect(json).not.toContain("arn:");

        expect(out.actor).toBe(role);
        expect(out.resources).toEqual(names);
      }),
      { numRuns: 100 },
    );
  });

  it("holds for a list: only permitted keys, no ARN, newest first, at most 50", () => {
    fc.assert(
      fc.property(fc.array(trailArb, { maxLength: 80 }), (items) => {
        const out = redactTrailEvents(items.map((i) => i.event));
        expect(out.length).toBeLessThanOrEqual(MAX_TRAIL_EVENTS);
        for (let i = 0; i < out.length; i++) {
          expect(Object.keys(out[i]!).sort()).toEqual(PERMITTED_KEYS);
          if (i > 0) expect(out[i - 1]!.time >= out[i]!.time).toBe(true);
        }
        const json = JSON.stringify(out);
        expect(json).not.toContain("arn:");
        for (const { secrets } of items) {
          for (const secret of Object.values(secrets)) expect(json).not.toContain(secret);
        }
      }),
      { numRuns: 100 },
    );
  });

  it("returns only permitted keys for arbitrary junk input", () => {
    fc.assert(
      fc.property(fc.anything(), (junk) => {
        const out = redactTrailEvent(junk);
        expect(Object.keys(out).sort()).toEqual(PERMITTED_KEYS);
      }),
      { numRuns: 100 },
    );
  });
});
