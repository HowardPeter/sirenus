// Light effect, see design.md "Light effect". M6 replaces `publishLight` only.

import { logError } from "../shared/log";
import { publishCurrentState } from "./light-publish.js";

export type LightLevel = 0 | 1 | 2 | 3;

export interface LightEffectInput {
  readonly incidentId: string;
  readonly lightLevel: LightLevel;
}

/**
 * Delegates to the Light_Publisher, which publishes the Current_State read from the table. The requested
 * level is not passed on (1.2). The publisher never throws and logs its own failures.
 */
async function publishLight(input: LightEffectInput): Promise<void> {
  await publishCurrentState(input.incidentId);
}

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
