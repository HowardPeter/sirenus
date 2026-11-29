/**
 * Result_Popover (control-room-drill requirements 13.1, 15.3 to 15.5, 19.3 to 19.7).
 * Shows the latest `done` Run: title link, ✕, phase rows, the "Ended · {reason}" row, the text of its
 * End_Reason (and `failure`), the Review link for `ended` and Start drill. It renders only the
 * trigger when the latest Run is not `done`. Dismissal and opening are decided by the caller.
 */
import type { ReactNode } from "react";
import { Alert, Anchor, Button, CloseButton, Group, Popover, Stack, Text } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { formatTime } from "../format";
import { fill, isSettlingRun, phaseRows, resultText, settleReadyAt } from "../state/drill-cadence";
import { drillText } from "../text/ui-text";
import { useDrillState } from "./drill-state";
import { Link } from "./router";

export interface ResultPopoverProps {
  readonly opened: boolean;
  readonly onClose: () => void;
  /** ✕: the caller records the run id as dismissed for the tab session (15.2, 15.3). */
  readonly onDismiss: (runId: string) => void;
  /** Start drill: the caller opens the Start_Dialog and closes this popover (15.5). */
  readonly onStartDrill: () => void;
  /** The Drill_Control button the popover hangs under. */
  readonly children: ReactNode;
}

export function ResultPopover({ opened, onClose, onDismiss, onStartDrill, children }: ResultPopoverProps) {
  const narrow = useMediaQuery("(max-width: 767px)", false, { getInitialValueInEffect: false }) ?? false;
  const { run, scenarios } = useDrillState();

  if (run === undefined || run.phase !== "done") return <>{children}</>;

  const scenario = scenarios?.find((s) => s.id === run.scenarioId);
  const endReason = run.endReason;
  const reasonLabel = endReason === undefined ? undefined : drillText.endReasons[endReason];
  const result = endReason === undefined ? undefined : resultText(endReason, run.failure);
  const doneAt = run.phaseStartedAt.done;
  const settling = isSettlingRun(run);
  const readyAt = settling ? settleReadyAt(run) : undefined;

  return (
    <Popover
      opened={opened}
      onChange={(next) => {
        if (!next) onClose();
      }}
      position="bottom-end"
      width={narrow ? "calc(100vw - 1rem)" : 380}
      shadow="md"
      withinPortal
      transitionProps={{ duration: 0 }}
    >
      <Popover.Target>{children}</Popover.Target>
      <Popover.Dropdown data-testid="result-popover">
        <Stack gap="sm">
          <Group justify="space-between" wrap="nowrap" align="flex-start">
            <Group gap="xs" data-testid="result-title">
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
                  {fill(drillText.resultChipNoTitle, { reason: reasonLabel ?? "" }).replace(/ · $/, "")}
                </Text>
              )}
            </Group>
            <CloseButton
              aria-label={drillText.resultClose}
              onClick={() => onDismiss(run.runId)}
              data-testid="result-dismiss"
            />
          </Group>

          <Stack gap="xs" data-testid="phase-rows">
            {phaseRows(run).map((row) => (
              <Group key={row.phase} justify="space-between" data-testid={`phase-row-${row.phase}`} data-state={row.state}>
                <Text size="sm">{row.name}</Text>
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
            {reasonLabel !== undefined && (
              <Group justify="space-between" data-testid="phase-row-ended">
                <Text size="sm" fw={700} c={endReason === "failed" ? "red" : undefined}>
                  {fill(drillText.resultEndedRow, { reason: reasonLabel })}
                </Text>
                {doneAt !== undefined && (
                  <Text size="sm" className="cr-figure" ff="monospace">
                    {formatTime(doneAt)}
                  </Text>
                )}
              </Group>
            )}
          </Stack>

          {result !== undefined &&
            (result.color === undefined ? (
              <Stack gap="xs">
                <Text size="sm" data-testid="result-text">
                  {result.text}
                </Text>
                <Anchor component={Link} to="/review" size="sm" underline="always" data-testid="result-review-link">
                  {drillText.resultReviewLink}
                </Anchor>
              </Stack>
            ) : (
              <Alert color={result.color} p="xs" data-testid="result-alert" data-color={result.color}>
                <Text size="sm" data-testid="result-text">
                  {result.text}
                </Text>
              </Alert>
            ))}

          {settling && (
            <Text size="sm" c="dimmed" data-testid="result-settling-note">
              {fill(drillText.settlingNote, { time: readyAt === undefined ? "" : formatTime(readyAt) })}
            </Text>
          )}
          <Group justify="flex-end">
            <Button onClick={onStartDrill} disabled={settling} data-testid="result-start-drill">
              {drillText.startButton}
            </Button>
          </Group>
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}
