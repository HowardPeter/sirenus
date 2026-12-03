import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { fileOutputsLoader } from "./config.js";
import { createSigV4Signer } from "./signer.js";
import {
  ackIncident,
  ackInput,
  defaultClock,
  getTimeline,
  resolveIncident,
  resolveInput,
  timelineInput,
  triggerIncident,
  triggerInput,
  type Deps,
} from "./tools.js";

const loadOutputs = fileOutputsLoader();

function regionOrUndefined(): string | undefined {
  try {
    const region = loadOutputs()["region"];
    return typeof region === "string" ? region : undefined;
  } catch {
    return undefined;
  }
}

let cachedDb: DynamoDBDocumentClient | undefined;

const deps: Deps = {
  loadOutputs,
  fetch: (input, init) => fetch(input, init),
  // Region is the fallback only; execute-api hosts carry their own.
  sign: (req) => createSigV4Signer(regionOrUndefined())(req),
  db: () => {
    cachedDb ??= DynamoDBDocumentClient.from(new DynamoDBClient({ region: regionOrUndefined() }));
    return cachedDb;
  },
  ...defaultClock,
};

const server = new McpServer({ name: "sirenus", version: "0.0.0" });

server.registerTool(
  "trigger_incident",
  {
    description:
      "Open a fake Sirenus incident (source manual/sirenus-mcp) on the deployed core and return its incident id and dedupKey. " +
      "WARNING: when the core's call_mode is 'real' this places a REAL phone call; it is refused unless confirmRealCall is true. " +
      "REQUIRED: every trigger_incident must end with resolve_incident(dedupKey), even when a check fails, a step times out " +
      "or the incident was already acked. Ack alone never closes it: the incident stays open and the light and control room stay red " +
      "until it is resolved. Keep the returned dedupKey for that.",
    inputSchema: triggerInput,
  },
  (input) => triggerIncident(deps, input),
);

server.registerTool(
  "get_timeline",
  {
    description:
      "Read an incident item and its timeline events (sorted by seq). incident is null if not found. Phone and token attributes are removed.",
    inputSchema: timelineInput,
  },
  (input) => getTimeline(deps, input),
);

server.registerTool(
  "ack_incident",
  {
    description: "Ack an incident through the Ack API, as the web button (default) or the phone key would. Retries briefly while the wait is not yet open.",
    inputSchema: ackInput,
  },
  (input) => ackIncident(deps, input),
);

server.registerTool(
  "resolve_incident",
  {
    description:
      "Close the incident opened by trigger_incident by sending a resolve event with its dedupKey (not the incidentId). " +
      "This is the only way the light and control room go back to green; call it after every trigger_incident, acked or not.",
    inputSchema: resolveInput,
  },
  (input) => resolveIncident(deps, input),
);

await server.connect(new StdioServerTransport());
