import { ConnectClient } from "@aws-sdk/client-connect";
import { SFNClient } from "@aws-sdk/client-sfn";
import { SSMClient } from "@aws-sdk/client-ssm";
import { readTableName } from "../engine/config";
import { createDynamoStore } from "../engine/store";
import { createDocumentClient } from "../engine/table";
import { createSsmReader } from "./config";
import { createTaskFailureSender, notifyCall, type NotifyCallDeps } from "./handler";
import { createConnectStarter } from "./real-call";

let deps: NotifyCallDeps | undefined;

/** Real clients, built on first invocation so importing needs no AWS configuration. SDK clients make one attempt: the call budget owns retries. */
export const handler = (event: unknown) => {
  deps ??= {
    store: createDynamoStore(createDocumentClient(), readTableName()),
    failures: createTaskFailureSender(new SFNClient({})),
    real: {
      ssm: createSsmReader(new SSMClient({ maxAttempts: 1 })),
      connect: createConnectStarter(new ConnectClient({ maxAttempts: 1 })),
    },
  };
  return notifyCall(deps, event);
};
