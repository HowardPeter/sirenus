// Stub light step, see design.md "Workflow" and "Light effect". M6 replaces the effect body, not this step.
import { readTableName, type Env } from "../engine/config";
import { applyLightEffect, type LightEffectInput } from "../engine/light-effect";
import { createDynamoStore, type TableStore } from "../engine/store";
import { createDocumentClient } from "../engine/table";
import { writeTimelineEvent, type TimelineWriterOptions } from "../engine/timeline";
import { logInfo } from "../shared/log";

/**
 * Handler input, passed by the ASL Parameters of the light branch (tier 1 branch: level 2, tier 2 branch: level 3):
 * `{ "incidentId": "<from the execution input>", "level": 2 | 3 }`. Nothing else is needed.
 */
export interface NotifyLightInput {
  readonly incidentId: string;
  readonly level: 2 | 3;
}

export interface NotifyLightOutput {
  readonly result: "written" | "duplicate" | "not_open";
}

export interface NotifyLightDeps {
  readonly store: TableStore;
  readonly timeline?: TimelineWriterOptions;
  readonly applyEffect?: (input: LightEffectInput) => Promise<void>;
}

function isValidInput(input: unknown): input is NotifyLightInput {
  if (typeof input !== "object" || input === null) return false;
  const { incidentId, level } = input as Record<string, unknown>;
  return typeof incidentId === "string" && incidentId !== "" && (level === 2 || level === 3);
}

/**
 * Writes `light_set` (one fixed step key per incident and level, so retries are idempotent), then calls the
 * light effect. An incident that is not open is a normal end: no error, no effect (6.2).
 * A retry that finds the marker still calls the effect, since the first attempt may have died before it.
 */
export function createNotifyLightHandler(
  getDeps: () => NotifyLightDeps,
): (input: NotifyLightInput) => Promise<NotifyLightOutput> {
  let deps: NotifyLightDeps | undefined;
  return async (input) => {
    if (!isValidInput(input)) throw new Error("invalid notify-light input");
    deps ??= getDeps();
    const { incidentId, level } = input;
    const result = await writeTimelineEvent(
      deps.store,
      incidentId,
      `light_set:${level}`,
      { type: "light_set", lightLevel: level },
      deps.timeline,
    );
    if (result.outcome === "not_open") return { result: "not_open" };
    logInfo("light_set_stub", { incidentId, lightLevel: level, seq: result.seq });
    await (deps.applyEffect ?? applyLightEffect)({ incidentId, lightLevel: level });
    return { result: result.outcome };
  };
}

/** Real clients, built on first use so importing this module needs no AWS configuration. */
export function createDeps(env: Env = process.env): NotifyLightDeps {
  return { store: createDynamoStore(createDocumentClient(), readTableName(env)) };
}
