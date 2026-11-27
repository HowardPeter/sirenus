/**
 * The four states of a data region (ui.md "States"; requirement 11.1): Skeleton while the
 * first read runs, one empty sentence, an Alert with Retry on error, and the data. Data
 * already shown stays under the Alert when a later read fails.
 */
import { Alert, Button, Skeleton, Stack, Text } from "@mantine/core";
import type { ReactNode } from "react";
import { labels } from "../text/ui-text";

export interface RegionProps {
  /** No data held yet and a read is running. */
  readonly loading: boolean;
  /** The latest read failed. */
  readonly error: boolean;
  /** Data is held and there is nothing to show. */
  readonly empty: boolean;
  /** The one sentence for the empty state. */
  readonly emptyText: string;
  /** Alert text; defaults to the generic load error. */
  readonly errorText?: string;
  readonly onRetry: () => void;
  /** Number of skeleton rows; default 3. */
  readonly skeletonRows?: number;
  readonly children: ReactNode;
}

export function Region(props: RegionProps) {
  const hasData = !props.loading && !props.empty;
  const rows = props.skeletonRows ?? 3;
  return (
    <Stack gap="sm" data-testid="region">
      {props.error && (
        <Alert color="red" data-testid="region-error">
          <Text size="sm">{props.errorText ?? labels.loadError}</Text>
          <Button size="xs" variant="default" mt="xs" onClick={props.onRetry} data-testid="region-retry">
            {labels.retry}
          </Button>
        </Alert>
      )}
      {!props.error && props.loading && (
        <Stack gap="xs" data-testid="region-skeleton">
          {Array.from({ length: rows }, (_, i) => (
            <Skeleton key={i} height="1.5rem" />
          ))}
        </Stack>
      )}
      {!props.error && !props.loading && props.empty && (
        <Text size="md" c="dimmed" ta="center" py="lg" data-testid="region-empty">
          {props.emptyText}
        </Text>
      )}
      {hasData && props.children}
    </Stack>
  );
}
