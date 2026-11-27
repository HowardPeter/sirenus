import { describe, expect, it, vi } from "vitest";
import { loadConfig, parseConfig } from "../../src/config/load";

const valid = {
  region: "us-east-1",
  apiUrl: "https://api.example.test",
  wsUrl: "wss://ws.example.test",
  userPoolId: "us-east-1_abc",
  userPoolClientId: "client",
  cognitoDomain: "auth.example.test",
  tier1WaitSeconds: 90,
  tier2WaitSeconds: 60,
};

const respond = (body: string, status = 200) =>
  vi.fn(async () => new Response(body, { status })) as unknown as typeof fetch;

describe("loadConfig", () => {
  it("reads /config.json first and takes both Tier_Wait values from it", async () => {
    const f = respond(JSON.stringify(valid));
    const state = await loadConfig(f);
    expect(f).toHaveBeenCalledTimes(1);
    expect((f as unknown as ReturnType<typeof vi.fn>).mock.calls[0]?.[0]).toBe("/config.json");
    expect(state).toEqual({ status: "ready", config: valid });
  });

  it("gives the error state for a missing file", async () => {
    expect(await loadConfig(respond("", 404))).toEqual({ status: "error", reason: "missing" });
  });

  it("gives the error state for a network failure", async () => {
    const f = vi.fn(async () => {
      throw new TypeError("offline");
    }) as unknown as typeof fetch;
    expect((await loadConfig(f)).status).toBe("error");
  });

  it("gives the error state for non-JSON text", async () => {
    expect(await loadConfig(respond("<html>"))).toEqual({ status: "error", reason: "not_json" });
  });

  it.each([
    ["missing key", { ...valid, wsUrl: undefined }],
    ["empty string", { ...valid, region: " " }],
    ["string wait", { ...valid, tier1WaitSeconds: "90" }],
    ["zero wait", { ...valid, tier2WaitSeconds: 0 }],
    ["array", []],
    ["null", null],
  ])("rejects %s", async (_n, body) => {
    expect(await loadConfig(respond(JSON.stringify(body)))).toEqual({
      status: "error",
      reason: "invalid",
    });
  });

  it.each([
    ["missing file", () => respond("", 404)],
    ["network failure", () => vi.fn(async () => { throw new TypeError("offline"); }) as unknown as typeof fetch],
    ["non-JSON text", () => respond("<html>")],
    ["invalid config", () => respond(JSON.stringify({ ...valid, apiUrl: 1 }))],
  ])("makes no request besides the config fetch for %s (one error state)", async (_n, make) => {
    const f = make();
    const state = await loadConfig(f);
    expect(state.status).toBe("error");
    const calls = (f as unknown as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[0]).toBe("/config.json");
  });

  it("drops unknown keys", () => {
    expect(parseConfig({ ...valid, extra: 1 })).toEqual(valid);
  });
});
