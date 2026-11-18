import { defaultProvider } from "@aws-sdk/credential-provider-node";
import { createSigV4Signer } from "../shared/signer";
import { createFlowAckHandler } from "./handler";

type Handler = ReturnType<typeof createFlowAckHandler>;
let inner: Handler | undefined;

/** Real clients, built on first invocation so importing needs no AWS configuration. */
export const handler = (event: unknown) => {
  if (inner === undefined) {
    const ackUrl = process.env.ACK_URL?.trim();
    if (!ackUrl) throw new Error("ACK_URL is required and must not be empty");
    inner = createFlowAckHandler({
      ackUrl,
      signer: createSigV4Signer({ credentials: defaultProvider(), awsRegion: process.env.AWS_REGION }),
      fetchImpl: fetch,
    });
  }
  return inner(event);
};
