/**
 * Overview screen (control-room-ux 3.1 to 3.7, 4.1 to 4.6, 5.3). Reads only through the Data_Source via
 * `useOverviewData`. The inline light comes from the light slot in context; no Virtual_Light component is
 * imported (control-room-ui 13.2). The screen has no title of its own: the shell shows it on phones.
 */
import { Alert, Badge, Button, Group, Paper, SimpleGrid, Skeleton, Stack, Text, VisuallyHidden } from "@mantine/core";
import type { ReactNode } from "react";
import { useMediaQuery } from "@mantine/hooks";
import { useEffect, useState } from "react";
import { Link, incidentPath } from "../../app/router";
import { PHONE_QUERY } from "../../app/Shell";
import { CountdownFigure } from "../../components/CountdownFigure";
import { LevelBadge } from "../../components/LevelBadge";
import { formatDuration, formatTime } from "../../format";
import { currentLevel, displayState, type Level } from "../../light/display-state";
import { LightSlot } from "../../light/ports";
import { remainingSeconds } from "../../state/countdown";
import { levelOf, openLevels, timelineOf, type IncidentStoreState } from "../../state/incident-store";
import { fillTemplate, labels, overviewText } from "../../text/ui-text";
import { ClosedRow, ClosedTable, plainClick } from "../../components/ClosedRow";
import { useOverviewData, type IncidentMeta } from "./use-overview";

export interface OverviewProps {
  /** Tier_Wait seconds from config (2.3). */
  readonly tierWaitSeconds: Readonly<Record<1 | 2, number>>;
  /** Opens the Incident screen (13.6). */
  readonly onSelect: (incidentId: string) => void;
}

const INLINE_LIGHT_PX = 28;

function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

interface CardFacts {
  /** Latest `call_requested`, any state. */
  readonly call?: { seq: number; at: string; tier: 1 | 2; name: string; role: string };
  readonly acked?: { name: string; channel: string; at: string };
  /** The call is still waiting for an ack (13.4). */
  readonly waiting: boolean;
}

const str = (v: unknown): string => (typeof v === "string" || typeof v === "number" ? String(v) : "");

function cardFacts(store: IncidentStoreState, id: string): CardFacts {
  const events = timelineOf(store, id);
  let call: CardFacts["call"];
  let acked: CardFacts["acked"];
  for (const e of events) {
    if (e.type === "acked") acked = { name: str(e.name), channel: str(e.channel), at: e.at };
    if (e.type === "call_requested" && (e.tier === 1 || e.tier === 2)) {
      call = { seq: e.seq, at: e.at, tier: e.tier, name: str(e.name), role: str(e.role) };
    }
  }
  const callSeq = call?.seq;
  const lost = callSeq !== undefined && events.some((e) => e.type === "unacknowledged" && e.seq > callSeq);
  return {
    ...(call ? { call } : {}),
    ...(acked ? { acked } : {}),
    waiting: call !== undefined && acked === undefined && !lost,
  };
}

const levelBadge = (level: Level | undefined): string =>
  level === undefined ? overviewText.levelBadgeNone : `${labels.level} ${level} · ${labels.levelNames[level]}`;

interface CardProps {
  readonly id: string;
  readonly meta: IncidentMeta | undefined;
  readonly store: IncidentStoreState;
  readonly now: number;
  readonly offsetMs: number;
  readonly tierWaitSeconds: Readonly<Record<1 | 2, number>>;
  readonly full: boolean;
  /** Level 3: the inline light sits in the card (wireframe 2c). */
  readonly light?: ReactNode;
  readonly onSelect: (id: string) => void;
}

/** One Open_Incident as one link to the Incident screen, with no button inside (4.6). */
function IncidentCard(props: CardProps) {
  const { id, meta, store, now, offsetMs, tierWaitSeconds } = props;
  const facts = cardFacts(store, id);
  const openSeconds = meta ? (now + offsetMs - Date.parse(meta.occurredAt)) / 1000 : undefined;
  const ch = facts.acked?.channel;
  const channel = ch === "web" || ch === "phone" ? labels.channelNames[ch] : (ch ?? "");
  const level = levelOf(store, id);
  return (
    <Paper
      component={Link}
      to={incidentPath(id)}
      onClick={plainClick(() => props.onSelect(id))}
      withBorder
      p="lg"
      c="inherit"
      td="none"
      className="cr-incident-card"
      data-card-level={level === undefined ? "none" : String(level)}
      data-testid={`incident-card-${id}`}
    >
      <div className="cr-card-split">
        <Stack gap={6} className="cr-card-main">
          <Group gap="xs" wrap="wrap">
            {props.light}
            <LevelBadge level={level} text={levelBadge(level)} />
            {facts.acked === undefined && <Badge>{labels.notAcked}</Badge>}
          </Group>
          <Text fw={600} size={props.full ? "xl" : "lg"} mt={4}>
            {meta?.summary ?? id}
          </Text>
          {meta !== undefined && openSeconds !== undefined && Number.isFinite(openSeconds) && (
            <Text size="sm" c="dimmed" className="cr-figure">
              {fillTemplate(overviewText.opened, { time: formatTime(meta.occurredAt), duration: formatDuration(openSeconds) })}
            </Text>
          )}
          {facts.call !== undefined && (
            <Text size="sm" c="dimmed">
              {fillTemplate(overviewText.calling, {
                tier: String(facts.call.tier),
                name: facts.call.name,
                role: facts.call.role,
              })}
            </Text>
          )}
          {facts.acked !== undefined && (
            <Stack gap={2} data-testid={`acked-${id}`}>
              <Text size="sm">
                {fillTemplate(overviewText.ackedBy, {
                  name: facts.acked.name,
                  channel,
                  time: formatTime(facts.acked.at),
                })}
              </Text>
              <Text size="xs" c="dimmed">
                {overviewText.noCountdownAcked}
              </Text>
            </Stack>
          )}
        </Stack>
        {facts.waiting && facts.call !== undefined && (
          <div className="cr-card-aside">
            <CountdownFigure
              testId={`countdown-${id}`}
              tier={facts.call.tier}
              waitSeconds={tierWaitSeconds[facts.call.tier]}
              seconds={remainingSeconds({
                waitSeconds: tierWaitSeconds[facts.call.tier],
                callAt: facts.call.at,
                offsetMs,
                browserNowMs: now,
              })}
            />
          </div>
        )}
      </div>
      {props.full && (
        <Group justify="flex-end" mt="md">
          <Button component="span" variant="default" size="sm" className="cr-open-incident">
            {overviewText.openIncidentLink}
          </Button>
        </Group>
      )}
    </Paper>
  );
}

function Tile(props: { label: string; value: string; testId?: string; lead?: ReactNode; strong?: boolean; wide?: boolean }) {
  return (
    <Paper withBorder p="md" className={props.wide ? "cr-tile cr-tile-wide" : "cr-tile"}>
      <Group gap="md" wrap="nowrap">
        {props.lead}
        <Stack gap={4}>
          <Text size="sm" c="dimmed">
            {props.label}
          </Text>
          <Text
            fz="1.25rem"
            fw={600}
            lh={1.2}
            className="cr-figure"
            c={props.strong ? "var(--accent)" : undefined}
            {...(props.testId ? { "data-testid": props.testId } : {})}
          >
            {props.value}
          </Text>
        </Stack>
      </Group>
    </Paper>
  );
}

/** A card with a small title inside and either content or one centered, dimmed sentence (wireframe 2a). */
function SectionCard(props: { title: string; empty?: string; children?: ReactNode; testId?: string }) {
  return (
    <Paper withBorder p="lg" className="cr-section-card" {...(props.testId ? { "data-testid": props.testId } : {})}>
      <Text fw={600} size="md" mb="sm">
        {props.title}
      </Text>
      {props.empty !== undefined ? (
        <Text size="md" c="dimmed" ta="center" py="lg" className="cr-empty-sentence">
          {props.empty}
        </Text>
      ) : (
        props.children
      )}
    </Paper>
  );
}

export function Overview({ tierWaitSeconds, onSelect }: OverviewProps) {
  const data = useOverviewData();
  const now = useNow(1000);
  const phone = useMediaQuery(PHONE_QUERY, false, { getInitialValueInEffect: false }) ?? false;
  const { store, meta } = data;

  const levels = openLevels(store);
  const state = displayState({ listLoaded: store.listLoaded, socketUp: data.socketUp, openLevels: levels });
  const current = currentLevel(levels);
  const openCount = store.openIds.length;
  const heldFailedEmpty = data.failed && openCount === 0;
  const lost = data.dataHeld && current === 3;
  const quiet = data.dataHeld && !data.failed && data.socketUp && openCount === 0;
  const unacked = store.openIds.filter((id) => !cardFacts(store, id).acked).length;
  const levelValue = !data.socketUp
    ? overviewText.tileOffline
    : state === "no-data" || heldFailedEmpty || current === undefined
      ? labels.noData
      : `${labels.level} ${current} · ${labels.levelNames[current]}`;

  const closed = data.closed?.slice(0, 5);
  const firstLoad = data.loading && !data.dataHeld && !data.failed;

  return (
    <Stack gap="md" data-testid="overview-screen" aria-label={labels.overview}>
      {data.failed && (
        <Alert color="red" role="alert" data-testid="overview-error">
          <Group justify="space-between" wrap="nowrap" gap="sm">
            <Text size="md">{labels.loadError}</Text>
            <Button size="xs" variant="default" onClick={data.retry}>
              {labels.retry}
            </Button>
          </Group>
        </Alert>
      )}
      {data.incomplete && <Alert data-testid="incomplete-notice">{labels.listIncomplete}</Alert>}

      {firstLoad && (
        <Stack gap="xs" data-testid="overview-skeleton">
          <Skeleton height="4rem" />
          <Skeleton height="6rem" />
        </Stack>
      )}

      {data.dataHeld && quiet && (
        <Paper withBorder p="lg" data-testid="overview-health">
          <Group gap="md">
            <LightSlot state={state} size={INLINE_LIGHT_PX} />
            <Stack gap={2}>
              <Text fw={600} size="lg">
                {overviewText.quietTitle}
              </Text>
              <Text size="sm" c="dimmed">
                {overviewText.quietSub}
              </Text>
            </Stack>
          </Group>
        </Paper>
      )}

      {data.dataHeld && !quiet && !lost && (
        <SimpleGrid cols={{ base: 2, sm: 3 }} spacing={phone ? "xs" : "md"} data-testid="overview-health">
          <Tile
            wide
            label={labels.currentLevel}
            value={levelValue}
            testId="current-level"
            lead={<LightSlot state={state} size={INLINE_LIGHT_PX} />}
          />
          <Tile label={overviewText.tileOpen} value={String(openCount)} />
          <Tile label={overviewText.tileNotAcked} value={String(unacked)} strong={unacked > 0} />
        </SimpleGrid>
      )}

      {/* Level 3: the level is on the full-width card (wireframe 2c); kept here for assistive tech. */}
      {data.dataHeld && lost && (
        <VisuallyHidden data-testid="overview-health">
          <span data-testid="current-level">{levelValue}</span>
        </VisuallyHidden>
      )}

      {data.dataHeld && openCount === 0 && (
        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
          <SectionCard title={labels.openIncidents} empty={overviewText.emptyOpen} />
          {closedSection()}
        </SimpleGrid>
      )}

      {data.dataHeld && openCount > 0 && (
        <Stack gap="md">
          {(
            <Stack gap="sm" data-testid="open-list">
              {store.openIds.map((id) => (
                <IncidentCard
                  key={id}
                  id={id}
                  meta={meta[id]}
                  store={store}
                  now={now}
                  offsetMs={data.offsetMs}
                  tierWaitSeconds={tierWaitSeconds}
                  full={lost}
                  {...(lost ? { light: <LightSlot state={state} size={INLINE_LIGHT_PX} /> } : {})}
                  onSelect={onSelect}
                />
              ))}
            </Stack>
          )}
        </Stack>
      )}

      {!lost && !(data.dataHeld && openCount === 0) && (data.dataHeld || closed !== undefined) && closedSection()}
    </Stack>
  );

  function closedSection() {
    return closed === undefined ? (
      <SectionCard title={overviewText.recentlyClosed}>
        <Skeleton height="3rem" />
      </SectionCard>
    ) : closed.length === 0 ? (
      <SectionCard title={overviewText.recentlyClosed} empty={labels.noClosedIncidents} />
    ) : (
      <SectionCard title={overviewText.recentlyClosed}>
        {phone ? (
          <Stack gap={0} data-testid="closed-list" className="cr-closed-cards">
            {closed.map((item) => (
              <ClosedRow key={item.incidentId} item={item} presentation="card" columns="overview" onSelect={onSelect} />
            ))}
          </Stack>
        ) : (
          <ClosedTable items={closed} onSelect={onSelect} />
        )}
      </SectionCard>
    );
  }
}
