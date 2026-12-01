// Light_Flag read: the single place that knows whether the Light_Window page was built.
// `web/vite.config.ts` and `web/vitest.config.ts` define the constant at build time from
// the existence of `web/virtual/beacon/index.html`. No fetch, no manifest, no runtime discovery.

declare const __SIRENUS_VIRTUAL_LIGHT__: boolean;

/** Fixed path of the Light_Window page; it is not looked up at run time. */
export const LIGHT_URL = "/virtual/beacon/index.html";

/** True when the Light_Window page is part of this build. Tests stub this one function. */
export function isVirtualLightEnabled(): boolean {
  return typeof __SIRENUS_VIRTUAL_LIGHT__ !== "undefined" && __SIRENUS_VIRTUAL_LIGHT__ === true;
}
