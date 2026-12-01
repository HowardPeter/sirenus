/**
 * Incident screen (control-room-ux design "Incident screen"; requirements 5.5, 6.1 to 6.10, 7.1 to 7.4).
 * Reads and acks only through the Data_Source; takes the inline light only from the light slot.
 * No runbook, stop button or remediation link (14.8). The page title is rendered by the shell.
 * DOM order is the one-column order: header card with Acknowledge, Timeline, context.
 */
import { Alert, Anchor, Badge, Box, Button, Code, Group, Paper, Skeleton, Stack, Table, Text, Title } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { PHONE_QUERY } from "../../app/Shell";
import { CountdownFigure } from "../../components/CountdownFigure";
import { LevelBadge } from "../../components/LevelBadge";
import {
  useDataSource,
  type ContextReply,
  type IncidentSummary as DetailSummary,
  type TimelineEvent,
} from "../../data/data-source";
import type { PushedTimelineEvent } from "../../data/live/parse-message";
import { formatDuration, formatTime } from "../../format";
import { incidentDisplayState, type DisplayState } from "../../light/display-state";
import { LightSlot } from "../../light/ports";
import { showAckButton } from "../../state/ack-rule";
import { remainingSeconds, serverOffsetMs } from "../../state/countdown";
import { useResync } from "../../state/resync";
import {
  applyEvent,
  emptyStore,
  levelOf,
  mergeIncident,
  timelineOf,
  type IncidentStoreState,
} from "../../state/incident-store";
import { fillTemplate, incidentText, labels, overviewText, statusLine } from "../../text/ui-text";

const LIGHT_PX = 28;
const LOG_ROWS_SHOWN = 20;

type AckNotice =
  | { readonly kind: "already"; readonly time?: string }
  | { readonly kind: "not-waiting" }
  | { readonly kind: "error" };

export type EmptyKind = "none" | "loading" | "error" | "offline";
export interface IncidentScreenProps {
  /** `undefined` is the Empty_Incident_Screen: same layout, no incident (design "Routes and the Incident tab"). */
  readonly incidentId: string | undefined;
  /** Header-card state of the empty screen (8.4 to 8.7); ignored with an incident. */
  readonly emptyKind?: EmptyKind;
  /** Current Display_State for the inline light of an empty screen (9.3). */
  readonly displayState?: DisplayState;
  /** Retry of the open-list read, for the error state (8.6). */
  readonly onRetry?: () => void;
  /** Opens Incident review from the empty header card (8.4). */
  readonly onReview?: () => void;
  /** Opens the Overview from the breadcrumb. Without it the breadcrumb is plain text. */
  readonly onBack?: () => void;
  /**
   * True once the shell has loaded the open list (17.1). When absent, the screen
   * counts the list as loaded once its own incident read has succeeded.
   */
  readonly listLoaded?: boolean;
  /** Tier_Wait seconds from config. Without it no countdown is shown. */
  readonly tierWaitSeconds?: Readonly<Record<1 | 2, number>>;
}

const asPushed = (events: readonly TimelineEvent[]): readonly PushedTimelineEvent[] =>
  events as unknown as readonly PushedTimelineEvent[];

/** Latest `call_requested` while the incident waits for an ack, else undefined (13.4). */
function waitingCall(events: readonly TimelineEvent[]): { at: string; tier: 1 | 2 } | undefined {
  let call: { seq: number; at: string; tier: 1 | 2 } | undefined;
  for (const e of events) {
    if (e.type === "acked") return undefined;
    if (e.type === "call_requested") call = { seq: e.seq, at: e.at, tier: e.tier };
  }
  if (call === undefined) return undefined;
  const callSeq = call.seq;
  if (events.some((e) => e.type === "unacknowledged" && e.seq > callSeq)) return undefined;
  return { at: call.at, tier: call.tier };
}

function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

function SectionTitle(props: { readonly title: string; readonly badge?: string }) {
  return (
    <Group gap="xs">
      <Text component="h2" fw={600} size="md" m={0}>
        {props.title}
      </Text>
      {props.badge !== undefined && (
        <Badge data-testid="section-badge" role="status">
          {props.badge}
        </Badge>
      )}
    </Group>
  );
}

function Breadcrumb({ onBack }: { readonly onBack?: (() => void) | undefined }) {
  return (
    <Group gap="xs" data-testid="breadcrumb">
      {onBack !== undefined ? (
        <Anchor component="button" type="button" size="sm" onClick={onBack}>
          {labels.overview}
        </Anchor>
      ) : (
        <Text size="sm" c="dimmed">
          {labels.overview}
        </Text>
      )}
      <Text size="sm" c="dimmed" aria-hidden>
        /
      </Text>
      <Text size="sm">{labels.incident}</Text>
    </Group>
  );
}

interface EmptyProps {
  readonly kind: EmptyKind | "not-found";
  readonly displayState: DisplayState;
  readonly onBack?: (() => void) | undefined;
  readonly onRetry?: (() => void) | undefined;
  readonly onReview?: (() => void) | undefined;
}

/** Same layout as a real incident, each section in its empty state; no Ack, no countdown, no context request (9.1 to 9.3). */
function EmptyIncident({ kind, displayState, onBack, onRetry, onReview }: EmptyProps) {
  return (
    <Stack gap="md" component="main" className="cr-incident" aria-label={labels.incident} data-testid="empty-incident">
      <Breadcrumb onBack={onBack} />
      <Paper withBorder p="lg" component="header" className="cr-incident-header" data-testid="empty-header">
        <Group justify="space-between" align="center" wrap="wrap" gap="md">
        <Stack gap="xs" className="cr-grow">
          <Group gap="sm" wrap="nowrap" align="center">
            <span data-testid="incident-light">
              <LightSlot state={displayState} size={LIGHT_PX} />
            </span>
            <Text fw={600} size="lg" data-testid="empty-title">
              {kind === "not-found" ? incidentText.notFound : incidentText.noOpenTitle}
            </Text>
          </Group>
          {kind === "none" && (
            <Text size="sm" c="dimmed" data-testid="empty-sentence">
              {incidentText.noOpenSentence}
            </Text>
          )}
          {kind === "loading" && <Skeleton height="1.5rem" data-testid="header-skeleton" />}
          {kind === "error" && (
            <Alert color="red" role="alert" data-testid="empty-error">
              {labels.loadError}{" "}
              {onRetry !== undefined && (
                <Button size="xs" variant="light" onClick={onRetry}>
                  {labels.retry}
                </Button>
              )}
            </Alert>
          )}
          {kind === "offline" && (
            <Text size="sm" c="dimmed" role="status" data-testid="empty-offline">
              {labels.offlineNotice}
            </Text>
          )}
        </Stack>
          {(kind === "none" || kind === "not-found") && onReview !== undefined && (
            <Button variant="default" onClick={onReview}>
              {incidentText.goToReview}
            </Button>
          )}
        </Group>
      </Paper>
      <div className="cr-incident-cols">
        <Paper withBorder p="md" component="section" aria-label={labels.timeline}>
          <Stack gap="xs">
            <SectionTitle title={labels.timeline} />
            <Text size="md" c="dimmed" ta="center" py="lg" data-testid="empty-timeline">
              {incidentText.noEvents}
            </Text>
          </Stack>
        </Paper>
        <Paper withBorder p="md" component="section" aria-label={labels.context}>
          <Stack gap="xs" data-testid="context">
            <SectionTitle title={labels.context} />
            <Text size="md" c="dimmed" ta="center" py="lg" data-testid="context-placeholder">
              {incidentText.contextPlaceholder}
            </Text>
          </Stack>
        </Paper>
      </div>
    </Stack>
  );
}

export function IncidentScreen(props: IncidentScreenProps) {
  const { incidentId, onBack, onRetry, onReview } = props;
  if (incidentId === undefined) {
    return (
      <EmptyIncident
        kind={props.emptyKind ?? "none"}
        displayState={props.displayState ?? "no-data"}
        onBack={onBack}
        onRetry={onRetry}
        onReview={onReview}
      />
    );
  }
  return <LiveIncident {...props} incidentId={incidentId} />;
}

function LiveIncident({
  incidentId,
  onBack,
  listLoaded,
  tierWaitSeconds,
  displayState: currentDisplayState,
  onReview,
}: IncidentScreenProps & { readonly incidentId: string }) {
  const source = useDataSource();
  const phone = useMediaQuery(PHONE_QUERY, false, { getInitialValueInEffect: false }) ?? false;
  const connection = useSyncExternalStore(
    (notify) => source.subscribeConnection(notify),
    () => source.getConnectionStatus(),
  );

  const storeRef = useRef<IncidentStoreState>(emptyStore);
  const [store, setStore] = useState<IncidentStoreState>(emptyStore);
  const [detail, setDetail] = useState<DetailSummary | undefined>();
  const [offsetMs, setOffsetMs] = useState(0);
  const [loadFailed, setLoadFailed] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const [context, setContext] = useState<ContextReply | undefined>();
  const [contextFailed, setContextFailed] = useState(false);
  const [contextLoading, setContextLoading] = useState(false);
  const [showAllLogs, setShowAllLogs] = useState(false);
  const [notice, setNotice] = useState<AckNotice | undefined>();
  const [acking, setAcking] = useState(false);
  const alive = useRef(true);
  const now = useNow(1000);

  const commit = useCallback((next: IncidentStoreState) => {
    storeRef.current = next;
    setStore(next);
  }, []);

  /** Merge by `seq`, never replace (design "Realtime"). Returns the timeline read, if any. */
  const loadIncident = useCallback(async (): Promise<readonly TimelineEvent[] | undefined> => {
    const result = await source.getIncident(incidentId);
    if (!alive.current) return undefined;
    if (!result.ok) {
      if (result.error.kind === "not_found") setNotFound(true); // no load error (8.8)
      else setLoadFailed(true); // keeps the data already shown (10.7)
      return undefined;
    }
    const { incident, timeline, serverTime } = result.value;
    setLoadFailed(false);
    setNotFound(false);
    setDetail(incident);
    setOffsetMs(serverOffsetMs(serverTime, Date.now()));
    commit(
      mergeIncident(
        storeRef.current,
        {
          id: incident.incidentId,
          status: incident.status,
          ...(incident.lightLevel !== undefined ? { lightLevel: incident.lightLevel } : {}),
        },
        asPushed(timeline),
      ),
    );
    return timeline;
  }, [source, incidentId, commit]);

  const loadContext = useCallback(
    async (refresh: boolean) => {
      setContextLoading(true);
      const result = await source.getContext(incidentId, refresh ? { refresh: true } : undefined);
      if (!alive.current) return;
      setContextLoading(false);
      if (result.ok) {
        setContext(result.value);
        setContextFailed(false);
      } else {
        setContextFailed(true); // keeps the reply already shown (10.7)
      }
    },
    [source, incidentId],
  );

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // Open: one incident read and one context request (14.3).
  useEffect(() => {
    storeRef.current = emptyStore;
    setStore(emptyStore);
    setDetail(undefined);
    setContext(undefined);
    setShowAllLogs(false);
    setNotice(undefined);
    setNotFound(false);
    // Context is asked for only once the incident exists: an unknown id makes no context request (9.2).
    void loadIncident().then((timeline) => {
      if (timeline !== undefined && alive.current) void loadContext(false);
    });
  }, [incidentId, loadIncident, loadContext]);

  // Missed pushes must not freeze this screen. Context is not re-read.
  useResync(() => loadIncident());

  // Live events of this incident only (10.1, 10.2).
  useEffect(
    () =>
      source.subscribeEvents((event) => {
        if (event.incidentId !== incidentId) return;
        const { state, effects } = applyEvent(storeRef.current, event as unknown as PushedTimelineEvent);
        commit(state);
        if (effects.some((e) => e.kind === "refetch-incident")) void loadIncident();
      }),
    [source, incidentId, commit, loadIncident],
  );

  // Refetch on every (re)connect (10.3). Context is not requested again (14.3).
  useEffect(
    () =>
      source.subscribeConnection((status) => {
        if (status === "connected") void loadIncident();
      }),
    [source, loadIncident],
  );

  const events = timelineOf(store, incidentId);
  const record = store.incidents[incidentId];
  const status = record?.status ?? detail?.status;
  const level = levelOf(store, incidentId) ?? detail?.level;
  const lightState = incidentDisplayState(
    listLoaded ?? detail !== undefined,
    connection === "connected",
    levelOf(store, incidentId),
  );

  const ackedEvent = events.find((e) => e.type === "acked") as
    | { readonly at: string; readonly name?: string; readonly channel?: string }
    | undefined;
  const call = status === "open" ? waitingCall(events as unknown as readonly TimelineEvent[]) : undefined;
  const openSeconds = detail !== undefined ? (now + offsetMs - Date.parse(detail.occurredAt)) / 1000 : undefined;

  const onAck = async () => {
    setAcking(true);
    setNotice(undefined);
    const outcome = await source.ack({ incidentId });
    if (!alive.current) return;
    if (outcome.result === "error") {
      setAcking(false);
      setNotice({ kind: "error" });
      return;
    }
    const timeline = await loadIncident(); // the button follows the timeline (11.4)
    if (!alive.current) return;
    setAcking(false);
    if (outcome.result === "already_acked") {
      const acked = timeline?.find((e) => e.type === "acked");
      setNotice(acked !== undefined ? { kind: "already", time: formatTime(acked.at) } : { kind: "already" });
    } else if (outcome.result === "not_waiting") {
      setNotice({ kind: "not-waiting" });
    }
  };

  if (notFound) {
    return (
      <EmptyIncident
        kind="not-found"
        displayState={currentDisplayState ?? "no-data"}
        onBack={onBack}
        onReview={onReview}
      />
    );
  }
  const logs = context?.logs;
  const trail = context?.cloudtrail;
  const otherAccount = context?.skipped === "other_account";
  const logLines = logs === undefined ? [] : showAllLogs ? logs.lines : logs.lines.slice(0, LOG_ROWS_SHOWN);

  return (
    <Stack gap="md" component="main" className="cr-incident" aria-label={labels.incident}>
      <Breadcrumb onBack={onBack} />

      {loadFailed && (
        <Alert color="red" role="alert">
          {labels.loadError}{" "}
          <Button size="xs" variant="light" onClick={() => void loadIncident()}>
            {labels.retry}
          </Button>
        </Alert>
      )}

      {detail === undefined && !loadFailed && <Skeleton height="6rem" data-testid="header-skeleton" />}

      {detail !== undefined && (
        <Paper withBorder p="lg" component="header" className="cr-incident-header" data-card-level={level === undefined ? "none" : String(level)} data-testid="header-card">
          <Group justify="space-between" align="flex-start" wrap="wrap">
            <Stack gap="xs">
              <Group gap="sm" wrap="nowrap" align="center">
                <span data-testid="incident-light">
                  <LightSlot state={lightState} size={LIGHT_PX} />
                </span>
                <Text fw={600} fz="1.25rem" data-testid="incident-summary">
                  {detail.summary}
                </Text>
              </Group>
              <Group gap="xs">
                <LevelBadge
                  level={level}
                  testId="level-badge"
                  text={
                    level === undefined
                      ? labels.noData
                      : fillTemplate(incidentText.levelBadge, { level: String(level), name: labels.levelNames[level] })
                  }
                />
                <Badge data-testid="status-badge">{status === "closed" ? labels.statusClosed : labels.statusOpen}</Badge>
                {detail.source !== undefined && (
                  <Badge ff="monospace">
                    {detail.source.kind}
                  </Badge>
                )}
              </Group>
              <Text size="sm" c="dimmed" className="cr-figure" data-testid="opened-line">
                {status === "closed" || openSeconds === undefined || !Number.isFinite(openSeconds)
                  ? fillTemplate(incidentText.openedAt, { time: formatTime(detail.occurredAt) })
                  : fillTemplate(overviewText.opened, {
                      time: formatTime(detail.occurredAt),
                      duration: formatDuration(openSeconds),
                    })}
              </Text>
            </Stack>

            <Stack gap="xs" className="cr-ack-area" data-testid="ack-area">
              {status !== undefined && showAckButton(status, events) && (
                <Button size="md" fullWidth disabled={acking} onClick={() => void onAck()} className="cr-ack-button">
                  {acking ? incidentText.acking : labels.ackButton}
                </Button>
              )}
              {notice?.kind === "already" && (
                <Text size="sm" c="dimmed" role="status">
                  {notice.time === undefined
                    ? labels.alreadyAckedNoTime
                    : fillTemplate(labels.alreadyAckedAt, { time: notice.time })}
                </Text>
              )}
              {notice?.kind === "not-waiting" && (
                <Text size="sm" c="dimmed" role="status">
                  {labels.notWaiting}
                </Text>
              )}
              {notice?.kind === "error" && (
                <Alert color="red" role="alert">
                  {labels.loadError}
                </Alert>
              )}
              {ackedEvent !== undefined && (
                <Stack gap={0} data-testid="acked-line">
                  <Text size="sm">
                    {fillTemplate(overviewText.ackedBy, {
                      name: ackedEvent.name ?? "",
                      channel: labels.channelNames[ackedEvent.channel === "phone" ? "phone" : "web"],
                      time: formatTime(ackedEvent.at),
                    })}
                  </Text>
                  <Text size="xs" c="dimmed">
                    {overviewText.noCountdownAcked}
                  </Text>
                </Stack>
              )}
              {ackedEvent === undefined && call !== undefined && tierWaitSeconds !== undefined && (
                <CountdownFigure
                  testId="incident-countdown"
                  tier={call.tier}
                  waitSeconds={tierWaitSeconds[call.tier]}
                  seconds={remainingSeconds({
                    waitSeconds: tierWaitSeconds[call.tier],
                    callAt: call.at,
                    offsetMs,
                    browserNowMs: now,
                  })}
                />
              )}
            </Stack>
          </Group>
        </Paper>
      )}

      {detail?.details !== undefined && (
        <Paper withBorder p="md" className="cr-details" data-testid="details-card">
          <details open>
            <summary>{labels.details}</summary>
            <Code block mt="sm" className="cr-details-code" tabIndex={0} role="region" aria-label={labels.details}>
              {JSON.stringify(detail.details, null, 2)}
            </Code>
          </details>
        </Paper>
      )}

      <div className="cr-incident-cols">
        <Paper withBorder p="md" component="section" aria-label={labels.timeline}>
          <Stack gap="xs">
            <SectionTitle title={labels.timeline} />
            <Stack gap="xs" className="cr-timeline">
              {[...events].reverse().map((event, index) => (
                <div
                  key={event.seq}
                  className="cr-timeline-row"
                  data-latest={index === 0 ? "true" : "false"}
                  data-testid="timeline-row"
                >
                  <Text size="xs" c="dimmed" className="cr-figure" component="div">
                    <time dateTime={event.at}>{formatTime(event.at)}</time>
                  </Text>
                  <Text size="sm">{statusLine(event, { withTime: false })}</Text>
                </div>
              ))}
            </Stack>
          </Stack>
        </Paper>

        <Paper withBorder p="md" component="section" aria-label={labels.context}>
          <Stack gap="md" data-testid="context">
            <Group justify="space-between" wrap="wrap" gap="xs">
              <Text component="h2" fw={600} size="md" m={0}>
                {labels.context}
              </Text>
              <Group gap="xs">
                {context !== undefined && (
                  <Text size="sm" c="dimmed" className="cr-figure" data-testid="fetched-at">
                    {labels.fetchedAt} {formatTime(context.fetchedAt)}
                  </Text>
                )}
                <Button size="xs" variant="default" loading={contextLoading} onClick={() => void loadContext(true)}>
                  {labels.refresh}
                </Button>
              </Group>
            </Group>

          {context === undefined && !contextFailed && <Skeleton height="6rem" data-testid="context-skeleton" />}
          {contextFailed && (
            <Alert color="red" role="alert">
              {labels.loadError}{" "}
              <Button size="xs" variant="light" onClick={() => void loadContext(false)}>
                {labels.retry}
              </Button>
            </Alert>
          )}
          {otherAccount && (
            <Text size="sm" c="dimmed" data-testid="other-account">
              {labels.skippedOtherAccount}
            </Text>
          )}

          {!otherAccount && logs !== undefined && (
            <section data-testid="logs-section">
              <Stack gap="xs">
                <SectionTitle
                  title={labels.logs}
                  badge={
                    logs.status === "partial"
                      ? labels.sectionPartial
                      : logs.status === "error"
                        ? incidentText.badgeError
                        : undefined
                  }
                />
                {logs.status === "error" && (
                  <Text size="sm" role="alert">
                    {labels.sectionError}
                  </Text>
                )}
                {logLines.length > 0 && (
                  <div className="cr-log-block" tabIndex={0} role="region" aria-label={labels.logs}>
                    {logLines.map((line, i) => (
                      <div key={`${line.at}-${i}`} className="cr-log-line" data-testid="log-line">
                        <span className="cr-log-meta">
                          <time className="cr-figure">{formatTime(line.at)}</time> <span>{line.group}</span>
                        </span>
                        <span className="cr-log-message">{line.message}</span>
                      </div>
                    ))}
                  </div>
                )}
                {logs.lines.length > LOG_ROWS_SHOWN && !showAllLogs && (
                  <Button size="xs" variant="subtle" color="gray" px={0} onClick={() => setShowAllLogs(true)} className="cr-show-all">
                    {fillTemplate(incidentText.showAll, { n: String(logs.lines.length) })}
                  </Button>
                )}
              </Stack>
            </section>
          )}

          {!otherAccount && trail !== undefined && (
            <section data-testid="cloudtrail-section">
              <Stack gap="xs">
                <SectionTitle
                  title={labels.cloudtrail}
                  badge={
                    trail.status === "throttled"
                      ? labels.sectionThrottled
                      : trail.status === "error"
                        ? incidentText.badgeError
                        : undefined
                  }
                />
                <Text size="xs" c="dimmed">
                  {labels.cloudtrailLag}
                </Text>
                {trail.status === "error" && (
                  <Text size="sm" role="alert">
                    {labels.sectionError}
                  </Text>
                )}
                {trail.events.length > 0 && phone && (
                  <Stack gap="xs" data-testid="trail-list" className="cr-trail-list" tabIndex={0} role="region" aria-label={labels.cloudtrail}>
                    {trail.events.map((e, i) => (
                      <div key={`${e.at}-${e.eventName}-${i}`} data-testid="trail-row">
                        <Group justify="space-between" wrap="nowrap" gap="xs">
                          <Text size="sm" ff="monospace">{e.eventName}</Text>
                          <time className="cr-figure">{formatTime(e.at)}</time>
                        </Group>
                        <Text size="xs" c="dimmed">
                          {[e.eventSource, e.actor, e.resources.join(", ")].filter((s) => s !== "").join(" · ")}
                        </Text>
                      </div>
                    ))}
                  </Stack>
                )}
                {trail.events.length > 0 && !phone && (
                  <Box
                    className="cr-trail-box"
                    data-testid="trail-box"
                    tabIndex={0}
                    role="region"
                    aria-label={labels.cloudtrail}
                  >
                    <Table verticalSpacing="xs" className="cr-table">
                      <Table.Thead>
                        <Table.Tr>
                          <Table.Th>{incidentText.colTime}</Table.Th>
                          <Table.Th>{incidentText.colEvent}</Table.Th>
                          <Table.Th>{incidentText.colService}</Table.Th>
                          <Table.Th>{incidentText.colActor}</Table.Th>
                          <Table.Th>{incidentText.colResource}</Table.Th>
                        </Table.Tr>
                      </Table.Thead>
                      <Table.Tbody>
                        {trail.events.map((e, i) => (
                          <Table.Tr key={`${e.at}-${e.eventName}-${i}`} data-testid="trail-row">
                            <Table.Td className="cr-figure cr-mono">
                              <time>{formatTime(e.at)}</time>
                            </Table.Td>
                            <Table.Td className="cr-mono">{e.eventName}</Table.Td>
                            <Table.Td>{e.eventSource}</Table.Td>
                            <Table.Td>{e.actor}</Table.Td>
                            <Table.Td className="cr-mono">{e.resources.join(", ")}</Table.Td>
                          </Table.Tr>
                        ))}
                      </Table.Tbody>
                    </Table>
                  </Box>
                )}
              </Stack>
            </section>
          )}
          </Stack>
        </Paper>
      </div>

    </Stack>
  );
}
