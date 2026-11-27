import { describe, expect, it } from "vitest";
import { isGuarded, parseRoute } from "../../src/app/routes";

describe("parseRoute /incidents (8.1)", () => {
  it("gives the incidents kind for /incidents with or without slash, query or hash", () => {
    for (const p of ["/incidents", "/incidents/", "/incidents?x=1", "/incidents#top"]) {
      expect(parseRoute(p)).toEqual({ kind: "incidents" });
    }
  });
  it("keeps the id route and falls back to overview for an empty id", () => {
    expect(parseRoute("/incidents/abc")).toEqual({ kind: "incident", id: "abc" });
    expect(parseRoute("/incidents/a/b")).toEqual({ kind: "overview" });
  });
});
describe("route guard scope", () => {
  it("leaves /light outside the guard", () => {
    expect(isGuarded("/light")).toBe(false);
    expect(isGuarded("/light/")).toBe(false);
  });

  it("guards every other path", () => {
    for (const p of ["/", "/incidents/abc", "/review", "/lights"]) {
      expect(isGuarded(p)).toBe(true);
    }
  });
});
