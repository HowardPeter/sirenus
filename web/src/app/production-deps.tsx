/**
 * Production wiring (spec control-room-ui-fix, design "Production wiring").
 * Builds the `AppDeps` for the real app; `main.tsx` only mounts it.
 */
import type { ReactNode } from "react";
import { createSession } from "../auth/session";
import { createLiveSource } from "../data/live";
import { createHeartbeatWorker } from "../light/light-sender";
import { InlineLight } from "../light/inline-light";
import { createBroadcastChannelPort } from "../light/broadcast-channel-port";
import { interimLightPorts } from "../light/interim-ports";
import type { LightPorts } from "../light/ports";
import { isVirtualLightEnabled } from "../light/virtual-flag";
import { createWindowPort } from "../light/window-port";
import { IncidentRoute } from "../screens/incident/IncidentRoute";
import { Overview } from "../screens/overview/Overview";
import { ReviewScreen } from "../screens/review/ReviewScreen";
import type { WebConfig } from "../config/load";
import type { AppDeps } from "./App";
import { incidentPath } from "./router";
import type { Route } from "./routes";

function renderScreen(route: Route, config: WebConfig, navigate: (to: string) => void): ReactNode {
  switch (route.kind) {
    case "incident":
    case "incidents":
      return (
        <IncidentRoute
          {...(route.kind === "incident" ? { incidentId: route.id } : {})}
          navigate={navigate}
          tierWaitSeconds={{ 1: config.tier1WaitSeconds, 2: config.tier2WaitSeconds }}
        />
      );
    case "review":
      return <ReviewScreen onSelect={(id) => navigate(incidentPath(id))} />;
    default:
      return (
        <Overview
          tierWaitSeconds={{ 1: config.tier1WaitSeconds, 2: config.tier2WaitSeconds }}
          onSelect={(id) => navigate(incidentPath(id))}
        />
      );
  }
}

/** `/light` without a session: the no-data dot (2.11). */
export function renderLightWindow(): ReactNode {
  return <InlineLight state="no-data" size={32} />;
}

/**
 * The single place the light ports are named (2.12). Flag on: real channel and window ports.
 * Flag off, or no BroadcastChannel in this browser: the never-throwing stand-ins (10.4, 10.5, 10.7).
 * `Light` stays the static inline dot in both cases.
 */
export function createProductionLightPorts(): LightPorts {
  if (!isVirtualLightEnabled() || typeof BroadcastChannel === "undefined") return interimLightPorts;
  return {
    channel: createBroadcastChannelPort(),
    window: createWindowPort(),
    Light: InlineLight,
  };
}

export const productionDeps: AppDeps = {
  createSession,
  createDataSource: (config, session) => createLiveSource({ config, session }),
  lightPorts: createProductionLightPorts(),
  createWorker: createHeartbeatWorker,
  renderScreen,
  renderLightWindow,
};
