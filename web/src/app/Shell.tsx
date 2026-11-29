/**
 * App shell (control-room-ux design "Shell: Sidebar, Rail, Tab_Bar, Top_Bar"; requirements 1.1 to 1.7,
 * 5.1, 5.2; control-room-ui 12.1 to 12.3, 16.1, 20.4, 20.5). Sets `data-level` on the root and picks one
 * presentation of the one navigation model: Sidebar, Rail (Level 3, 768 px and wider) or Tab_Bar
 * (under 768 px). Screens go in `children`. It reads the Socket state from the Data_Source and the light
 * window from the light-window port; it imports no Virtual_Light component.
 */
import { useState, useSyncExternalStore, type ReactNode } from "react";
import { Alert, Button, Group, Modal, Text, Title } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import "../styles/levels.css";
import "../styles/shell.css";
import { useDataSource } from "../data/data-source";
import type { Level } from "../light/display-state";
import { useLightWindow } from "../light/ports";
import type { SessionStatus } from "../auth/session";
import { demoDialog, labels } from "../text/ui-text";
import { DrillControl } from "./DrillControl";
import { useOptionalDrillState } from "./drill-state";
import { DrillNotice } from "./DrillNotice";
import { ErrorBoundary } from "./ErrorBoundary";
import { usePath } from "./history";
import {
  navKeyOf,
  navModel,
  pageTitleOf,
  Rail,
  Sidebar,
  TabBar,
  TopBar,
  UserAvatarButton,
  UserMenu,
  type SystemFacts,
} from "./ShellParts";

export const DEMO_DIALOG_KEY = "sirenus.demoDialogSeen";

/** Under this width the shell shows the Tab_Bar and the compact Top_Bar (5.2). */
export const PHONE_QUERY = "(max-width: 767px)";

export interface ShellProps extends SystemFacts {
  /** Current Level 0 to 3 (13.1); the shell keeps whatever it is given while offline. */
  readonly level: Level;
  readonly sessionStatus: SessionStatus;
  readonly isDemoUser: boolean;
  /** Starts sign-in on the user's choice (1.7). */
  readonly onSignIn: () => void;
  /** Ends the session through the session object (1.3). */
  readonly onSignOut?: () => void;
  /** Read-only name from the session (1.2). */
  readonly displayName?: string;
  /** Count of Open_Incidents for the Incident badge (1.1). */
  readonly openCount?: number;
  /** Status_Line text from the helper in `src/state/status-line.ts`; the Top_Bar only renders it. */
  readonly statusText?: string;
  /** Browser ms of the last successful read or push. */
  readonly updatedAt?: number;
  readonly children?: ReactNode;
}

function readSeen(): boolean {
  try {
    return window.sessionStorage.getItem(DEMO_DIALOG_KEY) === "1";
  } catch {
    return false;
  }
}

function writeSeen(): void {
  try {
    window.sessionStorage.setItem(DEMO_DIALOG_KEY, "1");
  } catch {
    // Storage blocked: the dialog may show again on reload; harmless.
  }
}

export function Shell(props: ShellProps) {
  const source = useDataSource();
  const lightWindow = useLightWindow();
  const drill = useOptionalDrillState(); // undefined without a provider: Drill_Off
  const path = usePath();
  const connection = useSyncExternalStore(
    (listener) => source.subscribeConnection(listener),
    () => source.getConnectionStatus(),
  );
  const phone = useMediaQuery(PHONE_QUERY, false, { getInitialValueInEffect: false }) ?? false;
  const [popupBlocked, setPopupBlocked] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(() => props.isDemoUser && !readSeen());

  const mode = phone ? "phone" : props.level === 3 ? "rail" : "sidebar";
  const active = navKeyOf(path);
  const items = navModel(props.openCount ?? 0);
  const displayName = props.displayName ?? labels.signedInFallback;
  const onSignOut = props.onSignOut ?? (() => undefined);

  const openLight = () => {
    const result = lightWindow.open();
    setPopupBlocked(result.blocked);
  };
  const light = { available: lightWindow.available, onOpen: openLight };

  const confirmDialog = () => {
    writeSeen();
    setDialogOpen(false);
  };

  return (
    <div className="cr-root cr-shell" data-level={props.level} data-shell={mode}>
      {mode === "sidebar" && (
        <Sidebar
          items={items}
          active={active}
          system={{
            ...(props.tierWaitSeconds ? { tierWaitSeconds: props.tierWaitSeconds } : {}),
            ...(props.region ? { region: props.region } : {}),
          }}
          light={light}
          displayName={displayName}
          isDemoUser={props.isDemoUser}
          onSignOut={onSignOut}
        />
      )}
      {mode === "rail" && (
        <Rail items={items} active={active} light={light} displayName={displayName} onSignOut={onSignOut} />
      )}

      <div className="cr-column">
        <TopBar
          phone={phone}
          connection={connection}
          statusText={props.statusText ?? ""}
          updatedAt={props.updatedAt}
          pageTitle={pageTitleOf(active)}
          drillSlot={drill?.on ? <DrillControl isDemoUser={props.isDemoUser} /> : undefined}
          avatar={
            phone ? (
              <UserMenu
                displayName={displayName}
                onSignOut={onSignOut}
                phone={{ isDemoUser: props.isDemoUser, lightAvailable: lightWindow.available, onOpenLight: openLight }}
              >
                <UserAvatarButton displayName={displayName} />
              </UserMenu>
            ) : undefined
          }
        />

        {/* Phone: the notice sits in flow under the Top_Bar so it never covers the drill chip (14.8). */}
        {phone && drill?.on === true && <DrillNotice visible={drill.noticeVisible} onClose={drill.closeNotice} />}

        {popupBlocked && (
          <Alert role="alert" color="yellow" withCloseButton onClose={() => setPopupBlocked(false)}>
            {labels.popupBlocked}
          </Alert>
        )}
        {props.sessionStatus === "renewal_failed" && (
          <Alert role="status" color="yellow">
            <Group justify="space-between">
              <Text>{labels.signInNeeded}</Text>
              <Button size="xs" variant="default" onClick={props.onSignIn}>
                {labels.signIn}
              </Button>
            </Group>
          </Alert>
        )}

        <main className="cr-main">
          {/* The Incident screen has its breadcrumb instead of a title on desktop (wireframe 2d). */}
          {!phone && active !== "incident" && (
            <Title order={1} size="h2" mb="lg" data-testid="page-title">
              {pageTitleOf(active)}
            </Title>
          )}
          <ErrorBoundary resetKey={path}>{props.children}</ErrorBoundary>
        </main>
      </div>

      {mode === "phone" && <TabBar items={items} active={active} />}

      {/* Shell slot, never inside a screen; only while Drill_On (3.1, 14.7). */}
      {!phone && drill?.on === true && <DrillNotice visible={drill.noticeVisible} onClose={drill.closeNotice} />}

      <Modal
        opened={dialogOpen}
        onClose={confirmDialog}
        title={demoDialog.title}
        closeOnClickOutside={false}
        closeOnEscape={false}
        withCloseButton={false}
        transitionProps={{ duration: 0 }}
      >
        <Text>{demoDialog.body}</Text>
        <Group justify="flex-end" mt="md">
          <Button onClick={confirmDialog}>{demoDialog.confirm}</Button>
        </Group>
      </Modal>
    </div>
  );
}
