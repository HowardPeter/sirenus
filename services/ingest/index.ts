import { accept } from "./accept";
import { createIngestHandler } from "./handler";

export const handler = createIngestHandler({ accept });
