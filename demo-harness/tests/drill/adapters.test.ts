import { describe, expect, it } from "vitest";
import { createFisApi, isAlreadyFinal } from "../../src/drill/adapters.js";

const finalErr = () =>
  Object.assign(new Error("Cannot modify the state of an experiment in final state: EXP1."), { name: "ValidationException" });

describe("FIS adapter stopExperiment", () => {
  it("treats an experiment that already ended as stopped (safety stop race)", async () => {
    const api = createFisApi({ send: async () => Promise.reject(finalErr()) });
    await expect(api.stopExperiment("EXP1")).resolves.toBeUndefined();
  });

  it("still throws any other error", async () => {
    const other = Object.assign(new Error("denied"), { name: "AccessDeniedException" });
    const api = createFisApi({ send: async () => Promise.reject(other) });
    await expect(api.stopExperiment("EXP1")).rejects.toBe(other);
    expect(isAlreadyFinal(Object.assign(new Error("bad input"), { name: "ValidationException" }))).toBe(false);
  });
});
