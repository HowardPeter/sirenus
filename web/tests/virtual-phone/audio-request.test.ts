import { describe, expect, it, vi } from "vitest";
import { requestCallAudio } from "../../src/virtual-phone/audio";

const BYTES = new Uint8Array([0xff, 0xfb, 0x90, 0x00, 0x41, 0x42, 0x43]); // not valid base64 text on purpose

function binaryResponse(status = 200, body: Uint8Array = BYTES): Response {
  return new Response(body.buffer.slice(0) as ArrayBuffer, {
    status,
    headers: { "content-type": "audio/mpeg" },
  });
}

const options = (fetchFn: typeof fetch, token: string | null = "tok") => ({
  audioUrl: "https://audio.example.test/v0/web/operator-audio/",
  getAccessToken: () => token,
  fetchFn,
});

describe("requestCallAudio (8.3, 8.4)", () => {
  it("returns the raw bytes and the Content-Type mime, with no base64 decoding", async () => {
    const fetchFn = vi.fn(async () => binaryResponse()) as unknown as typeof fetch;
    const out = await requestCallAudio(options(fetchFn), "inc 1", 2);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(new Uint8Array(out.bytes)).toEqual(BYTES);
    expect(out.mime).toBe("audio/mpeg");
  });

  it("calls the audio route with the session token", async () => {
    const fetchFn = vi.fn(async () => binaryResponse());
    await requestCallAudio(options(fetchFn as unknown as typeof fetch), "inc 1", 2);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://audio.example.test/v0/web/operator-audio/inc%201/2");
    expect((init.headers as Record<string, string>)["authorization"]).toBe("Bearer tok");
  });

  it("reads arrayBuffer and never text or json", async () => {
    const res = binaryResponse();
    const text = vi.spyOn(res, "text");
    const json = vi.spyOn(res, "json");
    const arrayBuffer = vi.spyOn(res, "arrayBuffer");
    await requestCallAudio(options((async () => res) as unknown as typeof fetch), "i", 1);
    expect(arrayBuffer).toHaveBeenCalled();
    expect(text).not.toHaveBeenCalled();
    expect(json).not.toHaveBeenCalled();
  });

  it("fails on a non-2xx status", async () => {
    for (const status of [401, 404, 409, 502]) {
      const out = await requestCallAudio(options((async () => binaryResponse(status)) as unknown as typeof fetch), "i", 1);
      expect(out).toEqual({ ok: false });
    }
  });

  it("fails on a network error and on an empty body", async () => {
    const boom = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    expect(await requestCallAudio(options(boom), "i", 1)).toEqual({ ok: false });
    const empty = (async () => binaryResponse(200, new Uint8Array())) as unknown as typeof fetch;
    expect(await requestCallAudio(options(empty), "i", 1)).toEqual({ ok: false });
  });
});
