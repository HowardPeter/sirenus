/**
 * Production wiring of the Phone_Relay (virtual-phone 10.8, 10.10). Mounts under the live state and
 * the drill state. Only when Phone_Available does it create the relay; otherwise it takes no lock,
 * opens no channel and starts no worker. Events come from the Data_Source the shell already uses
 * (`subscribeEvents`), so there is no second Socket.
 */
import { useEffect, useRef } from "react";
import type { Session } from "../auth/session";
import { useDataSource, type TimelineEvent } from "../data/data-source";
import { useLiveState } from "../app/live-state";
import { useOptionalDrillState } from "../app/drill-state";
import { timelineOf } from "../state/incident-store";
import { isPhoneAvailable } from "./availability";
import { createPhoneRelay } from "./relay";

export function PhoneRelayHost(props: { readonly session: Pick<Session, "getAccessToken"> }) {
  const source = useDataSource();
  const live = useLiveState();
  const audioUrl = useOptionalDrillState()?.operatorAudioUrl;
  const available = isPhoneAvailable(audioUrl);

  // The relay reads the timelines the live state holds, at the time a `hello` arrives.
  const liveRef = useRef(live);
  liveRef.current = live;
  const sessionRef = useRef(props.session);
  sessionRef.current = props.session;

  useEffect(() => {
    if (!available || audioUrl === undefined || typeof navigator === "undefined" || !navigator.locks) {
      return undefined;
    }
    const relay = createPhoneRelay({
      source,
      audioUrl,
      getAccessToken: () => sessionRef.current.getAccessToken(),
      getOpenTimelines: () => {
        const { store } = liveRef.current;
        return store.openIds.map((id) => timelineOf(store, id) as unknown as readonly TimelineEvent[]);
      },
    });
    relay.start();
    return () => relay.stop();
  }, [available, audioUrl, source]);

  return null;
}
