/**
 * Review screen (requirements 10.1 to 10.6). Reads only through the Data_Source.
 * Tiles with the averages, a sticky table (row cards under 768 px), "no ack" in place of a
 * missing MTTA, one empty Autopsy slot and one empty Drill column. The page title is shown
 * by the shell, not here.
 */
import { useCallback, useEffect, useState } from "react";
import { Alert, Paper, SimpleGrid, Stack, Table, Text } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { PHONE_QUERY } from "../../app/Shell";
import { ClosedRow } from "../../components/ClosedRow";
import { Region } from "../../components/Region";
import { useDataSource, type Review } from "../../data/data-source";
import { formatDuration } from "../../format";
import { labels } from "../../text/ui-text";

export interface ReviewScreenProps {
  /** Opens the Incident screen (10.5). */
  readonly onSelect?: (incidentId: string) => void;
}

function average(seconds: number | undefined): string {
  return seconds === undefined ? labels.dash : formatDuration(seconds);
}

function Tile(props: { label: string; value: string; testId: string }) {
  return (
    <Paper withBorder p="md" className="cr-tile">
      <Stack gap={4}>
        <Text size="sm" c="dimmed">
          {props.label}
        </Text>
        <Text fz="1.5rem" fw={500} lh={1.2} ff="monospace" className="cr-figure" data-testid={props.testId}>
          {props.value}
        </Text>
      </Stack>
    </Paper>
  );
}

export function ReviewScreen({ onSelect }: ReviewScreenProps = {}) {
  const source = useDataSource();
  const phone = useMediaQuery(PHONE_QUERY, false, { getInitialValueInEffect: false }) ?? false;
  const [review, setReview] = useState<Review | undefined>(undefined);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    const result = await source.getReview();
    if (result.ok) {
      setReview(result.value);
      setFailed(false);
    } else {
      // A failed read keeps the data already shown.
      setFailed(true);
    }
  }, [source]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <Stack gap="md" data-testid="review-screen">
      {review !== undefined && (
        <SimpleGrid cols={{ base: 3 }} spacing={phone ? "xs" : "md"} data-testid="review-averages">
          <Tile label={labels.avgMtta} value={average(review.averageMttaSeconds)} testId="avg-mtta" />
          <Tile label={labels.avgMttr} value={average(review.averageMttrSeconds)} testId="avg-mttr" />
          <Tile label={labels.closedIncidents} value={String(review.items.length)} testId="closed-count" />
        </SimpleGrid>
      )}
      <Paper withBorder p="lg" className="cr-section-card">
      <Text fw={600} size="md" mb="sm">
        {labels.closedIncidents}
      </Text>
      <Region
        loading={review === undefined && !failed}
        error={failed}
        empty={review !== undefined && review.items.length === 0}
        emptyText={labels.noClosedIncidents}
        onRetry={() => void load()}
      >
        {review !== undefined && (
          <>
            {review.incomplete === true && <Alert color="yellow">{labels.listIncomplete}</Alert>}
            {phone ? (
              <Stack gap={0} data-testid="review-list" className="cr-closed-cards">
                {review.items.map((item) => (
                  <ClosedRow key={item.incidentId} item={item} presentation="card" {...(onSelect ? { onSelect } : {})} />
                ))}
              </Stack>
            ) : (
              <Table stickyHeader verticalSpacing="sm" className="cr-table" data-testid="review-list">
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>{labels.when}</Table.Th>
                    <Table.Th>{labels.summary}</Table.Th>
                    <Table.Th ta="right">{labels.mtta}</Table.Th>
                    <Table.Th ta="right">{labels.mttr}</Table.Th>
                    <Table.Th ta="right">{labels.escalations}</Table.Th>
                    <Table.Th>{labels.channel}</Table.Th>
                    <Table.Th>{labels.tier}</Table.Th>
                    <Table.Th data-testid="drill-label-header">{labels.drillLabel}</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {review.items.map((item) => (
                    <ClosedRow key={item.incidentId} item={item} presentation="table" columns="review" {...(onSelect ? { onSelect } : {})} />
                  ))}
                </Table.Tbody>
              </Table>
            )}
          </>
        )}
      </Region>
      </Paper>
      {review !== undefined && <div data-testid="autopsy-slot" aria-label={labels.autopsy} />}
    </Stack>
  );
}
