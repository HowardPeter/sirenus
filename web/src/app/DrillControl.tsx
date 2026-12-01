/**
 * Drill_Control of the Top_Bar (design "Drill_Control, Start_Dialog, Running_Popover").
 * Start drill button without an Active_Run, running chip with a static dot with one, Result_Chip for a
 * finished Run under 10 minutes old. Dialog and popovers keep separate open state (13.3, 13.4).
 * Own 1 s clock: runs only while an Active_Run exists or the Result_Chip shows (3.9, 15.1).
 * The Shell fills this slot only when Drill_On holds (3.1).
 */
import { Button, Text } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { useEffect, useMemo, useRef, useState } from "react";
import { drillChip, fill, isActiveRun, resultReasonLabel, showResultChip } from "../state/drill-cadence";
import { isVirtualLightEnabled } from "../light/virtual-flag";
import { useOptionalLightWindow } from "../light/ports";
import { drillText } from "../text/ui-text";
import { useDrillInitialOpen, useDrillState, useDrillStep } from "./drill-state";
import { ResultPopover } from "./ResultPopover";
import { RunningPopover } from "./RunningPopover";
import { StartDialog } from "./StartDialog";

/** Same value as `PHONE_QUERY` in Shell.tsx; kept local so the Shell can import this file. */
const NARROW_QUERY = "(max-width: 767px)";

function useNow(intervalMs: number, enabled: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs, enabled]);
  return now;
}

export interface DrillControlProps {
  readonly isDemoUser?: boolean;
  /** Receives the Light_Window open result so the Shell can show its notice (7.5); absent: result unused. */
  readonly onLightOpen?: (result: { readonly opened: boolean; readonly blocked: boolean }) => void;
}

export function DrillControl({ isDemoUser = false, onLightOpen }: DrillControlProps = {}) {
  const lightWindow = useOptionalLightWindow();
  const drill = useDrillState();
  const { run, scenarios, ensureScenarios, dismissedRunIds, dismissResult, setDialogOpen: reportDialogOpen } = drill;
  const { incident } = useDrillStep();
  const initial = useDrillInitialOpen(); // fixture mode only; undefined in the live app
  const narrow = useMediaQuery(NARROW_QUERY, false, { getInitialValueInEffect: false }) ?? false;
  const active = isActiveRun(run);
  const [clockOn, setClockOn] = useState(active);
  const now = useNow(1000, clockOn);
  const resultShown = showResultChip({ run, nowMs: now, dismissedRunIds });
  const needClock = active || resultShown;
  useEffect(() => {
    setClockOn(needClock);
  }, [needClock]);

  const [dialogOpen, setDialogOpenState] = useState(initial?.surface === "dialog");
  const [popoverOpen, setPopoverOpen] = useState(initial?.surface === "popover");
  const [resultOpen, setResultOpen] = useState(false);
  const refreshed = useRef(false);
  useEffect(() => {
    if (initial?.refreshOnce === true && drill.lastReadAt !== undefined && !refreshed.current) {
      refreshed.current = true;
      drill.refresh();
    }
  }, [initial, drill]);

  const setDialogOpen = (open: boolean) => {
    setDialogOpenState(open);
    reportDialogOpen(open);
  };
  // Tell the drill state about a dialog that starts open (fixture mode) and clear it on unmount.
  useEffect(() => {
    reportDialogOpen(dialogOpen);
    return () => reportDialogOpen(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The Result_Popover opens when the drill state asks for it (15.6); it never opens over the dialog.
  const lastRequest = useRef(drill.resultPopoverRequest);
  useEffect(() => {
    if (drill.resultPopoverRequest === lastRequest.current) return;
    lastRequest.current = drill.resultPopoverRequest;
    if (resultShown && !dialogOpen) setResultOpen(true);
  }, [drill.resultPopoverRequest, resultShown, dialogOpen]);
  useEffect(() => {
    if (!resultShown) setResultOpen(false);
  }, [resultShown]);
  // Fixture mode only: open the Result_Popover once, when the finished Run first shows.
  const resultOnLoad = initial?.surface === "result";
  const resultOpened = useRef(false);
  useEffect(() => {
    if (!resultOnLoad || resultOpened.current || !resultShown || dialogOpen) return;
    resultOpened.current = true;
    setResultOpen(true);
  }, [resultOnLoad, resultShown, dialogOpen]);
  // Fixture mode only: `initialOpen.surface === "popover"` also opens the Result_Popover once, when a result shows.
  const initialResultOpened = useRef(false);
  useEffect(() => {
    if (initial?.surface !== "popover" || initialResultOpened.current || !resultShown || dialogOpen) return;
    initialResultOpened.current = true;
    setResultOpen(true);
  }, [initial, resultShown, dialogOpen]);

  const chip = useMemo(
    () => drillChip({ run, scenarios, nowMs: now, narrow, incidents: incident === undefined ? [] : [incident] }),
    [run, scenarios, now, narrow, incident],
  );

  const openDialog = () => {
    // First statement of the click: the browser counts a popup only inside the gesture (7.1, 7.3).
    // Flag off: no open (10.4). The window stays open if the drill start later fails (7.5).
    if (lightWindow !== undefined && isVirtualLightEnabled()) onLightOpen?.(lightWindow.open());
    ensureScenarios(); // 4.1
    setResultOpen(false);
    setDialogOpen(true);
  };

  let control;
  if (active) {
    control = (
      <RunningPopover opened={popoverOpen} onClose={() => setPopoverOpen(false)}>
        <Button
          variant={chip.filled ? "filled" : "light"}
          size="compact-sm"
          color="indigo"
          data-testid="drill-control-running"
          data-filled={chip.filled ? "true" : "false"}
          aria-haspopup="dialog"
          aria-expanded={popoverOpen}
          leftSection={
            <Text span aria-hidden="true" inherit>
              ●
            </Text>
          }
          rightSection={
            <Text span aria-hidden="true" inherit>
              ▾
            </Text>
          }
          onClick={() => setPopoverOpen((open) => !open)}
        >
          <Text span inherit className="cr-figure" data-testid="drill-control-label">
            {chip.text}
          </Text>
        </Button>
      </RunningPopover>
    );
  } else if (resultShown && run !== undefined && run.endReason !== undefined) {
    const { label, red } = resultReasonLabel(run.endReason);
    const title = scenarios?.find((s) => s.id === run.scenarioId)?.title;
    const template = narrow
      ? drillText.resultChipShort
      : title === undefined
        ? drillText.resultChipNoTitle
        : drillText.resultChip;
    // Split at the reason so "Failed" can be red while the rest keeps the default colour (19.1, 19.2).
    const [before = "", after = ""] = fill(template, { title: title ?? "", reason: "\u0000" }).split("\u0000");
    control = (
      <ResultPopover
        opened={resultOpen}
        onClose={() => setResultOpen(false)}
        onDismiss={(runId) => {
          dismissResult(runId);
          setResultOpen(false);
        }}
        onStartDrill={openDialog}
      >
        <Button
          variant="default"
          size="compact-sm"
          className="cr-result-chip"
          data-testid="drill-control-result"
          aria-haspopup="dialog"
          aria-expanded={resultOpen}
          rightSection={
            <Text span aria-hidden="true" inherit>
              ▾
            </Text>
          }
          onClick={() => setResultOpen((open) => !open)}
        >
          <Text span inherit data-testid="drill-control-label">
            {before}
            <Text span inherit c={red ? "red" : undefined} data-testid="drill-result-reason">
              {label}
            </Text>
            {after}
          </Text>
        </Button>
      </ResultPopover>
    );
  } else {
    control = (
      <Button variant="default" size="compact-sm" data-testid="drill-control-start" onClick={openDialog}>
        {chip.text}
      </Button>
    );
  }

  return (
    <>
      {control}
      {/* An open dialog stays open when a read finds an Active_Run (13.5). */}
      <StartDialog opened={dialogOpen} onClose={() => setDialogOpen(false)} isDemoUser={isDemoUser} />
    </>
  );
}

export default DrillControl;
