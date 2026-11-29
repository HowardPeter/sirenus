/**
 * Running_Popover (control-room-drill requirements 6, 7, 10.6, 10.7, 13.1 to 13.3).
 * Shows the Active_Run: scenario header, three phase rows, "Ends by", the phase note, End fault
 * and the stale line. It closes itself when no Active_Run exists (13.3). No motion, no incident link.
 */
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Alert, Anchor, Button, Group, Popover, Stack, Text } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { formatTime } from "../format";
import { fill, endFaultView, isActiveRun, phaseRows } from "../state/drill-cadence";
import { drillText } from "../text/ui-text";
import { drillAlertProps } from "./drill-alert";
import { useDrillInitialOpen, useDrillState, useDrillStep } from "./drill-state";

export interface RunningPopoverProps {
  readonly opened: boolean;
  readonly onClose: () => void;
  /** The Drill_Control button the popover hangs under. */
  readonly children: ReactNode;
}

/** Body text for the phases without a Step_List (6.4, 6.6); `injecting` shows the Step_List (6.5, 16.1). */
const phaseNotes = {
  warming: drillText.warmingNote,
  recovering: drillText.recoveringNote,
} as const;

interface StepRow {
  readonly key: string;
  readonly text: string;
  readonly state: "done" | "current" | "later";
  readonly time?: string;
}

function stepRows(step: ReturnType<typeof useDrillStep>["step"]): readonly StepRow[] {
  const cur = step.currentStep;
  const state = (n: 1 | 2 | 3, done: boolean): StepRow["state"] => (done ? "done" : cur === n ? "current" : "later");
  return [
    {
      key: "1",
      text: step.step1Done ? drillText.steps.alarmDone : drillText.steps.alarmWaiting,
      state: state(1, step.step1Done),
      ...(step.step1Done && step.openedAt !== undefined ? { time: step.openedAt } : {}),
    },
    {
      key: "2",
      text: step.step2Done
        ? fill(drillText.steps.ackDone, { channel: step.ackChannel ?? "" }).replace(" ()", "")
        : drillText.steps.ackWaiting,
      state: state(2, step.step2Done),
      ...(step.step2Done && step.ackedAt !== undefined ? { time: step.ackedAt } : {}),
    },
    { key: "3", text: drillText.steps.fix, state: state(3, false) },
  ];
}

export function RunningPopover({ opened, onClose, children }: RunningPopoverProps) {
  const narrow = useMediaQuery("(max-width: 767px)", false, { getInitialValueInEffect: false }) ?? false;
  const drill = useDrillState();
  const { run, scenarios, stale, lastReadAt } = drill;
  const [ending, setEnding] = useState(false);
  const [endError, setEndError] = useState(false);
  const { step } = useDrillStep();

  // Auto-open when the drill state counts up `runningPopoverRequest` (16.8); closes with the Run (13.3).
  const [autoOpen, setAutoOpen] = useState(false);
  const lastRequest = useRef(drill.runningPopoverRequest);
  useEffect(() => {
    if (drill.runningPopoverRequest !== lastRequest.current) {
      lastRequest.current = drill.runningPopoverRequest;
      setAutoOpen(true);
    }
  }, [drill.runningPopoverRequest]);
  const active = isActiveRun(run);
  useEffect(() => {
    if (!active) setAutoOpen(false);
  }, [active]);
  // Any change of the parent's open state takes over, so the chip toggle can still close an auto-opened popover.
  useEffect(() => {
    setAutoOpen(false);
  }, [opened]);
  const isOpen = opened || autoOpen;

  const autoEnd = useDrillInitialOpen()?.autoEnd === true; // fixture mode only
  const autoEnded = useRef(false);
  const endable = isOpen && isActiveRun(run) && endFaultView(run) === "button";
  useEffect(() => {
    if (autoEnd && endable && !autoEnded.current) {
      autoEnded.current = true;
      void onEnd();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoEnd, endable]);

  if (!isActiveRun(run)) return <>{children}</>; // closes with the Run (13.3)

  const scenario = scenarios?.find((s) => s.id === run.scenarioId);
  const view = endFaultView(run);

  async function onEnd() {
    if (!isActiveRun(run)) return;
    setEnding(true);
    setEndError(false);
    const result = await drill.end(run.runId);
    setEnding(false);
    // `unauthorized`: the session already shows its notice, so no drill alert (design "Wire layer").
    if (!result.ok && result.error.kind !== "unauthorized") setEndError(true);
  }

  return (
    <Popover
      opened={isOpen}
      onChange={(next) => {
        if (!next) {
          setAutoOpen(false);
          onClose();
        }
      }}
      position="bottom-end"
      width={narrow ? "calc(100vw - 1rem)" : 380}
      shadow="md"
      withinPortal
      transitionProps={{ duration: 0 }}
    >
      <Popover.Target>{children}</Popover.Target>
      <Popover.Dropdown data-testid="running-popover">
        <Stack gap="sm">
          <Group gap="xs" data-testid="running-title">
            {scenario !== undefined ? (
              <>
                <Text size="sm" fw={700}>
                  {scenario.title}
                </Text>
                <Anchor href={scenario.postmortem.url} target="_blank" rel="noreferrer noopener" size="sm" underline="always">
                  {`${scenario.postmortem.company} ${scenario.postmortem.date.slice(0, 4)} ↗`}
                </Anchor>
              </>
            ) : (
              <Text size="sm" fw={700}>
                {drillText.runningTitle}
              </Text>
            )}
          </Group>

          <Stack gap="xs" data-testid="phase-rows">
            {phaseRows(run).map((row) => (
              <Group key={row.phase} justify="space-between" data-testid={`phase-row-${row.phase}`} data-state={row.state}>
                <Text size="sm" fw={row.state === "current" ? 700 : 400} c={row.state === "later" ? "dimmed" : undefined}>
                  {row.state === "current" ? "● " : ""}
                  {row.name}
                </Text>
                {row.startedAt !== undefined ? (
                  <Text size="sm" className="cr-figure" ff="monospace">
                    <span aria-hidden="true">✓ </span>
                    {formatTime(row.startedAt)}
                  </Text>
                ) : (
                  <Text size="sm" c="dimmed">
                    {row.text}
                  </Text>
                )}
              </Group>
            ))}
          </Stack>

          <Text size="sm" c="dimmed" data-testid="ends-by">
            {fill(drillText.endsBy, { time: formatTime(run.latestFaultEnd) })}
          </Text>

          {run.phase === "injecting" && view === "button" && (
            <Stack gap={4} data-testid="step-list">
              {stepRows(step).map((row) => (
                <Group key={row.key} justify="space-between" wrap="nowrap" data-testid={`step-${row.key}`} data-state={row.state}>
                  <Text size="sm" fw={row.state === "current" ? 700 : 400} c={row.state === "later" ? "dimmed" : undefined}>
                    {row.state === "current" ? "● " : row.state === "done" ? "✓ " : ""}
                    {`${row.key} ${row.text}`}
                  </Text>
                  {row.time !== undefined && (
                    <Text size="sm" className="cr-figure" ff="monospace">
                      {formatTime(row.time)}
                    </Text>
                  )}
                </Group>
              ))}
            </Stack>
          )}
          {run.phase !== "injecting" && view !== "ending" && (
            <Text size="sm" data-testid="phase-note">
              {phaseNotes[run.phase]}
            </Text>
          )}

          {stale && (
            <Alert color="gray" data-testid="stale-line">
              <Group justify="space-between">
                <Text size="sm">
                  {fill(drillText.statusStale, {
                    time: lastReadAt === undefined ? drillText.phaseLater : formatTime(lastReadAt),
                  })}
                </Text>
                <Button size="compact-sm" variant="default" onClick={drill.refresh} data-testid="stale-retry">
                  {drillText.retry}
                </Button>
              </Group>
            </Alert>
          )}

          {endError && (
            <Alert {...drillAlertProps} color="red" data-refusal="" p="xs" data-testid="end-error">
              {drillText.endFailed}
            </Alert>
          )}

          {view === "button" && (
            <Stack gap="xs">
              <Group justify="flex-end">
                <Button onClick={() => void onEnd()} disabled={ending} data-testid="end-fault">
                  {ending ? drillText.ending : drillText.endFault}
                </Button>
              </Group>
              <Text size="xs" c="dimmed" data-testid="end-fault-note">
                {drillText.endFaultNote}
              </Text>
            </Stack>
          )}
          {view === "ending" && (
            <Text size="sm" data-testid="ending-line">
              {drillText.endingFault}
            </Text>
          )}
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}
