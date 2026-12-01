/** Intro audio on the live DrillSource and the intro player (owner request, outside control-room-drill). */
import { describe, expect, it, vi } from "vitest";
import { createLiveDrillSource } from "../../src/data/live/drill-source";
import { createIntroPlayer, INTRO_PLAYBACK_RATE, type IntroAudioElement } from "../../src/app/intro-player";

function source(responses: (Response | Error)[], renew?: () => Promise<boolean>) {
  const fetchFn = vi.fn(async () => {
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next!;
  });
  let token = "t1";
  const src = createLiveDrillSource({
    drillApiUrl: "https://drill.example/",
    session: { getAccessToken: () => token },
    ...(renew ? { renewToken: async () => ((token = "t2"), renew()) } : {}),
    fetchFn: fetchFn as unknown as typeof fetch,
  });
  return { src, fetchFn };
}

const mp3 = () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "audio/mpeg" } });

describe("live introAudio", () => {
  it("GETs the scenario intro with the token and returns the bytes", async () => {
    const { src, fetchFn } = source([mp3()]);
    const blob = await src.introAudio!("the regex");
    expect(blob?.size).toBe(3);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://drill.example/v0/web/drills/scenarios/the%20regex/intro");
    expect((init.headers as Record<string, string>)["authorization"]).toBe("Bearer t1");
  });

  it("gives undefined on a 404, a network error or an empty body", async () => {
    expect(await source([new Response("", { status: 404 })]).src.introAudio!("x")).toBeUndefined();
    expect(await source([new Error("down")]).src.introAudio!("x")).toBeUndefined();
    expect(await source([new Response(new Uint8Array(), { status: 200 })]).src.introAudio!("x")).toBeUndefined();
  });

  it("renews once on a 401 and retries", async () => {
    const { src, fetchFn } = source([new Response("", { status: 401 }), mp3()], async () => true);
    expect((await src.introAudio!("x"))?.size).toBe(3);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });
});

function fakeAudio(play: () => Promise<void> = async () => undefined) {
  const handlers: Record<string, () => void> = {};
  const el: IntroAudioElement & { paused: boolean; fire(t: string): void } = {
    src: "",
    playbackRate: 1,
    paused: false,
    play,
    pause() {
      el.paused = true;
    },
    addEventListener(t, l) {
      handlers[t] = l;
    },
    fire: (t) => handlers[t]?.(),
  };
  return el;
}

describe("intro player", () => {
  it("plays, then frees the URL when the intro ends", () => {
    const audio = fakeAudio();
    const revoked: string[] = [];
    const p = createIntroPlayer({ createAudio: () => audio, createObjectUrl: () => "blob:1", revokeObjectUrl: (u) => void revoked.push(u) });
    const seen: boolean[] = [];
    p.subscribe(() => seen.push(p.isPlaying()));
    p.play(new Blob([new Uint8Array([1])]));
    expect(audio.src).toBe("blob:1");
    expect(audio.playbackRate).toBe(INTRO_PLAYBACK_RATE);
    expect(p.isPlaying()).toBe(true);
    audio.fire("ended");
    expect(p.isPlaying()).toBe(false);
    expect(revoked).toEqual(["blob:1"]);
    expect(seen).toEqual([true, false]);
  });

  it("stop pauses and a new intro replaces the old one", () => {
    const a = fakeAudio();
    const b = fakeAudio();
    const queue = [a, b];
    const p = createIntroPlayer({ createAudio: () => queue.shift()!, createObjectUrl: () => "blob:x", revokeObjectUrl: () => undefined });
    p.play(new Blob([]));
    p.play(new Blob([]));
    expect(a.paused).toBe(true);
    expect(p.isPlaying()).toBe(true);
    p.stop();
    expect(b.paused).toBe(true);
    expect(p.isPlaying()).toBe(false);
  });

  it("is silent when the browser refuses to play", async () => {
    const audio = fakeAudio(() => Promise.reject(new Error("NotAllowedError")));
    const p = createIntroPlayer({ createAudio: () => audio, createObjectUrl: () => "blob:1", revokeObjectUrl: () => undefined });
    p.play(new Blob([]));
    await Promise.resolve();
    await Promise.resolve();
    expect(p.isPlaying()).toBe(false);
  });
});
