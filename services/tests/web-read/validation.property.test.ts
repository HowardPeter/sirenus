// Feature: control-room-ui, Property 4: A bad status, limit or incident id gives a client error and nothing is read
// **Validates: Requirements 3.3, 4.4**
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createWebReadHandler, type WebReadDeps } from "../../web-read/handler.js";

/** Every port counts its calls; a rejected request must leave all counts at zero. */
function spyDeps(): { deps: WebReadDeps; reads: () => number } {
  let count = 0;
  const hit = async <T>(value: T): Promise<T> => {
    count += 1;
    return value;
  };
  const deps: WebReadDeps = {
    index: { queryPage: () => hit({ items: [] }) },
    incidents: {
      getIncident: () => hit(undefined),
      queryTimeline: () => hit([]),
    },
    metrics: {
      getMany: () => hit(new Map()),
      put: () => hit(undefined),
    },
    now: () => 0,
  };
  return { deps, reads: () => count };
}

function event(
  routeKey: string,
  query: Record<string, string> = {},
  path: Record<string, string> = {},
): APIGatewayProxyEventV2 {
  return {
    routeKey,
    queryStringParameters: query,
    pathParameters: path,
  } as unknown as APIGatewayProxyEventV2;
}

const validLimit = (raw: string): boolean => /^[0-9]{1,2}$/.test(raw) && Number(raw) >= 1 && Number(raw) <= 50;

const badStatus = fc.string({ maxLength: 12 }).filter((s) => s !== "open" && s !== "closed");
const badLimit = fc
  .oneof(
    fc.string({ maxLength: 8 }),
    fc.integer({ min: -1000, max: 1000 }).map(String),
    fc.double({ noNaN: false }).map(String),
    fc.constantFrom("0", "00", "51", "100", "007", "1.5", "-1", " 5", "5 ", "1e1", "", "NaN", "٣"),
  )
  .filter((s) => !validLimit(s));
const badId = fc
  .oneof(
    fc.string({ maxLength: 120 }),
    fc.string({ minLength: 81, maxLength: 120 }).map((s) => s.replace(/[^A-Za-z0-9_-]/g, "a").padEnd(81, "a")),
    fc.constantFrom("", "../x", "a/b", "a b", "id%00", "inc.1", "META", "a\n"),
  )
  .filter((s) => !/^[A-Za-z0-9_-]{1,80}$/.test(s));

describe("Property 4: request validation", () => {
  it("list: a bad status gives 400 and reads nothing", async () => {
    await fc.assert(
      fc.asyncProperty(badStatus, async (status) => {
        const { deps, reads } = spyDeps();
        const res = await createWebReadHandler(deps)(event("GET /v0/incidents", { status }));
        expect(res).toMatchObject({ statusCode: 400 });
        expect(reads()).toBe(0);
      }),
    );
  });

  it("list: a missing status gives 400 and reads nothing", async () => {
    const { deps, reads } = spyDeps();
    const res = await createWebReadHandler(deps)(event("GET /v0/incidents"));
    expect(res).toMatchObject({ statusCode: 400 });
    expect(reads()).toBe(0);
  });

  it("list: a bad limit gives 400 and reads nothing", async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom("open", "closed"), badLimit, async (status, limit) => {
        const { deps, reads } = spyDeps();
        const res = await createWebReadHandler(deps)(event("GET /v0/incidents", { status, limit }));
        expect(res).toMatchObject({ statusCode: 400 });
        expect(reads()).toBe(0);
      }),
    );
  });

  it("review: a bad limit gives 400 and reads nothing", async () => {
    await fc.assert(
      fc.asyncProperty(badLimit, async (limit) => {
        const { deps, reads } = spyDeps();
        const res = await createWebReadHandler(deps)(event("GET /v0/review", { limit }));
        expect(res).toMatchObject({ statusCode: 400 });
        expect(reads()).toBe(0);
      }),
    );
  });

  it("incident: a bad id gives 400 and reads nothing", async () => {
    await fc.assert(
      fc.asyncProperty(badId, async (id) => {
        const { deps, reads } = spyDeps();
        const res = await createWebReadHandler(deps)(event("GET /v0/incidents/{id}", {}, { id }));
        expect(res).toMatchObject({ statusCode: 400 });
        expect(reads()).toBe(0);
      }),
    );
  });

  it("incident: a missing id gives 400 and reads nothing", async () => {
    const { deps, reads } = spyDeps();
    const res = await createWebReadHandler(deps)(event("GET /v0/incidents/{id}"));
    expect(res).toMatchObject({ statusCode: 400 });
    expect(reads()).toBe(0);
  });
});
