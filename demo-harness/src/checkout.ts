import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from "aws-lambda";
import { prisma } from "./lib/db.js";
import { decideFault, getFaultFlag, type FaultMode } from "./lib/fault-flag.js";
import { error, json, timeout } from "./lib/http.js";
import { logRequest } from "./lib/logger.js";

const DB_TIMEOUT_FAULT_WAIT_MS = 3000;
const MAX_QUANTITY = 1000;

// Prisma codes for connection / timeout failures.
const PRISMA_CONNECTION_CODES = new Set(["P1001", "P1002", "P1008", "P1017", "P2024"]);
// Node / pg socket-level error codes.
const NODE_CONNECTION_CODES = new Set(["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "EPIPE"]);

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** True for pg/Prisma connection or timeout errors (mapped to 503). */
function isDbConnectionError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const e = err as { name?: unknown; code?: unknown; message?: unknown; cause?: unknown };
  if (e.name === "PrismaClientInitializationError") return true;
  if (typeof e.code === "string" && (PRISMA_CONNECTION_CODES.has(e.code) || NODE_CONNECTION_CODES.has(e.code))) {
    return true;
  }
  const message = typeof e.message === "string" ? e.message : "";
  if (/timeout|timed out|connection terminated|can'?t reach database|ECONNREFUSED|ECONNRESET/i.test(message)) {
    return true;
  }
  return e.cause !== undefined && e.cause !== err ? isDbConnectionError(e.cause) : false;
}

interface CheckoutInput {
  productId: string;
  quantity: number;
}

/** Parses and validates the request body. Returns an error message on failure. */
function parseInput(event: APIGatewayProxyEventV2): CheckoutInput | string {
  let raw = event.body;
  if (raw && event.isBase64Encoded) raw = Buffer.from(raw, "base64").toString("utf8");
  if (!raw) return "request body is required";

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return "request body must be valid JSON";
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return "request body must be a JSON object";
  }
  const { productId, quantity } = body as Record<string, unknown>;
  if (typeof productId !== "string" || productId.trim() === "") {
    return "productId must be a non-empty string";
  }
  if (typeof quantity !== "number" || !Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) {
    return `quantity must be a positive integer between 1 and ${MAX_QUANTITY}`;
  }
  return { productId, quantity };
}

/** Rounds to 2 decimal places, half up. */
function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export const handler = async (event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> => {
  const start = Date.now();
  const requestId = event.requestContext?.requestId ?? "unknown";
  let faultMode: FaultMode | null = null;
  let errorText: string | undefined;
  let status = 500;

  const respond = (res: APIGatewayProxyResultV2, code: number): APIGatewayProxyResultV2 => {
    status = code;
    return res;
  };

  try {
    const input = parseInput(event);
    if (typeof input === "string") return respond(error(400, input), 400);

    // Fault switch: fail-open; getFaultFlag never throws on SSM problems.
    const flag = await getFaultFlag();
    const decision = decideFault(flag, Date.now(), Math.random());
    const faulted = decision.faulted && flag !== null;
    if (faulted) faultMode = decision.mode;

    if (faulted && decision.mode === "db-timeout") {
      await sleep(DB_TIMEOUT_FAULT_WAIT_MS);
      errorText = `Postgres connection timeout (${process.env.SUPABASE_DB_HOST}:5432)`;
      return respond(error(500, errorText), 500);
    }
    if (faulted && decision.mode === "error") {
      return respond(error(500, "internal error"), 500);
    }
    if (faulted && decision.mode === "latency") {
      await sleep(flag.latencyMs ?? 0);
    }

    const product = await prisma.product.findUnique({ where: { id: input.productId } });
    if (!product) return respond(error(404, `product not found: ${input.productId}`), 404);

    const totalPrice = round2(product.price * input.quantity);
    const order = await prisma.order.create({
      data: { productId: input.productId, quantity: input.quantity, totalPrice },
    });

    return respond(
      json(201, {
        id: order.id,
        productId: order.productId,
        quantity: order.quantity,
        totalPrice: order.totalPrice,
        createdAt: order.createdAt.toISOString(),
      }),
      201,
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    errorText ??= message;
    if (isDbConnectionError(err)) {
      return respond(timeout("database unavailable"), 503);
    }
    return respond(error(500, "internal error"), 500);
  } finally {
    logRequest({
      route: "/checkout",
      status,
      latencyMs: Date.now() - start,
      faultMode,
      requestId,
      ...(errorText !== undefined ? { error: errorText } : {}),
    });
  }
};
