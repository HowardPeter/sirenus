import { SFNClient } from "@aws-sdk/client-sfn";
import { readTableName } from "../engine/config";
import { createDynamoStore } from "../engine/store";
import { createDocumentClient } from "../engine/table";
import { createTaskFailureSender, notifyCall, type NotifyCallDeps } from "./handler";

let deps: NotifyCallDeps | undefined;

/** Real clients, built on first invocation so importing needs no AWS configuration. */
export const handler = (event: unknown) => {
  deps ??= {
    store: createDynamoStore(createDocumentClient(), readTableName()),
    failures: createTaskFailureSender(new SFNClient({})),
  };
  return notifyCall(deps, event);
};
