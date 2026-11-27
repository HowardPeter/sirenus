/**
 * Small History API router (design "Router", items 3 to 6). The path lives in
 * `history.ts`; this file adds the route context, `navigate` and `Link`.
 * Without a router context `Link` is a plain anchor.
 */
import { createContext, useCallback, useContext, useMemo } from "react";
import type { AnchorHTMLAttributes, MouseEvent, ReactNode } from "react";
import { pushUrl, usePath } from "./history";
import { parseRoute } from "./routes";
import type { Route } from "./routes";

export interface RouterValue {
  path: string;
  route: Route;
  navigate: (to: string) => void;
}

const RouterContext = createContext<RouterValue | null>(null);

/** `pathOverride` lets tests inject the initial path; the app passes it only until the URL changes. */
export function RouterProvider({ children, pathOverride }: { children: ReactNode; pathOverride?: string }) {
  const current = usePath();
  const path = pathOverride ?? current;
  const route = useMemo(() => parseRoute(path), [path]);
  const navigate = useCallback((to: string) => pushUrl(to), []);
  const value = useMemo(() => ({ path, route, navigate }), [path, route, navigate]);
  return <RouterContext.Provider value={value}>{children}</RouterContext.Provider>;
}

/** Router state, or null when rendered outside a `RouterProvider`. */
export function useRouter(): RouterValue | null {
  return useContext(RouterContext);
}

export const incidentPath = (id: string): string => `/incidents/${encodeURIComponent(id)}`;

type LinkProps = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & { to: string };

export function Link({ to, onClick, children, ...rest }: LinkProps) {
  const router = useRouter();
  const handle = (e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e);
    if (!router || e.defaultPrevented) return;
    // Leave modified clicks, non-left buttons and new-tab targets to the browser.
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (rest.target && rest.target !== "_self") return;
    e.preventDefault();
    router.navigate(to);
  };
  return (
    <a {...rest} href={to} onClick={handle}>
      {children}
    </a>
  );
}
