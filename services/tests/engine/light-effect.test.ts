import { afterEach, describe, expect, it, vi } from "vitest";
import { applyLightEffect } from "../../engine/light-effect";

afterEach(() => vi.restoreAllMocks());

describe("applyLightEffect", () => {
  it("resolves and logs nothing with the default no-op body", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(applyLightEffect({ incidentId: "inc-1", lightLevel: 2 })).resolves.toBeUndefined();
    expect(error).not.toHaveBeenCalled();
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
