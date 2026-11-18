import { SendTaskSuccessCommand, SFNClient } from "@aws-sdk/client-sfn";
import { readTableName } from "../engine/config";
import { createDynamoStore } from "../engine/store";
import { createDocumentClient } from "../engine/table";
import { recordAck, type AckDeps } from "./ack";
import { createAckHandler } from "./handler";

/** Real clients, built on first use so importing this module needs no AWS configuration. */
let deps: AckDeps | undefined;
function getDeps(): AckDeps {
  if (deps === undefined) {
    const sfn = new SFNClient({});
    deps = {
      store: createDynamoStore(createDocumentClient(), readTableName()),
      tasks: {
        async sendTaskSuccess(taskToken, output) {
          await sfn.send(new SendTaskSuccessCommand({ taskToken, output }));
        },
      },
    };
  }
  return deps;
}

export const handler = createAckHandler({
  recordAck: (incidentId, channel, hint) => recordAck(getDeps(), incidentId, channel, hint),
});
