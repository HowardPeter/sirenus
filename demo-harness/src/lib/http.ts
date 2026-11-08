import type { APIGatewayProxyResultV2 } from "aws-lambda";

const JSON_HEADERS = { "Content-Type": "application/json" };

/** JSON response with the given status and body. */
export function json(status: number, body: unknown): APIGatewayProxyResultV2 {
  return {
    statusCode: status,
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
  };
}

/** Error response; body is always `{ "message": ... }`. */
export function error(status: number, message: string): APIGatewayProxyResultV2 {
  return json(status, { message });
}

/** 503 response for database connection or query timeouts. */
export function timeout(message: string): APIGatewayProxyResultV2 {
  return error(503, message);
}
