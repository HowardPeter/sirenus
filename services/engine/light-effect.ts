// Light effect, see design.md "Light effect". M6 replaces `publishLight` only.

import { logError } from "../shared/log";

export type LightLevel = 0 | 1 | 2 | 3;

export interface LightEffectInput {
  readonly incidentId: string;
  readonly lightLevel: LightLevel;
}

/** Today a no-op. M6 publishes the level and writes the device shadow here. */
async function publishLight(_input: LightEffectInput): Promise<void> {}

/**
 * Applies the light change after the timeline write has committed.
 * A failure is logged (step name and incidentId only) and never thrown.
 * The second parameter exists so tests can inject a failing body.
 */
export async function applyLightEffect(
  input: LightEffectInput,
  publish: (input: LightEffectInput) => Promise<void> = publishLight,
): Promise<void> {
  try {
    await publish(input);
  } catch {
    try {
      logError("engine_step_failed", {
        step: "light_effect",
        incidentId: input.incidentId,
        lightLevel: input.lightLevel,
      });
    } catch {
      // Logging must not make the effect throw either.
    }
  }
}
