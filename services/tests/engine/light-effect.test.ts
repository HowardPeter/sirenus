import { afterEach, describe, expect, it, vi } from "vitest";
import { applyLightEffect } from "../../engine/light-effect";
import * as lightPublish from "../../engine/light-publish";

vi.mock("../../engine/light-publish", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../engine/light-publish")>();
  return { ...actual, publishCurrentState: vi.fn(actual.publishCurrentState) };
});

afterEach(() => vi.clearAllMocks());

describe("applyLightEffect", () => {
  it("delegates the default body to the Light_Publisher with the incident id only (2.3, 2.5)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await applyLightEffect({ incidentId: "inc-1", lightLevel: 2 });
    expect(lightPublish.publishCurrentState).toHaveBeenCalledTimes(1);
    expect(vi.mocked(lightPublish.publishCurrentState).mock.calls[0]).toEqual(["inc-1"]);
  });

  it("resolves with no device configured, logging only light_config_missing (2.8)", async () => {
    vi.stubEnv("IOT_DATA_ENDPOINT", "");
    vi.stubEnv("SIGNAL_TOPIC", "");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(applyLightEffect({ incidentId: "inc-1", lightLevel: 2 })).resolves.toBeUndefined();
    expect(error.mock.calls.map((c) => (JSON.parse(String(c[0])) as { msg: string }).msg)).toEqual([
      "light_config_missing",
    ]);
    vi.unstubAllEnvs();
  });

  it("does not call the Light_Publisher when a body is injected", async () => {
    await applyLightEffect({ incidentId: "inc-1", lightLevel: 1 }, async () => {});
    expect(lightPublish.publishCurrentState).not.toHaveBeenCalled();
  });

  it("logs a failure without throwing, using lightLevel and no level, PII or error text", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      applyLightEffect({ incidentId: "inc-1", lightLevel: 3 }, async () => {
        throw new Error("secret +15551234567");
      }),
    ).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledTimes(1);
    const line = String(error.mock.calls[0]![0]);
    const entry = JSON.parse(line) as Record<string, unknown>;
    expect(entry).toEqual({
      msg: "engine_step_failed",
      step: "light_effect",
      incidentId: "inc-1",
      lightLevel: 3,
    });
    expect(entry).not.toHaveProperty("level");
    expect(line).not.toContain("secret");
  });
});
