// Load_Generator core: types, constants and config parsing.
// Node built-ins only. No AWS SDK, no runtime dependencies.

import { SEEDED_PRODUCTS } from "../../scripts/seed-fixture.js";

export type Route = "/catalog" | "/checkout";

// number = HTTP status; "error" = network error; "timeout" = 4 s request timeout;
// "cut" = aborted because the 50 s Run_Window ended
export type OutcomeStatus = number | "error" | "timeout" | "cut";

export interface LoadGenConfig {
  baseUrl: string;
  catalogPerMin: number;
  checkoutPerMin: number;
}

export interface PlannedRequest {
  route: Route;
  offsetMs: number; // start offset from beginning of the Run_Window
  productId?: string; // checkout only
}

export interface Outcome {
  route: Route;
  status: OutcomeStatus;
  latencyMs: number;
  completed: boolean; // true only when an HTTP response was received
}

export interface RunSummary {
  type: "loadgen_summary";
  runWindowMs: number;
  elapsedMs: number;
  planned: Record<Route, number>;
  counts: Record<Route, Record<string, number>>; // route -> status -> count
  p50: number | null;
  p99: number | null;
}

export interface RunnerDeps {
  fetch: typeof fetch;
  now: () => number;
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
}

export const RUN_WINDOW_MS = 50_000;
export const MAX_IN_FLIGHT = 3;
export const REQUEST_TIMEOUT_MS = 4_000;

const DEFAULT_CATALOG_PER_MIN = 30;
const DEFAULT_CHECKOUT_PER_MIN = 20;

/**
 * Parse a per-minute count. Both CATALOG_PER_MIN and CHECKOUT_PER_MIN are
 * requests per Invocation, which is also per minute because the Scheduler
 * fires once a minute. Never scale them by the Run_Window; the window only
 * sets the spacing between requests.
 *
 * The default applies only when the variable is undefined. A set value must
 * match /^\d+$/ and be a safe integer (0 is valid).
 */
function parseCount(
  name: string,
  raw: string | undefined,
  fallback: number,
  errors: string[],
): number {
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw)) {
    errors.push(`${name} must be a non-negative integer, got ${JSON.stringify(raw)}`);
    return fallback;
  }
  const n = Number(raw);
  if (!Number.isSafeInteger(n)) {
    errors.push(`${name} must be a safe integer, got ${JSON.stringify(raw)}`);
    return fallback;
  }
  return n;
}

export function parseConfig(
  env: Record<string, string | undefined>,
): { ok: true; config: LoadGenConfig } | { ok: false; error: string } {
  const errors: string[] = [];

  const baseUrl = env.BASE_URL;
  if (baseUrl === undefined || baseUrl === "") {
    errors.push("BASE_URL is required and must not be empty");
  }

  const catalogPerMin = parseCount(
    "CATALOG_PER_MIN",
    env.CATALOG_PER_MIN,
    DEFAULT_CATALOG_PER_MIN,
    errors,
  );
  const checkoutPerMin = parseCount(
    "CHECKOUT_PER_MIN",
    env.CHECKOUT_PER_MIN,
    DEFAULT_CHECKOUT_PER_MIN,
    errors,
  );

  if (errors.length > 0) {
    return { ok: false, error: errors.join("; ") };
  }
  return {
    ok: true,
    config: { baseUrl: baseUrl as string, catalogPerMin, checkoutPerMin },
  };
}

/**
 * Build the request schedule. Each route's n requests are spaced evenly across
 * the Run_Window (offset = i * RUN_WINDOW_MS / n). Routes are merged and sorted
 * by offset, catalog first on ties. Checkout product ids cycle through
 * SEEDED_PRODUCTS. A count of 0 yields no requests for that route.
 */
export function buildSchedule(config: LoadGenConfig): PlannedRequest[] {
  const planned: PlannedRequest[] = [];

  for (let i = 0; i < config.catalogPerMin; i++) {
    planned.push({
      route: "/catalog",
      offsetMs: (i * RUN_WINDOW_MS) / config.catalogPerMin,
    });
  }
  for (let i = 0; i < config.checkoutPerMin; i++) {
    planned.push({
      route: "/checkout",
      offsetMs: (i * RUN_WINDOW_MS) / config.checkoutPerMin,
      productId: SEEDED_PRODUCTS[i % SEEDED_PRODUCTS.length].id,
    });
  }

  // Array.prototype.sort is stable; catalog entries were pushed first, but
  // the tie-break is explicit so it does not depend on that.
  return planned.sort((a, b) => {
    if (a.offsetMs !== b.offsetMs) return a.offsetMs - b.offsetMs;
    if (a.route === b.route) return 0;
    return a.route === "/catalog" ? -1 : 1;
  });
}

/** Nearest-rank percentile on an ascending-sorted array; null when empty. */
export function percentile(sorted: readonly number[], p: number): number | null {
  const n = sorted.length;
  if (n === 0) return null;
  const rank = Math.min(n, Math.max(1, Math.ceil((p / 100) * n)));
  return sorted[rank - 1];
}

export function summarize(
  config: LoadGenConfig | null,
  outcomes: readonly Outcome[],
  elapsedMs: number,
): RunSummary {
  const counts: Record<Route, Record<string, number>> = {
    "/catalog": {},
    "/checkout": {},
  };
  const latencies: number[] = [];

  for (const o of outcomes) {
    const key = String(o.status);
    counts[o.route][key] = (counts[o.route][key] ?? 0) + 1;
    if (o.completed) latencies.push(o.latencyMs);
  }
  latencies.sort((a, b) => a - b);

  return {
    type: "loadgen_summary",
    runWindowMs: RUN_WINDOW_MS,
    elapsedMs,
    planned: {
      "/catalog": config?.catalogPerMin ?? 0,
      "/checkout": config?.checkoutPerMin ?? 0,
    },
    counts,
    p50: percentile(latencies, 50),
    p99: percentile(latencies, 99),
  };
}

// Sentinel abort reason for the Run_Window; compared by identity.
const WINDOW_ENDED = new Error("run window ended");

function joinUrl(base: string, path: string): string {
  return base.replace(/\/+$/, "") + path;
}

async function runOne(
  req: PlannedRequest,
  config: LoadGenConfig,
  deps: RunnerDeps,
  windowSignal: AbortSignal,
): Promise<Outcome> {
  const signal = AbortSignal.any([windowSignal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]);
  const url = joinUrl(config.baseUrl, req.route);
  const startedAt = deps.now();
  try {
    const res =
      req.route === "/checkout"
        ? await deps.fetch(url, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ productId: req.productId, quantity: 1 }),
            signal,
          })
        : await deps.fetch(url, { method: "GET", signal });
    const latencyMs = deps.now() - startedAt;
    // Release the connection; the body is not needed.
    res.body?.cancel().catch(() => undefined);
    return { route: req.route, status: res.status, latencyMs, completed: true };
  } catch {
    const latencyMs = deps.now() - startedAt;
    let status: OutcomeStatus = "error";
    if (signal.aborted) {
      const reason: unknown = signal.reason;
      if (reason === WINDOW_ENDED) status = "cut";
      else if ((reason as { name?: string } | null)?.name === "TimeoutError") status = "timeout";
    }
    return { route: req.route, status, latencyMs, completed: false };
  }
}

/**
 * Run the schedule inside the Run_Window. Never throws, never retries, and
 * returns exactly one Outcome per started request.
 */
export async function runLoad(config: LoadGenConfig, deps: RunnerDeps): Promise<Outcome[]> {
  const outcomes: Outcome[] = [];
  const inFlight = new Set<Promise<void>>();
  const controller = new AbortController();
  const windowSignal = controller.signal;
  const timer = setTimeout(() => controller.abort(WINDOW_ENDED), RUN_WINDOW_MS);
  const start = deps.now();
  const windowOver = (): boolean =>
    windowSignal.aborted || deps.now() - start >= RUN_WINDOW_MS;

  try {
    for (const req of buildSchedule(config)) {
      if (windowOver()) break;

      const wait = start + req.offsetMs - deps.now();
      if (wait > 0) {
        try {
          await deps.sleep(wait, windowSignal);
        } catch {
          // aborted sleep: the window check below decides
        }
        if (windowOver()) break;
      }

      while (inFlight.size >= MAX_IN_FLIGHT) {
        await Promise.race(inFlight);
        if (windowOver()) break;
      }
      if (windowOver()) break;

      const p: Promise<void> = runOne(req, config, deps, windowSignal)
        .then((o) => {
          outcomes.push(o);
        })
        .finally(() => {
          inFlight.delete(p);
        });
      inFlight.add(p);
    }
    await Promise.all([...inFlight]);
  } catch {
    // never throw; settle whatever is still running
    await Promise.allSettled([...inFlight]);
  } finally {
    clearTimeout(timer);
  }
  return outcomes;
}
