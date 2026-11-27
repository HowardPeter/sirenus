/**
 * `/incidents` and `/incidents/:id` (control-room-ux design "Routes and the Incident tab"; requirements
 * 8.1 to 8.8, 9.x). On `/incidents` it shows the first-ranked Open_Incident and replaces the URL with its
 * id, also when one appears while the empty screen is shown. With none open, the header-card state comes
 * from the same helper as the Status_Line, so the two cannot disagree (P2, P5).
 */
import { useEffect } from "react";
import { incidentPath } from "../../app/router";
import { replaceUrl } from "../../app/history";
import { useLiveState } from "../../app/live-state";
import { rankedOpenIncidents, statusLineState } from "../../state/status-line";
import { IncidentScreen, type EmptyKind } from "./IncidentScreen";

export interface IncidentRouteProps {
  /** Id of `/incidents/:id`; undefined for `/incidents`. */
  readonly incidentId?: string;
  readonly navigate: (to: string) => void;
  readonly tierWaitSeconds?: Readonly<Record<1 | 2, number>>;
}

export function IncidentRoute({ incidentId, navigate, tierWaitSeconds }: IncidentRouteProps) {
  const live = useLiveState();
  const ranked = rankedOpenIncidents(live.store, live.summaries);
  const first = incidentId === undefined ? ranked[0]?.id : undefined;

  // History replace, so Back does not loop. Runs for the path `/incidents` only (8.1, 8.3).
  useEffect(() => {
    if (first !== undefined) replaceUrl(incidentPath(first));
  }, [first]);

  const common = {
    displayState: live.displayState,
    onBack: () => navigate("/"),
    onReview: () => navigate("/review"),
    ...(tierWaitSeconds !== undefined ? { tierWaitSeconds } : {}),
  };
  const shown = incidentId ?? first;
  if (shown !== undefined) return <IncidentScreen incidentId={shown} listLoaded={live.store.listLoaded} {...common} />;

  const state = statusLineState({
    dataHeld: live.store.listLoaded,
    lastReadFailed: live.listError,
    socket: live.connection,
    openIncidents: [],
  });
  const emptyKind: EmptyKind =
    state.kind === "loading"
      ? "loading"
      : state.kind === "unknown-level"
        ? "error"
        : state.kind === "offline"
          ? "offline"
          : "none";
  return <IncidentScreen incidentId={undefined} emptyKind={emptyKind} onRetry={live.refresh} {...common} />;
}
