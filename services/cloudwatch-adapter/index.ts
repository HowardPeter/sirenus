import { defaultProvider } from "@aws-sdk/credential-provider-node";

import { validateIncidentEvent } from "../shared/validator";
import { readIngestUrl } from "./config";
import { createHandler } from "./handler";
import { createSender } from "./sender";
import { createSigV4Signer } from "./signer";

// Wiring only. Throws at cold start when INGEST_URL is missing or invalid.
const ingestUrl = readIngestUrl(process.env);

const signer = createSigV4Signer({
  credentials: defaultProvider(),
  awsRegion: process.env.AWS_REGION,
});

const sender = createSender({
  url: ingestUrl,
  signer,
  fetchImpl: fetch,
  delay: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
});

export const handler = createHandler({ sender, validate: validateIncidentEvent });
