// Phone_Available: the Phone_Flag is on (build-time constant from the existence of
// `web/virtual/phone/index.html`) and the Drill_Config carries a valid Audio_Url (virtual-phone 2.1, 2.2).
// No fetch, no runtime discovery of the page.

declare const __SIRENUS_VIRTUAL_PHONE__: boolean;

/** True when the Phone_Window page is part of this build. Tests stub this one function. */
export function isVirtualPhoneEnabled(): boolean {
  return typeof __SIRENUS_VIRTUAL_PHONE__ !== "undefined" && __SIRENUS_VIRTUAL_PHONE__ === true;
}

/** The relay needs a Web Lock and a BroadcastChannel; without them a phone could never get a call. */
function hasRelayApis(): boolean {
  return typeof navigator !== "undefined" && !!navigator.locks && typeof BroadcastChannel !== "undefined";
}

/** Flag on, a valid https Audio_Url (the config parser already drops invalid ones) and the relay APIs. */
export function isPhoneAvailable(operatorAudioUrl: string | undefined): boolean {
  return (
    isVirtualPhoneEnabled() &&
    typeof operatorAudioUrl === "string" &&
    operatorAudioUrl.length > 0 &&
    hasRelayApis()
  );
}
