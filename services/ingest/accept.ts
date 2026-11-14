import { SFNClient, StopExecutionCommand } from "@aws-sdk/client-sfn";
import type { IncidentEventV0 } from "../../contracts/incident-event/v0/types";
import { readStateMachineArn, readTableName, type Env } from "../engine/config";
import { createSfnStarter, openIncident, type OpenDeps } from "../engine/open";
import { resolveIncident, type ResolveDeps } from "../engine/resolve";
import { createDynamoStore } from "../engine/store";
import { createDocumentClient } from "../engine/table";

/** Everything the engine needs, minus the per-call env. */
export interface EngineDeps {
  readonly open: OpenDeps;
  readonly resolve: ResolveDeps;
}

/** Real clients, built on first use so importing this module needs no AWS configuration. */
export function createEngineDeps(env: Env = process.env): EngineDeps {
  const store = createDynamoStore(createDocumentClient(), readTableName(env));
  const stateMachineArn = readStateMachineArn(env);
  const sfn = new SFNClient({});
  return {
    open: { store, starter: createSfnStarter(sfn), stateMachineArn, env },
    resolve: {
      store,
      stateMachineArn,
      executions: {
        async stopExecution(executionArn) {
          await sfn.send(new StopExecutionCommand({ executionArn }));
        },
      },
    },
  };
}

/** Builds an `accept` over the engine. Rejects when the engine throws, so ingest answers 500. */
export function createAccept(
  getDeps: () => EngineDeps = createEngineDeps,
): (event: IncidentEventV0) => Promise<void> {
  let deps: EngineDeps | undefined;
  return async (event) => {
    deps ??= getDeps();
    if (event.action === "open") {
      await openIncident(deps.open, event);
    } else {
      await resolveIncident(deps.resolve, event);
    }
  };
}

/** The M3 seam: open and resolve go to `engine/`. */
export const accept = createAccept();
