// Load_Generator Lambda entry point. Thin shell: wires real fetch, clock and
// sleep into the pure core in ./lib/loadgen-core. Logs exactly one Run_Summary
// line per Invocation and never throws.

import {
  parseConfig,
  runLoad,
  summarize,
  type LoadGenConfig,
  type Outcome,
} from "./lib/loadgen-core.js";

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export const handler = async (): Promise<void> => {
  let config: LoadGenConfig | null = null;
  let outcomes: Outcome[] = [];
  let elapsedMs = 0;
  const startedAt = Date.now();

  try {
    const parsed = parseConfig(process.env);
    if (!parsed.ok) {
      console.error(parsed.error);
    } else {
      config = parsed.config;
      outcomes = await runLoad(config, { fetch, now: Date.now, sleep });
      elapsedMs = Date.now() - startedAt;
    }
  } catch (err) {
    // Unexpected failure: report it, still emit the single summary below.
    console.error(err instanceof Error ? err.message : String(err));
    elapsedMs = Date.now() - startedAt;
  } finally {
    try {
      console.log(JSON.stringify(summarize(config, outcomes, elapsedMs)));
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
    }
  }
};
