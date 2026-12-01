/** `operatorAudioUrl` in the Drill_Config (virtual-phone 2.2, 10.8) and Phone_Available (2.1, 10.10). */
import { describe, expect, it, vi } from "vitest";
import { loadDrillConfig, parseDrillConfig } from "../../src/data/live/drill-config";
import { isPhoneAvailable } from "../../src/virtual-phone/availability";

const base = { drillApiUrl: "https://drill.example.test", callMode: "stub" };
const parse = (extra: Record<string, unknown>) => parseDrillConfig(JSON.stringify({ ...base, ...extra }));

describe("operatorAudioUrl parse", () => {
  it("keeps a valid https value", () => {
    expect(parse({ operatorAudioUrl: "https://audio.example.test/operator-audio" })).toEqual({
      status: "on",
      ...base,
      operatorAudioUrl: "https://audio.example.test/operator-audio",
    });
  });

  it.each([
    ["missing", {}],
    ["http", { operatorAudioUrl: "http://audio.example.test" }],
    ["not a url", { operatorAudioUrl: "audio" }],
    ["empty", { operatorAudioUrl: "" }],
    ["a number", { operatorAudioUrl: 5 }],
    ["null", { operatorAudioUrl: null }],
  ])("drops a %s value and keeps the drill on, with no error", (_name, extra) => {
    const state = parse(extra);
    expect(state.status).toBe("on");
    expect("operatorAudioUrl" in state).toBe(false);
  });

  it("does not turn the drill on without a valid drillApiUrl", () => {
    expect(parseDrillConfig(JSON.stringify({ operatorAudioUrl: "https://a.example.test" }))).toEqual({ status: "off" });
  });

  it("makes one request to /drill.json and none for the phone", async () => {
    const fetchFn = vi.fn(async () =>
      new Response(JSON.stringify({ ...base, operatorAudioUrl: "https://audio.example.test/x" })),
    );
    const state = await loadDrillConfig(fetchFn as unknown as typeof fetch);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(state.status === "on" && state.operatorAudioUrl).toBe("https://audio.example.test/x");
  });
});

describe("isPhoneAvailable (flag on in Vitest)", () => {
  it("is true with an Audio_Url", () => {
    expect(isPhoneAvailable("https://audio.example.test/x")).toBe(true);
  });

  it("is false without one", () => {
    expect(isPhoneAvailable(undefined)).toBe(false);
    expect(isPhoneAvailable("")).toBe(false);
  });
});
