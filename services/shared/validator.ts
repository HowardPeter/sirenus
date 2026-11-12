import type { ErrorObject } from "ajv";
import Ajv2020Module from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import schema from "../../contracts/incident-event/v0/schema.json";
import type { IncidentEventV0 } from "../../contracts/incident-event/v0/types";

// ajv and ajv-formats are CommonJS; take the default export whichever way the loader hands it over.
const Ajv2020 = (Ajv2020Module as any).default ?? Ajv2020Module;
const addFormats = (addFormatsModule as any).default ?? addFormatsModule;

/** ajv error reduced to four keys, with params redacted. */
export interface SafeValidationError {
  instancePath: string;
  keyword: string;
  message: string;
  params: Readonly<Record<string, unknown>>;
}

export type ValidationResult =
  | { ok: true; event: IncidentEventV0 }
  | { ok: false; errors: ErrorObject[] };

// Compiled once at module load from the imported schema.
const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats(ajv);
const validate = ajv.compile(schema);

export function validateIncidentEvent(value: unknown): ValidationResult {
  if (validate(value)) {
    return { ok: true, event: value as IncidentEventV0 };
  }
  return { ok: false, errors: [...(validate.errors ?? [])] as ErrorObject[] };
}

/** Params keys whose values come from the schema, never from the request body. */
export const SAFE_PARAM_KEYS: ReadonlySet<string> = new Set([
  "missingProperty",
  "allowedValue",
  "allowedValues",
  "pattern",
  "limit",
  "type",
  "format",
  "passingSchemas",
]);

const MAX_MESSAGE_LENGTH = 200;

/** Redacts, maps and caps ajv errors. Pure. */
export function toSafeErrors(errors: readonly ErrorObject[], cap = 50): SafeValidationError[] {
  return errors.slice(0, Math.max(0, cap)).map((e) => {
    const params: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(e.params ?? {})) {
      if (SAFE_PARAM_KEYS.has(key)) params[key] = val;
    }
    return {
      instancePath: e.instancePath,
      keyword: e.keyword,
      message: (e.message ?? "").slice(0, MAX_MESSAGE_LENGTH),
      params,
    };
  });
}
