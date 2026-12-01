/**
 * App root (task 11.2). Order: read `/config.json` first and stop at the one error screen when it
 * is missing or invalid (2.1, 2.2); `/light` renders outside the route guard; otherwise start the
 * session, guard the route, and mount the light slot provider next to the Data_Source provider.
 * Dependencies are injected so tests use the fixture source and the fake light ports.
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { MantineProvider } from "@mantine/core";
import "@mantine/core/styles.css";
import "../styles/levels.css";
import { cssVariablesResolver, theme } from "../styles/theme";
import { loadConfig as defaultLoadConfig, type ConfigState, type WebConfig } from "../config/load";
import { createSession as defaultCreateSession, DEMO_GROUP, guardDecision, type Session } from "../auth/session";
import type { DataSource } from "../data/data-source";
import type { LightPorts } from "../light/ports";
import type { HeartbeatWorkerFactory } from "../light/light-sender";
import { focusedIncident, rankedOpenIncidents, statusLineState, statusLineText } from "../state/status-line";
import { ConfigErrorScreen } from "./ConfigErrorScreen";
import { Providers } from "./Providers";
import { LiveStateProvider, useLiveState } from "./live-state";
import { DrillInitialOpenContext, DrillStateProvider, type DrillInitialOpen, type DrillStateProviderProps } from "./drill-state";
import { PhoneRelayHost } from "../virtual-phone/RelayHost";
import { Shell } from "./Shell";
import { SignInRequiredScreen } from "./SignInRequiredScreen";
import { RouterProvider, useRouter } from "./router";
import { getPath, pushUrl, usePath } from "./history";
import { parseRoute, type Route } from "./routes";

export interface AppDeps {
  readonly loadConfig?: () => Promise<ConfigState>;
  readonly createSession?: (config: WebConfig) => Session;
  /** The live Data_Source in production; the session stays inside it (18.3). */
  readonly createDataSource: (config: WebConfig, session: Session) => DataSource;
  /** Real ports come from spec `virtual-light`; tests pass the fakes. */
  readonly lightPorts: LightPorts;
  readonly createWorker?: HeartbeatWorkerFactory;
  /** Renders the Light_Window page at `/light` (spec `virtual-light`). */
  readonly renderLightWindow?: () => ReactNode;
  /** The screens inside the shell (tasks 11.3 to 11.5). */
  readonly renderScreen?: (route: Route, config: WebConfig, navigate: (to: string) => void) => ReactNode;
  readonly pathname?: string;
  /** Fixture mode only: scripted discovery and source, and the surface to open on load. Never set live. */
  readonly drill?: Pick<DrillStateProviderProps, "loadConfig" | "createSource"> & {
    readonly initialOpen?: DrillInitialOpen;
  };
}

function useSessionState(session: Session) {
  return useSyncExternalStore(
    (l) => session.subscribe(l),
    () => session.getState(),
  );
}

function ShellWithLevel(props: {
  session: Session;
  config: WebConfig;
  drill?: AppDeps["drill"];
  focusId?: string;
  children?: ReactNode;
}) {
  const live = useLiveState();
  const sessionState = useSessionState(props.session);
  // The Top_Bar text comes from the pure helper of task 7 (`src/state/status-line.ts`).
  // On the Incident screen the line shows that incident's own latest event (2.4).
  const statusText = statusLineText(
    statusLineState({
      dataHeld: live.store.listLoaded,
      lastReadFailed: live.listError,
      socket: live.connection,
      openIncidents: rankedOpenIncidents(live.store, live.summaries),
      ...(props.focusId !== undefined ? { focus: focusedIncident(live.store, live.summaries, props.focusId) } : {}),
    }),
  );
  // The drill state sits inside the live state provider and uses its Data_Source event stream.
  return (
    <DrillInitialOpenContext.Provider value={props.drill?.initialOpen}>
    <DrillStateProvider
      session={props.session}
      {...(props.drill?.loadConfig ? { loadConfig: props.drill.loadConfig } : {})}
      {...(props.drill?.createSource ? { createSource: props.drill.createSource } : {})}
    >
    <PhoneRelayHost session={props.session} />
    <Shell
      level={live.level}
      sessionStatus={sessionState.status}
      isDemoUser={sessionState.groups.includes(DEMO_GROUP)}
      onSignIn={() => void props.session.signIn()}
      onSignOut={() => void props.session.signOut()}
      displayName={props.session.getDisplayName()}
      openCount={live.store.openIds.length}
      statusText={statusText}
      updatedAt={live.updatedAt}
      tierWaitSeconds={{ 1: props.config.tier1WaitSeconds, 2: props.config.tier2WaitSeconds }}
      region={props.config.region}
    >
      {props.children}
    </Shell>
    </DrillStateProvider>
    </DrillInitialOpenContext.Provider>
  );
}

function GuardedApp(props: { config: WebConfig; deps: AppDeps; path: string }) {
  const { config, deps, path } = props;
  const makeSession = deps.createSession ?? defaultCreateSession;
  const session = useMemo(() => makeSession(config), [config, makeSession]);
  const sessionState = useSessionState(session);
  const router = useRouter();
  const navigate = router?.navigate ?? pushUrl;
  const route = router?.route ?? parseRoute(path);
  useEffect(() => {
    void session.start();
    return () => session.dispose();
  }, [session]);

  const decision = guardDecision(path, sessionState.status);
  useEffect(() => {
    if (decision === "sign_in") void session.signIn();
  }, [decision, session]);

  // Created the first time the route renders and kept across a failed renewal, so data stays (1.7).
  const sourceRef = useRef<{ session: Session; source: DataSource } | undefined>(undefined);
  if (decision === "render" && route.kind !== "callback" && sourceRef.current?.session !== session) {
    sourceRef.current = { session, source: deps.createDataSource(config, session) };
  }
  const dataSource = sourceRef.current?.session === session ? sourceRef.current.source : undefined;

  if (decision === "sign_in_required") {
    return (
      <SignInRequiredScreen onSignIn={() => void session.signIn()} />
    );
  }
  // `/callback` shows nothing but the session start (2.6).
  if (route.kind === "callback") return null;
  if (decision !== "render" || dataSource === undefined) return null;
  return (
    <Providers dataSource={dataSource} lightPorts={deps.lightPorts}>
      <LiveStateProvider {...(deps.createWorker ? { createWorker: deps.createWorker } : {})}>
        <ShellWithLevel session={session} config={config} {...(deps.drill ? { drill: deps.drill } : {})} {...(route.kind === "incident" ? { focusId: route.id } : {})}>{deps.renderScreen?.(route, config, navigate)}</ShellWithLevel>
      </LiveStateProvider>
    </Providers>
  );
}

export function App(props: { deps: AppDeps }) {
  const { deps } = props;
  const current = usePath();
  // `deps.pathname` is only the initial path (tests): it holds until the address bar changes.
  const initialUrl = useRef(getPath());
  const path = deps.pathname !== undefined && current === initialUrl.current ? deps.pathname : current;
  const [config, setConfig] = useState<ConfigState | undefined>(undefined);
  const load = deps.loadConfig ?? defaultLoadConfig;

  useEffect(() => {
    let alive = true;
    void load().then((c) => {
      if (alive) setConfig(c);
    });
    return () => {
      alive = false;
    };
  }, [load]);

  // `/light` is the Light_Window: outside the guard, no session (design "Auth").
  const unguarded = guardDecision(path, "signed_out") === "render";

  let body: ReactNode = null;
  if (config?.status === "error") body = <ConfigErrorScreen />;
  else if (config?.status === "ready") {
    body = unguarded ? (deps.renderLightWindow?.() ?? null) : (
      <RouterProvider pathOverride={path}>
        <GuardedApp config={config.config} deps={deps} path={path} />
      </RouterProvider>
    );
  }
  return (
    <MantineProvider theme={theme} cssVariablesResolver={cssVariablesResolver} forceColorScheme="dark">
      {body}
    </MantineProvider>
  );
}
