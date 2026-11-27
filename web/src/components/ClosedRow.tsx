/**
 * One closed incident, as a table row or a row card from the same data (design "Overview",
 * "Review"; requirements 3.4, 3.5, 10.3). One row model means the layouts cannot show different
 * numbers. Table columns follow `columns`; the card shows When, Summary, "MTTA {t} · MTTR {t}"
 * and "Channel: {channel}" only. The summary is a link to the Incident screen.
 */
import type { MouseEvent } from "react";
import { Anchor, Card, Stack, Table, Text } from "@mantine/core";
import { Link, incidentPath } from "../app/router";
import type { ReviewItem } from "../data/data-source";
import { formatDuration, formatTime } from "../format";
import { fillTemplate, labels, overviewText } from "../text/ui-text";

export interface ClosedRowProps {
  readonly item: ReviewItem;
  readonly presentation: "table" | "card";
  /** Table columns: the Review screen shows Escalations, Tier and Drill; the Overview shows Level. */
  readonly columns?: "review" | "overview";
  readonly onSelect?: (incidentId: string) => void;
}

function mtta(item: ReviewItem): string {
  return item.mttaSeconds === undefined ? labels.noAck : formatDuration(item.mttaSeconds);
}
function mttr(item: ReviewItem): string {
  return item.mttrSeconds === undefined ? labels.dash : formatDuration(item.mttrSeconds);
}
function channel(item: ReviewItem): string {
  return item.channel === undefined ? labels.dash : labels.channelNames[item.channel];
}
function levelText(item: ReviewItem): string {
  return item.level === undefined ? labels.dash : `${item.level} · ${labels.levelNames[item.level]}`;
}

/** Plain left click goes through `onSelect`; modified clicks stay with the browser. */
export function plainClick(onSelect: () => void) {
  return (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    onSelect();
  };
}

function SummaryLink({ item, onSelect }: Pick<ClosedRowProps, "item" | "onSelect">) {
  const select = plainClick(() => onSelect?.(item.incidentId));
  return (
    <Anchor
      component={Link}
      to={incidentPath(item.incidentId)}
      size="sm"
      c="var(--text)"
      underline="hover"
      fw={500}
      data-testid="closed-summary"
      onClick={(e: MouseEvent<HTMLAnchorElement>) => {
        e.stopPropagation(); // the row's own click must not select twice
        if (onSelect) select(e);
      }}
    >
      {item.summary}
    </Anchor>
  );
}

export function ClosedRow({ item, presentation, columns = "review", onSelect }: ClosedRowProps) {
  const testId = `closed-row-${item.incidentId}`;
  const open = () => onSelect?.(item.incidentId);
  const when = formatTime(item.occurredAt);
  if (presentation === "card") {
    return (
      <Card padding="sm" radius={0} className="cr-closed-card" data-testid={testId} onClick={open}>
        <Stack gap={2}>
          <Text size="xs" c="dimmed" className="cr-figure" data-testid="when">
            {when}
          </Text>
          <SummaryLink item={item} onSelect={onSelect} />
          <Text size="sm" className="cr-figure" data-testid="metrics">
            {fillTemplate(labels.mttaMttr, { mtta: mtta(item), mttr: mttr(item) })}
          </Text>
          <Text size="sm" c="dimmed" data-testid="channel-line">
            {fillTemplate(labels.channelLine, { channel: channel(item) })}
          </Text>
        </Stack>
      </Card>
    );
  }
  return (
    <Table.Tr data-testid={testId} onClick={open} className="cr-row-link">
      <Table.Td className="cr-figure cr-mono" data-testid="when">
        {when}
      </Table.Td>
      <Table.Td>
        <SummaryLink item={item} onSelect={onSelect} />
      </Table.Td>
      {columns === "overview" && <Table.Td data-testid="closed-level">{levelText(item)}</Table.Td>}
      <Table.Td ta="right" className="cr-figure cr-mono" data-testid="mtta">
        {mtta(item)}
      </Table.Td>
      <Table.Td ta="right" className="cr-figure cr-mono" data-testid="mttr">
        {mttr(item)}
      </Table.Td>
      {columns === "review" && (
        <Table.Td ta="right" className="cr-figure" data-testid="escalations">
          {item.escalations}
        </Table.Td>
      )}
      <Table.Td data-testid="channel">{channel(item)}</Table.Td>
      {columns === "review" && (
        <>
          <Table.Td data-testid="tier">{item.tier === undefined ? labels.dash : item.tier}</Table.Td>
          <Table.Td data-testid="drill-label-cell" />
        </>
      )}
    </Table.Tr>
  );
}

/** The Overview's "Recently closed" table (3.4). */
export function ClosedTable(props: {
  readonly items: readonly ReviewItem[];
  readonly onSelect: (incidentId: string) => void;
}) {
  return (
    <Table stickyHeader verticalSpacing="sm" className="cr-table" data-testid="closed-list">
      <Table.Thead>
        <Table.Tr>
          <Table.Th>{overviewText.closedColumn}</Table.Th>
          <Table.Th>{labels.summary}</Table.Th>
          <Table.Th>{labels.level}</Table.Th>
          <Table.Th ta="right">{labels.mtta}</Table.Th>
          <Table.Th ta="right">{labels.mttr}</Table.Th>
          <Table.Th>{labels.channel}</Table.Th>
        </Table.Tr>
      </Table.Thead>
      <Table.Tbody>
        {props.items.map((item) => (
          <ClosedRow key={item.incidentId} item={item} presentation="table" columns="overview" onSelect={props.onSelect} />
        ))}
      </Table.Tbody>
    </Table>
  );
}
