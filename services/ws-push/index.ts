import { ApiGatewayManagementApiClient, PostToConnectionCommand } from "@aws-sdk/client-apigatewaymanagementapi";
import { DeleteCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { unmarshall } from "@aws-sdk/util-dynamodb";
import { createDocumentClient } from "../engine/table";
import { CONNECTION_PK } from "../ws-connect/handler";
import { createWsPushHandler, type PushConnectionStore, type WsSender } from "./handler";

function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`missing configuration: ${name}`);
  return value;
}

/** Built on first use so importing this module needs no AWS configuration. */
let built: { connections: PushConnectionStore; sender: WsSender } | undefined;
function getDeps(): { connections: PushConnectionStore; sender: WsSender } {
  if (built === undefined) {
    const tableName = requireEnv("WEB_TABLE_NAME");
    const endpoint = requireEnv("WS_ENDPOINT").replace(/^wss:\/\//, "https://");
    const db = createDocumentClient();
    const api = new ApiGatewayManagementApiClient({ endpoint });
    built = {
      connections: {
        async list() {
          const ids: string[] = [];
          let startKey: Record<string, unknown> | undefined;
          do {
            const res = await db.send(
              new QueryCommand({
                TableName: tableName,
                KeyConditionExpression: "pk = :pk",
                ExpressionAttributeValues: { ":pk": CONNECTION_PK },
                ProjectionExpression: "sk",
                ExclusiveStartKey: startKey,
              }),
            );
            for (const item of res.Items ?? []) ids.push(String(item.sk));
            startKey = res.LastEvaluatedKey;
          } while (startKey !== undefined);
          return ids;
        },
        async delete(connectionId) {
          await db.send(new DeleteCommand({ TableName: tableName, Key: { pk: CONNECTION_PK, sk: connectionId } }));
        },
      },
      sender: {
        postToConnection: ({ ConnectionId, Data }) =>
          api.send(new PostToConnectionCommand({ ConnectionId, Data: new TextEncoder().encode(Data) })),
      },
    };
  }
  return built;
}

export const handler = createWsPushHandler({
  connections: {
    list: () => getDeps().connections.list(),
    delete: (id) => getDeps().connections.delete(id),
  },
  sender: { postToConnection: (input) => getDeps().sender.postToConnection(input) },
  unmarshall: (image) => unmarshall(image as Parameters<typeof unmarshall>[0]),
});
