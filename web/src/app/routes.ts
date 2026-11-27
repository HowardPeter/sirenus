// Paths served without a Cognito session. `/light` is the Light_Window of
// spec `virtual-light`; it must stay outside the route guard (design.md, Auth).
export const UNGUARDED_PATHS: readonly string[] = ["/light"];

export function isGuarded(pathname: string): boolean {
  const path = pathname.replace(/\/+$/, "") || "/";
  return !UNGUARDED_PATHS.includes(path);
}

export type Route =
  | { kind: "overview" }
  | { kind: "incident"; id: string }
  | { kind: "incidents" }
  | { kind: "review" }
  | { kind: "callback" }
  | { kind: "light" };

/**
 * Maps a path (query and hash ignored, trailing slash tolerated) to one route.
 * Anything unknown, with extra segments, an empty id or a malformed escape is
 * overview. Never throws.
 */
export function parseRoute(input: string): Route {
  const raw = input.split(/[?#]/, 1)[0] ?? "";
  const path = raw.replace(/\/+$/, "") || "/";
  if (path === "/incidents") return { kind: "incidents" };
  if (path === "/review") return { kind: "review" };
  if (path === "/callback") return { kind: "callback" };
  if (path === "/light") return { kind: "light" };
  const m = /^\/incidents\/([^/]+)$/.exec(path);
  if (m) {
    try {
      const id = decodeURIComponent(m[1]!);
      if (id) return { kind: "incident", id };
    } catch {
      // malformed escape: fall through to overview
    }
  }
  return { kind: "overview" };
}
