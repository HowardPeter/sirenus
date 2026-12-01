/**
 * Start_Dialog (control-room-drill design "Drill_Control, Start_Dialog, Running_Popover";
 * requirements 4.2 to 4.7, 5.1 to 5.8, 10.1 to 10.4, 13.5). Presentation only: state, the scenario
 * cache and the start request come from the drill state provider.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useMediaQuery } from "@mantine/hooks";
import { Alert, Anchor, Button, Divider, Group, Modal, Radio, Skeleton, Stack, Text } from "@mantine/core";
import { formatDuration, formatTime } from "../format";
import { drillText, callNotice, labels } from "../text/ui-text";
import { fill, isSettlingRun, settleReadyAt } from "../state/drill-cadence";
import type { DrillErrorKind } from "../data/drill-source";
import { isPhoneAvailable } from "../virtual-phone/availability";
import { createPhoneWindowPort, PHONE_URL } from "../virtual-phone/window-port";
import { drillAlertProps } from "./drill-alert";
import { useDrillInitialOpen, useDrillState } from "./drill-state";

export interface StartDialogProps {
  readonly opened: boolean;
  readonly onClose: () => void;
  /** The Shell's `isDemoUser`; the Shell passes it on (task 4.4). Absent means no shared-demo line (4.6). */
  readonly isDemoUser?: boolean;
}

/** `2019-07-02` as `02/07/2019`; anything else as sent. */
function dmy(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : iso;
}

/** Alert text of a failed start: the text of a known refusal code, else the generic one (5.4 to 5.7). */
function failureText(kind: DrillErrorKind): string {
  return kind === "busy" || kind === "alarm_active" || kind === "daily_limit"
    ? drillText.startRefusals[kind]
    : drillText.startFailed;
}

export function StartDialog({ opened, onClose, isDemoUser = false }: StartDialogProps) {
  const drill = useDrillState();
  const narrow = useMediaQuery("(max-width: 767px)", false, { getInitialValueInEffect: false }) ?? false;
  const { ensureScenarios, retryScenarios, scenarios, scenarioState, run, callMode } = drill;
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined);
  const [starting, setStarting] = useState(false);
  const [alertText, setAlertText] = useState<string | undefined>(undefined);
  // "started": popup blocked, drill running, Start stays disabled. "failed": popup blocked and the start
  // failed too; the notice still shows (virtual-phone 1.6) and Start stays enabled for a retry.
  const [phoneBlocked, setPhoneBlocked] = useState<"none" | "started" | "failed">("none");
  const phonePort = useMemo(() => createPhoneWindowPort(), []);
  const phoneOn = isPhoneAvailable(drill.operatorAudioUrl);
  const aliveRef = useRef(true);
  const autoStart = useDrillInitialOpen()?.autoStart === true; // fixture mode only
  const autoStarted = useRef(false);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  // Opening the dialog loads the scenarios once (4.1); a fresh open shows no old alert.
  useEffect(() => {
    if (opened) {
      setAlertText(undefined);
      setPhoneBlocked("none");
      ensureScenarios();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened]);

  const ordered = scenarios ? [...scenarios].sort((a, b) => a.order - b.order) : [];
  const selected = ordered.find((s) => s.id === selectedId) ?? ordered[0];
  const loading = scenarioState.status === "loading" || scenarioState.status === "idle";
  const settling = isSettlingRun(run);
  const readyAt = settling ? settleReadyAt(run) : undefined;
  const canStart = selected !== undefined && !starting && !settling && phoneBlocked !== "started";

  const onStart = async () => {
    // First statement of the click, so the browser counts the popup as a gesture (virtual-phone 1.1, 1.8).
    // Not Phone_Available: no open, the start behaves as before (10.8). A failed start keeps the window (1.9).
    const blocked = phoneOn && selected !== undefined && !starting ? phonePort.open().blocked : false;
    if (selected === undefined || starting || phoneBlocked === "started") return;
    setStarting(true);
    setAlertText(undefined);
    setPhoneBlocked("none");
    const r = await drill.start(selected.id);
    if (!aliveRef.current) return;
    setStarting(false);
    // Blocked popup: the dialog stays open so the notice with its link can be read (1.6); the start was sent (1.7)
    // and Start stays disabled so the notice cannot invite a second start.
    if (r.ok) {
      if (blocked) setPhoneBlocked("started");
      else onClose();
    } else {
      if (blocked) setPhoneBlocked("failed");
      if (r.error.kind !== "unauthorized") setAlertText(failureText(r.error.kind)); // unauthorized: the session notice says why
    }
  };

  useEffect(() => {
    if (opened && autoStart && canStart && !autoStarted.current) {
      autoStarted.current = true;
      void onStart();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened, autoStart, canStart]);

  const lastRun = run?.phase === "done" ? run : undefined;
  const lastTitle = lastRun ? ordered.find((s) => s.id === lastRun.scenarioId)?.title : undefined;
  const lastStarted = lastRun?.phaseStartedAt.warming;

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title={drillText.dialogTitle}
      transitionProps={{ duration: 0 }}
      data-testid="drill-start-dialog"
    >
      <Stack gap="sm">
        <Text size="sm">{drillText.intro}</Text>

        {loading && (
          <Stack gap="xs" data-testid="drill-scenarios-loading">
            <div className="cr-skeleton-row"><Skeleton height="0.5rem" width="60%" /></div>
            <div className="cr-skeleton-row"><Skeleton height="0.5rem" width="60%" /></div>
            <div className="cr-skeleton-row"><Skeleton height="0.5rem" width="60%" /></div>
          </Stack>
        )}

        {scenarioState.status === "error" && (
          <Alert color="red" data-testid="drill-scenarios-error">
            <Group justify="space-between" wrap="nowrap">
              <Text size="sm">{drillText.scenariosError}</Text>
              <Button size="xs" variant="default" onClick={retryScenarios} data-testid="drill-scenarios-retry">
                {labels.retry}
              </Button>
            </Group>
          </Alert>
        )}

        {scenarioState.status === "loaded" && ordered.length === 0 && (
          <Text size="sm" data-testid="drill-scenarios-empty">
            {drillText.scenariosEmpty}
          </Text>
        )}

        {selected !== undefined && (
          <>
            <Radio.Group value={selected.id} onChange={setSelectedId} aria-label={drillText.scenarioGroup}>
              <Stack gap="xs">
                {ordered.map((s) => (
                  <Radio.Card key={s.id} value={s.id} p="xs" radius="md" data-testid={`drill-scenario-${s.id}`}>
                    <Group wrap="nowrap" align="flex-start" gap="sm">
                      <Radio.Indicator />
                      <Stack gap={0}>
                        <Text size="sm" fw={700}>
                          {s.title}
                        </Text>
                        <Text size="xs" c="dimmed">
                          {fill(drillText.scenarioMeta, { company: s.postmortem.company, date: dmy(s.postmortem.date) })}
                        </Text>
                        <Text size="xs">{s.breaks}</Text>
                      </Stack>
                    </Group>
                  </Radio.Card>
                ))}
              </Stack>
            </Radio.Group>
            <Divider />
            <Stack gap="xs" data-testid="drill-scenario-detail">
              <Text size="sm">{selected.story}</Text>
              <Group justify="space-between" gap="xs">
                <Anchor href={selected.postmortem.url} target="_blank" rel="noopener noreferrer" size="sm">
                  {drillText.postmortemLink}
                </Anchor>
                <Text size="sm" c="dimmed" className="cr-figure">
                  {fill(drillText.maxDuration, { duration: formatDuration(selected.maxDurationSeconds) })}
                </Text>
              </Group>
            </Stack>
          </>
        )}

        <Alert {...drillAlertProps} color={callMode === "stub" ? "blue" : "yellow"} p="xs" data-testid="drill-call-notice">
          {callNotice(callMode)}
        </Alert>
        {isDemoUser && (
          <Alert {...drillAlertProps} color="gray" p="xs" data-testid="drill-shared-demo">
            {drillText.sharedDemoNotice}
          </Alert>
        )}

        {lastRun?.endReason !== undefined && lastStarted !== undefined && (
          <Text size="sm" c="dimmed" data-testid="drill-last-run">
            {fill(lastTitle !== undefined ? drillText.lastRun : drillText.lastRunNoTitle, {
              title: lastTitle ?? "",
              reason: drillText.endReasons[lastRun.endReason],
              time: formatTime(lastStarted),
            })}
          </Text>
        )}

        {settling && (
          <Alert {...drillAlertProps} color="gray" p="xs" data-testid="drill-settling-note">
            {fill(drillText.settlingNote, { time: readyAt === undefined ? "" : formatTime(readyAt) })}
          </Alert>
        )}
        {/* Narrow: the refusal alert and the buttons stay at the foot of the visible dialog while the rest scrolls. */}
        <Stack gap="sm" {...(narrow ? { pos: "sticky" as const, bottom: 0, bg: "var(--surface)", py: "xs" } : {})}>
        {alertText !== undefined && (
          <Alert {...drillAlertProps} color="red" data-refusal="" p="xs" data-testid="drill-start-alert">
            {alertText}
          </Alert>
        )}

        {phoneBlocked !== "none" && (
          <Alert {...drillAlertProps} color="yellow" p="xs" role="alert" data-testid="drill-phone-blocked">
            {phoneBlocked === "started" ? labels.phoneBlockedAfterStart : labels.phoneBlocked}{" "}
            <Anchor href={PHONE_URL} target="_blank" rel="noopener" size="sm">
              {labels.phoneBlockedLink}
            </Anchor>
          </Alert>
        )}

        <Group justify={narrow ? "stretch" : "flex-end"} wrap={narrow ? "wrap" : "nowrap"} gap="xs">
          {narrow && (
            <Button fullWidth onClick={() => void onStart()} disabled={!canStart} data-testid="drill-start-submit">
              {starting ? drillText.starting : drillText.startButton}
            </Button>
          )}
          <Button variant="default" fullWidth={narrow} onClick={onClose} data-testid="drill-start-cancel">
            {drillText.cancel}
          </Button>
          {!narrow && (
            <Button onClick={() => void onStart()} disabled={!canStart} data-testid="drill-start-submit">
              {starting ? drillText.starting : drillText.startButton}
            </Button>
          )}
        </Group>
        </Stack>
      </Stack>
    </Modal>
  );
}
