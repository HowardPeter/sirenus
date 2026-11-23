/* eslint-disable */
/**
 * GENERATED from contracts/device-signal/v0/schema.json. Do not edit by hand.
 * Regenerate with: cd contracts/device-signal && npm run gen
 */

/**
 * Contract major version. Always "0" in this folder.
 */
export type SchemaVersion = "0";
/**
 * Light level: 0 Quiet (incident closed), 1 Whisper (LATER, not published in the MVP), 2 Awake (primary paged), 3 Lost control (escalated to the secondary).
 */
export type Level = 0 | 1 | 2 | 3;
/**
 * The incident this state belongs to, as assigned by the core. Opaque to devices.
 */
export type IncidentId = string;
/**
 * The incident's timeline sequence counter when the core read the state. Grows within one incident and restarts for the next one. At most 2^31 - 1, so it fits a signed 32-bit integer on a microcontroller.
 */
export type Seq = number;
/**
 * When the core published this state, RFC 3339 in UTC with a 'Z' suffix. For display and latency checks only; devices order by seq, not by time.
 */
export type At = string;

/**
 * The light state the Sirenus core publishes, retained, to the shared MQTT topic 'sirenus/signal'. Every device subscribes and shows the state its own way. The core does not know which devices exist. No PII.
 */
export interface DeviceSignalV0 {
  schemaVersion: SchemaVersion;
  level: Level;
  incidentId: IncidentId;
  seq: Seq;
  at: At;
}
