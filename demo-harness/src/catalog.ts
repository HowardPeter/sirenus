import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from "aws-lambda";
import { prisma } from "./lib/db.js";
import { error, json, timeout } from "./lib/http.js";
import { logRequest } from "./lib/logger.js";

// Prisma codes for connection/timeout failures (P1001 unreachable, P1002 timed out,
// P1008 operation timed out, P1017 server closed connection, P2024 pool timeout).
const PRISMA_CONNECTION_CODES = new Set(["P1001", "P1002", "P1008", "P1017", "P2024"]);
const NODE_CONNECTION_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "57P01", // pg: admin shutdown
  "08000",
  "08001",
  "08003",
  "08006",
]);
const CONNECTION_MESSAGE =
  /timeout|timed out|connection terminated|connection error|can't reach database|cannot connect|connection refused|ECONNREFUSED|ETIMEDOUT/i;

/** True for pg/Prisma connection or timeout failures. */
function isDbConnectionError(err: unknown): boolean {
  let current: unknown = err;
  // Walk the cause chain (driver adapter errors wrap the pg error).
  for (let depth = 0; depth < 5 && current instanceof Error; depth++) {
    const e = current as Error & { code?: unknown; cause?: unknown };
    if (e.name === "PrismaClientInitializationError") return true;
    if (typeof e.code === "string") {
      if (PRISMA_CONNECTION_CODES.has(e.code) || NODE_CONNECTION_CODES.has(e.code)) return true;
    }
    if (CONNECTION_MESSAGE.test(e.message)) return true;
    current = e.cause;
  }
  return false;
}

export const handler = async (
  event: APIGatewayProxyEventV2,
): Promise<APIGatewayProxyResultV2> => {
  const startTime = Date.now();
  const requestId = event.requestContext?.requestId ?? "unknown";
  let status = 200;
  let errorMessage: string | undefined;
  let response: APIGatewayProxyResultV2;

  try {
    const products = await prisma.product.findMany({
      select: { id: true, name: true, price: true, stock: true },
    });
    response = json(
      200,
      products.map((p) => ({ id: p.id, name: p.name, price: p.price, stock: p.stock })),
    );
  } catch (err) {
    errorMessage = err instanceof Error ? err.message : String(err);
    if (isDbConnectionError(err)) {
      status = 503;
      response = timeout("database unavailable");
    } else {
      status = 500;
      response = error(500, "internal error");
    }
  }

  logRequest({
    route: "/catalog",
    status,
    latencyMs: Date.now() - startTime,
    faultMode: null, // catalog is never faulted
    requestId,
    ...(errorMessage !== undefined ? { error: errorMessage } : {}),
  });

  return response;
};
