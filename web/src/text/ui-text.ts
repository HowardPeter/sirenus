/**
 * All UI text in one file (ui.md "Text"; requirement 11.2): English labels, dialog text,
 * fixed status texts and one status-line template per Timeline_Event type. The incident
 * `summary` and `details` are shown as sent and never go through this file.
 */
import { formatTime } from "../format";

export const labels = {
  appName: "Sirenus",
  overview: "Overview",
  incident: "Incident",
  review: "Incident review",
  health: "Health",
  healthOk: "No open incidents",
  healthBurning: "Open incidents",
  currentLevel: "Current level",
  levelNames: ["Quiet", "Whisper", "Awake", "Lost control"],
  openIncidents: "Open incidents",
  closedIncidents: "Closed incidents",
  noOpenIncidents: "No open incidents.",
  noClosedIncidents: "No closed incidents yet.",
  noData: "No data",
  level: "Level",
  timeOpen: "Open",
  ackState: "Acknowledgement",
  acked: "Acknowledged",
  notAcked: "Not acknowledged",
  ackButton: "Acknowledge",
  ackCountdown: "Time left to acknowledge",
  seconds: "s",
  status: "Status",
  statusOpen: "Open",
  statusClosed: "Closed",
  source: "Source",
  summary: "Summary",
  timeline: "Timeline",
  context: "Context",
  logs: "Error logs",
  cloudtrail: "Recent changes (CloudTrail)",
  cloudtrailLag: "CloudTrail can lag by several minutes.",
  details: "Details (raw)",
  refresh: "Refresh",
  retry: "Retry",
  back: "Back",
  fetchedAt: "Fetched at",
  sectionPartial: "Partial",
  sectionError: "Couldn't load.",
  sectionThrottled: "Throttled",
  skippedOtherAccount: "Context is from another account — not shown.",
  loading: "Loading…",
  openCount: "Open incidents",
  loadError: "Could not load incidents.",
  listIncomplete: "The list may be incomplete.",
  offlineNotice: "Offline. Reconnecting…",
  levelUnknown: "Level unknown until incidents load.",
  allQuiet: "All quiet. No open incidents.",
  signInNeeded: "Sign-in required again.",
  signIn: "Sign in",
  signInRequired: "Sign-in did not finish. Choose Sign in to try again.",
  screenError:
    "This screen hit an error and cannot be shown. Choose another item or reload the page.",
  configError: "Configuration error: config.json could not be read.",
  demoBadge: "Shared demo",
  openLight: "Open virtual light",
  popupBlocked:
    "The browser blocked the virtual light window. Allow pop-ups and try again.",
  popupBlockedLink: "Open the virtual light in a tab",
  lightOpened: "The virtual light opened in its own window.",
  keepVirtualOpen: "For the best experience, keep the virtual light and the virtual phone open.",
  sirenWhileRemoving: "Removing the fault. The alarm stops in a few seconds.",
  sirenAfterAck: "Incident acknowledged. The alarm stops in a few seconds.",
  introPlaying: "Playing the scenario intro.",
  introStop: "Stop",
  openPhone: "Open virtual phone",
  phoneBlocked:
    "The browser blocked the virtual phone window. Allow pop-ups and try again.",
  phoneBlockedAfterStart:
    "The drill has started, but the browser blocked the virtual phone window. Use the phone button in the side panel, or open it in a tab.",
  phoneBlockedLink: "Open the virtual phone in a tab",
  phoneOpened: "The virtual phone opened in its own window.",
  mtta: "MTTA",
  mttr: "MTTR",
  avgMtta: "Average MTTA",
  avgMttr: "Average MTTR",
  escalations: "Escalations",
  channel: "Channel",
  channelNames: { web: "Web", phone: "Phone" },
  noAck: "no ack",
  dash: "—",
  when: "When",
  tier: "Tier",
  mttaMttr: "MTTA {mtta} · MTTR {mttr}",
  channelLine: "Channel: {channel}",
  autopsy: "Autopsy",
  drillLabel: "Drill",
  alreadyAcked: "Someone already acknowledged this",
  alreadyAckedAt: "Someone already acknowledged this at {time}.",
  alreadyAckedNoTime: "Someone already acknowledged this.",
  notWaiting: "This incident is no longer waiting for an ack.",
  confirm: "Got it",
  reviewShort: "Review",
  lightShort: "Light",
  phoneShort: "Phone",
  linkLive: "Live",
  linkConnecting: "Connecting",
  linkOffline: "Offline",
  updated: "Updated {time}",
  signOut: "Sign out",
  signedInAs: "Signed in as {name}",
  signedInFallback: "Signed in",
  userMenu: "User menu",
  system: "System",
  tier1Wait: "Tier 1 wait",
  tier2Wait: "Tier 2 wait",
  region: "Region",
} as const;

export const demoDialog = {
  title: "Shared demo",
  body: "This is a shared demo account. Other people may be using it right now: incidents, acks and the light are shared by everyone, so the screen can change without you doing anything.",
  confirm: labels.confirm,
} as const;

/**
 * One template per Timeline_Event type. Placeholders: {name} {role} {tier} {time}
 * {level} {channel}. `time` is the event `at`, formatted by `formatTime`.
 */
export const statusTemplates = {
  opened: "Incident opened at {time}.",
  light_set: "Light set to level {level} at {time}.",
  call_requested: "Called {name} ({role}) at {time}.",
  acked: "{name} ({role}) acknowledged via {channel} at {time}.",
  escalated: "Tier {tier} wait ended, escalated at {time}.",
  unacknowledged: "Nobody acknowledged at tier {tier} at {time}.",
  closed: "Incident closed at {time}.",
} as const;

export type StatusEventType = keyof typeof statusTemplates;

/** Shown for a type with no template, so a new engine event type never crashes the screen. */
export const unknownStatusTemplate = "Event {type} at {time}.";

export interface StatusLineEvent {
  readonly type: string;
  readonly at: string;
  readonly [field: string]: unknown;
}

export function fillTemplate(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (whole, key: string) => values[key] ?? whole);
}

function text(value: unknown): string {
  return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

/** The status line of one Timeline_Event. */
export function statusLine(event: StatusLineEvent, options?: { readonly withTime?: boolean }): string {
  const channel = text(event.channel);
  const known = Object.prototype.hasOwnProperty.call(statusTemplates, event.type);
  const full: string = known ? statusTemplates[event.type as StatusEventType] : unknownStatusTemplate;
  // Timeline rows show the time on its own line above, so the template drops its " at {time}".
  const template = options?.withTime === false ? full.replace(" at {time}", "") : full;
  return fillTemplate(template, {
    type: event.type,
    time: formatTime(event.at),
    name: text(event.name),
    role: text(event.role),
    tier: text(event.tier),
    level: text(event.lightLevel),
    channel:
      channel === "web" || channel === "phone" ? labels.channelNames[channel] : channel,
  });
}

/** Overview texts (control-room-ux requirements 3 and 4). */
export const overviewText = {
  quietTitle: "Level 0 · Quiet",
  quietSub: "0 open incidents · system armed",
  tileOpen: "Open",
  tileNotAcked: "Not acknowledged",
  tileOffline: "Offline",
  recentlyClosed: "Recently closed",
  emptyOpen: "Nothing open. When an alarm reaches Sirenus, its incident appears here within seconds.",
  openIncidentLink: "Open incident →",
  untilTier2: "until tier 2 is called",
  untilWaitEnds: "until the wait ends",
  waitingForEscalation: "Waiting for escalation",
  ackedBy: "Acknowledged by {name} via {channel} at {time}",
  noCountdownAcked: "No countdown once acknowledged.",
  calling: "Tier {tier}: {name} ({role})",
  opened: "Opened {time} · open {duration}",
  levelBadgeNone: "Level: No data",
  dash: "—",
  closedColumn: "Closed",
  mttaMttr: "MTTA {mtta} · MTTR {mttr}",
  channelLine: "Channel: {channel}",
} as const;

/** Incident screen texts (control-room-ux requirements 6 and 7). */
export const incidentText = {
  acking: "Acknowledging…",
  showAll: "Show all ({n})",
  badgeError: "Error",
  openedAt: "Opened {time}",
  levelBadge: "Level {level} · {name}",
  colTime: "Time",
  colEvent: "Event",
  colService: "Service",
  colActor: "Actor",
  colResource: "Resource",
  noOpenTitle: "No open incident",
  noOpenSentence: "When an alarm reaches Sirenus, its incident opens here. Past incidents are in Incident review.",
  goToReview: "Go to Incident review",
  notFound: "Incident not found.",
  noEvents: "No events yet.",
  contextPlaceholder: "Error logs and recent CloudTrail changes appear here for an open incident.",
} as const;

/** Drill texts (control-room-drill requirements 3 to 7 and 10). Placeholders: {title} {phase} {time}. */
export const drillText = {
  startButton: "Start drill",
  starting: "Starting…",
  controlRunning: "Drill · {title} · {phase} {time}",
  controlRunningNoTitle: "Drill · {phase} {time}",
  controlRunningShort: "Drill · {phase}",
  phaseNames: { warming: "Starting", injecting: "Fault on", recovering: "Removing fault" },
  phaseLater: "–",
  phaseSkipped: "Skipped",
  phaseDone: "✓",
  phaseCurrent: "●",
  /** Drill_Control label in `injecting` (16.6, 16.10). */
  chipLabels: {
    waitingForAlarm: "Waiting for alarm",
    acknowledge: "Acknowledge",
    nextEndFault: "Next: press End fault",
    endingFault: "Ending fault",
    endingFaultShort: "Drill · Ending fault",
  },
  /** Notification of 14.2. */
  faultOnNotice: {
    title: "Fault is on",
    body: "The demo shop is now failing on purpose. Waiting for CloudWatch to raise the alarm, usually 2 to 3 minutes. The incident appears here when it does.",
    close: "Close",
  },
  /** Step_List of 16.2 to 16.4. Placeholder: {channel}. */
  steps: {
    alarmWaiting: "Waiting for the alarm (2 to 3 minutes)",
    alarmDone: "Alarm fired, incident opened",
    ackWaiting: "Acknowledge it on the phone or the Incident screen",
    ackDone: "Acknowledged ({channel})",
    fix: "Fix it: press End fault",
  },
  /** Result_Chip and Result_Popover (15, 19). Placeholders: {title} {reason}. */
  resultChip: "Drill · {title} · {reason}",
  resultChipNoTitle: "Drill · {reason}",
  resultChipShort: "Drill · {reason}",
  resultEndedRow: "Ended · {reason}",
  resultClose: "Close",
  resultReviewLink: "Incident review",
  resultTexts: {
    ended:
      "Fault removed: your fix is in. The incident closes by itself when CloudWatch sees checkout healthy again, about 3 to 4 minutes. Then open Incident review for MTTA and MTTR.",
    max_duration:
      "The fault ran its maximum time and was removed. The incident closes by itself when CloudWatch sees checkout healthy again, about 3 to 4 minutes.",
    safety_alarm: "The safety alarm stopped the drill early.",
    failedDenied:
      "The drill stopped before the fault started: the fault service is not set up in this account. Nothing was broken by it. An incident open now has another cause.",
    failed:
      "The drill stopped because of an error. The fault was removed. An incident open now has another cause.",
  },
  dialogTitle: "Start a drill",
  intro:
    "A drill breaks the demo checkout for real. Sirenus then handles it like any incident: alarm, light, call, escalation.",
  callNotices: {
    real: "This calls the real on-call phone.",
    stub: "Calls are simulated: the timeline records them and no phone rings. Acknowledge on the Incident screen.",
    unknown: "This may call the on-call phone.",
  },
  sharedDemoNotice:
    "Everyone signed in to the shared demo sees this drill and can end it.",
  endReasons: {
    ended: "Fault ended",
    max_duration: "Max time",
    safety_alarm: "Safety stop",
    failed: "Failed",
  },
  lastRun: "Last drill: {title} · {reason} · {time}",
  lastRunNoTitle: "Last drill: {reason} · {time}",
  startRefusals: {
    busy: "Another drill is running.",
    alarm_active: "A page alarm is already firing. Wait until it is OK.",
    daily_limit: "The daily drill limit is reached. Try again tomorrow.",
  },
  startFailed: "The drill could not start. Try again.",
  endsBy: "Ends by {time} at the latest",
  warmingNote: "Starting traffic and the fault. This takes a few seconds.",
  injectingNote:
    "The alarm fires a few minutes after the fault starts; the incident then opens on the Overview.",
  recoveringNote: "Removing the fault. This takes a few seconds.",
  settlingNote:
    "The last drill is settling: CloudWatch is waiting to see checkout healthy again. Next drill from {time}.",
  endFault: "End fault",
  endFaultNote:
    "Press End fault when you are ready: it stands for your fix. The drill ends and the incident closes in a few seconds.",
  ending: "Ending…",
  endingFault: "Ending the fault…",
  endFailed: "Could not end the fault. Try again.",
  scenariosEmpty: "No scenarios available.",
  scenariosError: "Scenarios could not load.",
  statusStale: "Drill status not updated since {time}.",
  runningTitle: "Drill running",
  retry: "Retry",
  scenarioMeta: "{company} · {date}",
  maxDuration: "Ends by itself after {duration} at most",
  postmortemLink: "Read the original postmortem ↗",
  scenarioGroup: "Scenario",
  cancel: "Cancel",
} as const;

export type DrillCallNoticeKey = keyof typeof drillText.callNotices;
export type DrillStartRefusalCode = keyof typeof drillText.startRefusals;

/** Maps `callMode` of Drill_Config to a text key; anything but `real` or `stub` is `unknown` (1.7, 4.5). */
export function callNoticeKey(callMode: unknown): DrillCallNoticeKey {
  return callMode === "real" || callMode === "stub" ? callMode : "unknown";
}

export function callNotice(callMode: unknown): string {
  return drillText.callNotices[callNoticeKey(callMode)];
}
