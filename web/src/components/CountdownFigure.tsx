/**
 * Countdown_Figure (control-room-ux design "Overview"; requirements 4.2 to 4.4): a large `mm:ss` value
 * with its meaning and a static bar. The value is the clamped output of `state/countdown.ts`, so it is
 * never negative. At zero it reads "Waiting for escalation".
 */
import { Progress, Stack, Text } from "@mantine/core";
import { formatDuration } from "../format";
import { overviewText } from "../text/ui-text";

export interface CountdownFigureProps {
  /** Seconds remaining, from `remainingSeconds`. Negative values are shown as zero. */
  readonly seconds: number;
  readonly tier: 1 | 2;
  /** Tier_Wait in seconds, for the bar. */
  readonly waitSeconds: number;
  readonly testId?: string;
}

export function CountdownFigure({ seconds, tier, waitSeconds, testId }: CountdownFigureProps) {
  const left = Math.max(0, Math.ceil(Number.isFinite(seconds) ? seconds : 0));
  const sentence =
    left === 0 ? overviewText.waitingForEscalation : tier === 1 ? overviewText.untilTier2 : overviewText.untilWaitEnds;
  const percent = waitSeconds > 0 ? Math.min(100, (left / waitSeconds) * 100) : 0;
  return (
    <Stack gap="xs" className="cr-countdown" data-testid={testId ?? "countdown-figure"}>
      <Stack gap={4}>
        <Text component="span" className="cr-countdown-value" data-testid="countdown-value">
          {formatDuration(left)}
        </Text>
        <Text size="sm" c="dimmed" data-testid="countdown-sentence">
          {sentence}
        </Text>
      </Stack>
      <Progress value={percent} size="sm" className="cr-countdown-bar" aria-hidden />
    </Stack>
  );
}
