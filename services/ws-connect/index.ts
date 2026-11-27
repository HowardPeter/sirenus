import { DeleteCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import { createDocumentClient } from "../engine/table";
import { CONNECTION_PK, createWsConnectHandler, type ConnectionStore } from "./handler";

/** Built on first use so importing this module needs no AWS configuration. */
let store: ConnectionStore | undefined;
function getStore(): ConnectionStore {
  if (store === undefined) {
    const tableName = process.env.WEB_TABLE_NAME;
    if (tableName === undefined || tableName === "") {
      throw new Error("missing configuration: WEB_TABLE_NAME");
    }
    const client = createDocumentClient();
    store = {
      async put(connectionId, expiresAt) {
        await client.send(
          new PutCommand({ TableName: tableName, Item: { pk: CONNECTION_PK, sk: connectionId, expiresAt } }),
        );
      },
      async delete(connectionId) {
        await client.send(
          new DeleteCommand({ TableName: tableName, Key: { pk: CONNECTION_PK, sk: connectionId } }),
        );
      },
    };
  }
  return store;
}

export const handler = createWsConnectHandler({
  store: {
    put: (connectionId, expiresAt) => getStore().put(connectionId, expiresAt),
    delete: (connectionId) => getStore().delete(connectionId),
  },
});
