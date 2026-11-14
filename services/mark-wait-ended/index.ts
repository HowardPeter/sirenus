import { readTableName } from "../engine/config";
import { createDynamoStore } from "../engine/store";
import { createDocumentClient, type Tier } from "../engine/table";
import { markWaitEnded, type WaitEndedResult } from "./guard";

/** Step Functions input: the incident id and `{"tier": 1}` or `{"tier": 2}` from the ASL. */
export async function handler(event: { incidentId: string; tier: Tier }): Promise<WaitEndedResult> {
  if (typeof event?.incidentId !== "string" || event.incidentId === "" || (event.tier !== 1 && event.tier !== 2)) {
    throw new Error("invalid input");
  }
  const store = createDynamoStore(createDocumentClient(), readTableName());
  return markWaitEnded({ store }, { incidentId: event.incidentId, tier: event.tier });
}
