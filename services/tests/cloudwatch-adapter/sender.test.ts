import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IncidentEventV0 } from "../../../contracts/incident-event/v0/types";
import { createSender, type FetchLike, type SendOutcome } from "../../cloudwatch-adapter/sender";
import type { Signer } from "../../cloudwatch-adapter/signer";

const URL_TEXT = "https://abc123.execute-api.us-east-1.amazonaws.com/ingest";

const EVENT: IncidentEventV0 = {
  schemaVersion: "0",
  eventId: "6a7e8d4f-3b1c-4e2a-9f0d-1c2b3a4d5e6f",
  action: "open",
  level: 2,
  dedupKey: "arn:aws:cloudwatch:us-east-1:111122223333:alarm:sirenus-dev-target-page",
  source: {
    kind: "cloudwatch-alarm",
    ref: "arn:aws:cloudwatch:us-east-1:111122223333:alarm:sirenus-dev-target-page",
  },
  summary: "Target API is burning its error budget in both windows.",
  occurredAt: "2026-11-03T08:15:30.123Z",
} as IncidentEventV0;

type Init = Parameters<FetchLike>[1];
type Res = Awaited<ReturnType<FetchLike>>;

function res(status: number, text = ""): Res {
  return { status, text: async () => text };
}

interface Rig {
  calls: { url: string; init: Init }[];
  signerCalls: number;
  delays: number[];
}

function callAt(state: Rig, i: number): Rig["calls"][number] {
  const c = state.calls[i];
  if (c === undefined) throw new Error(`no fetch call ${i}`);
  return c;
}

function rig(
  responses: (Res | Error | "hang")[],
  opts: { signerFailsOn?: number[]; timeoutMs?: number } = {},
) {
  const state: Rig = { calls: [], signerCalls: 0, delays: [] };
  const signer: Signer = async () => {
    state.signerCalls += 1;
    if (opts.signerFailsOn?.includes(state.signerCalls)) throw new Error("no credentials");
    return { authorization: `sig-${state.signerCalls}`, "content-type": "text/plain" };
  };
  const fetchImpl: FetchLike = (input, init) => {
    state.calls.push({ url: input, init });
    const next = responses[state.calls.length - 1];
    if (next === undefined) throw new Error("unexpected fetch");
    if (next === "hang") {
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(init.signal.reason));
      });
    }
    if (next instanceof Error) return Promise.reject(next);
    return Promise.resolve(next);
  };
  const sender = createSender({
    url: URL_TEXT,
    signer,
    fetchImpl,
    delay: async (ms) => {
      state.delays.push(ms);
    },
    timeoutMs: opts.timeoutMs,
  });
  return { state, sender };
}

describe("createSender", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("sends on 2xx with one POST, manual redirect, json content type, no delay", async () => {
    const { state, sender } = rig([res(202)]);
    const out = await sender.send(EVENT);
    expect(out).toEqual({ kind: "sent", status: 202, attempts: 1 });
    expect(state.calls).toHaveLength(1);
    const { url, init } = callAt(state, 0);
    expect(url).toBe(URL_TEXT);
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("manual");
    expect(init.body).toBe(JSON.stringify(EVENT));
    expect(init.headers["content-type"]).toBe("application/json");
    expect(init.headers.authorization).toBe("sig-1");
    expect(state.delays).toEqual([]);
  });

  it.each([400, 413])("rejects %i without retry and returns the body", async (status) => {
    const { state, sender } = rig([res(status, "bad event")]);
    const out = await sender.send(EVENT);
    expect(out).toEqual({ kind: "rejected", status, body: "bad event", attempts: 1 });
    expect(state.calls).toHaveLength(1);
    expect(state.delays).toEqual([]);
  });

  it("truncates a rejected body to 500 characters", async () => {
    const { sender } = rig([res(400, "x".repeat(900))]);
    const out = await sender.send(EVENT);
    expect(out.kind === "rejected" && out.body.length).toBe(500);
  });

  it("rejects a 3xx without retry", async () => {
    const { state, sender } = rig([res(302, "moved")]);
    const out = await sender.send(EVENT);
    expect(out).toEqual({ kind: "rejected", status: 302, body: "moved", attempts: 1 });
    expect(state.calls).toHaveLength(1);
    expect(callAt(state, 0).init.redirect).toBe("manual");
  });

  it("retries 503 then succeeds on 202, with a fresh signature and identical body", async () => {
    const { state, sender } = rig([res(503), res(202)]);
    const out = await sender.send(EVENT);
    expect(out).toEqual({ kind: "sent", status: 202, attempts: 2 });
    expect(state.delays).toEqual([1000]);
    expect(state.signerCalls).toBe(2);
    expect(callAt(state, 0).init.headers.authorization).toBe("sig-1");
    expect(callAt(state, 1).init.headers.authorization).toBe("sig-2");
    expect(callAt(state, 1).init.body).toBe(callAt(state, 0).init.body);
    expect(callAt(state, 1).init.redirect).toBe("manual");
    expect(callAt(state, 1).url).toBe(URL_TEXT);
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  it("fails after two 5xx attempts with the last reason", async () => {
    const { state, sender } = rig([res(500), res(502)]);
    const out = await sender.send(EVENT);
    expect(out).toEqual({ kind: "failed", reason: "http_502", attempts: 2 });
    expect(state.calls).toHaveLength(2);
    expect(state.delays).toEqual([1000]);
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  it.each([403, 429])("treats %i as retryable", async (status) => {
    const { state, sender } = rig([res(status), res(status)]);
    const out = await sender.send(EVENT);
    expect(out).toEqual({ kind: "failed", reason: `http_${status}`, attempts: 2 });
    expect(state.calls).toHaveLength(2);
  });

  it("treats a network error as retryable", async () => {
    const { state, sender } = rig([new TypeError("fetch failed"), res(200)]);
    const out = await sender.send(EVENT);
    expect(out).toEqual({ kind: "sent", status: 200, attempts: 2 });
    expect(state.delays).toEqual([1000]);
  });

  it("fails with network_error when both attempts throw", async () => {
    const { sender } = rig([new TypeError("fetch failed"), new TypeError("fetch failed")]);
    const out: SendOutcome = await sender.send(EVENT);
    expect(out).toEqual({ kind: "failed", reason: "network_error", attempts: 2 });
  });

  it("aborts a hanging attempt via a real AbortSignal.timeout and reports timeout", async () => {
    const { state, sender } = rig(["hang", "hang"], { timeoutMs: 1 });
    const out = await sender.send(EVENT);
    expect(out).toEqual({ kind: "failed", reason: "timeout", attempts: 2 });
    expect(state.calls).toHaveLength(2);
    expect(state.delays).toEqual([1000]);
    expect(state.signerCalls).toBe(2);
  });

  it("sends no request when signing fails, and retries signing on the next attempt", async () => {
    const { state, sender } = rig([res(202)], { signerFailsOn: [1] });
    const out = await sender.send(EVENT);
    expect(out).toEqual({ kind: "sent", status: 202, attempts: 2 });
    expect(state.calls).toHaveLength(1);
    expect(state.signerCalls).toBe(2);
    expect(state.delays).toEqual([1000]);
  });

  it("makes no fetch at all when every signing attempt fails", async () => {
    const { state, sender } = rig([], { signerFailsOn: [1, 2] });
    const out = await sender.send(EVENT);
    expect(out).toEqual({ kind: "failed", reason: "signing_error", attempts: 2 });
    expect(state.calls).toHaveLength(0);
  });
});
