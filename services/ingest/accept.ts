import type { IncidentEventV0 } from "../../contracts/incident-event/v0/types";

/**
 * The M3 seam. In M2 it resolves without doing anything. M3 replaces only this body.
 * It must not persist the event or call AWS in M2.
 */
export async function accept(_event: IncidentEventV0): Promise<void> {
  // Intentionally empty.
}
