import { describe, expect, it } from "vitest";
import { parseMessage } from "../../src/data/live/parse-message";

/** Requirements 10.12, 10.13 */

const event = { incidentId: "inc-1", seq: 3, type: "called", at: "2026-11-20T10:00:00Z", name: "An" };

describe("parseMessage", () => {
  it("gives the event unchanged for a valid timeline envelope", () => {
    expect(parseMessage(JSON.stringify({ kind: "timeline", event }))).toEqual(event);
  });

  it.each([
    ["unknown kind", JSON.stringify({ kind: "ping", event })],
    ["missing event", JSON.stringify({ kind: "timeline" })],
    ["array", JSON.stringify([{ kind: "timeline", event }])],
    ["null", "null"],
    ["empty text", ""],
    ["non-JSON text", "not json {"],
  ])("gives nothing and does not throw for %s", (_name, text) => {
    expect(() => parseMessage(text)).not.toThrow();
    expect(parseMessage(text)).toBeUndefined();
  });
});
