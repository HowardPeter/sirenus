/**
 * Shell parts (control-room-ux design "Shell: Sidebar, Rail, Tab_Bar, Top_Bar"; requirements 1.1 to 1.7,
 * 5.1, 5.2). One navigation model rendered as Sidebar, Rail or Tab_Bar; one user menu opened from the
 * Sidebar row, the Rail avatar or the phone avatar; one light button. Pure presentation: the Shell
 * passes in everything these parts show.
 */
import type { ComponentPropsWithRef, ReactNode } from "react";
import { Avatar, Badge, Box, Group, Menu, NavLink, Stack, Text, Title, UnstyledButton } from "@mantine/core";
import type { ConnectionStatus } from "../data/data-source";
import { formatDuration, formatTime } from "../format";
import { fillTemplate, labels } from "../text/ui-text";
import { IncidentIcon, LightIcon, MoreIcon, OverviewIcon, PhoneIcon, ReviewIcon } from "./nav-icons";
import { Link } from "./router";

const NAV_ICONS: Record<NavKey, ReactNode> = {
  overview: <OverviewIcon />,
  incident: <IncidentIcon />,
  review: <ReviewIcon />,
};

export type NavKey = "overview" | "incident" | "review";

export interface NavItem {
  readonly key: NavKey;
  readonly href: string;
  readonly label: string;
  /** Short visible label for the Rail and the Tab_Bar. */
  readonly shortLabel: string;
  /** Count shown as a badge; only the Incident link has one. */
  readonly badge?: number;
}

/** The one list of destinations; the three presentations render exactly this (1.1). */
export function navModel(openCount: number): readonly NavItem[] {
  return [
    { key: "overview", href: "/", label: labels.overview, shortLabel: labels.overview },
    { key: "incident", href: "/incidents", label: labels.incident, shortLabel: labels.incident, badge: openCount },
    { key: "review", href: "/review", label: labels.review, shortLabel: labels.reviewShort },
  ];
}

export function navKeyOf(path: string): NavKey {
  const clean = path.split(/[?#]/, 1)[0] ?? "";
  if (clean === "/review" || clean.startsWith("/review/")) return "review";
  if (clean === "/incidents" || clean.startsWith("/incidents/")) return "incident";
  return "overview";
}

export function pageTitleOf(key: NavKey): string {
  return key === "review" ? labels.review : key === "incident" ? labels.incident : labels.overview;
}

function NavLinks(props: { items: readonly NavItem[]; active: NavKey; short: boolean }) {
  return (
    <>
      {props.items.map((item) => (
        <NavLink
          key={item.key}
          component={Link}
          to={item.href}
          label={props.short ? item.shortLabel : item.label}
          leftSection={NAV_ICONS[item.key]}
          active={item.key === props.active}
          aria-current={item.key === props.active ? "page" : undefined}
          data-testid={`nav-${item.key}`}
          rightSection={
            item.badge !== undefined && item.badge > 0 ? (
              <Badge size="sm" circle className="cr-nav-badge" data-testid="incident-badge">
                {item.badge}
              </Badge>
            ) : undefined
          }
        />
      ))}
    </>
  );
}

export interface LightButtonProps {
  readonly label: string;
  readonly onOpen: () => void;
  /** Sidebar row (true) or Rail item (false). */
  readonly visibleHint: boolean;
}

/**
 * Opens or fronts the Light_Window (3.1, 3.2). The Shell renders it only while the Light_Flag is on, so
 * there is no disabled state (10.4). A quiet row with a light icon (wireframe 2a), or icon above a short
 * label in the Rail (2c).
 */
export function LightButton(props: LightButtonProps) {
  return (
    <UnstyledButton
      className={props.visibleHint ? "cr-light-row" : "cr-rail-item"}
      onClick={props.onOpen}
      data-testid="light-button"
    >
      <LightIcon />
      <span>{props.label}</span>
    </UnstyledButton>
  );
}

/**
 * Opens or fronts the Phone_Window (virtual-phone 2.1). Rendered only while Phone_Available (2.2).
 * Sidebar row by default; `short` renders the Rail item, so the button stays at level 3.
 */
export function PhoneButton(props: { readonly onOpen: () => void; readonly short?: boolean }) {
  return (
    <UnstyledButton
      className={props.short ? "cr-rail-item" : "cr-light-row"}
      onClick={props.onOpen}
      data-testid="phone-button"
    >
      <PhoneIcon />
      <span>{props.short ? labels.phoneShort : labels.openPhone}</span>
    </UnstyledButton>
  );
}

export interface UserMenuProps {
  readonly displayName: string;
  readonly onSignOut: () => void;
  /** Phone only: adds the "Shared demo" badge and "Open virtual light" (5.2). */
  readonly phone?: { readonly isDemoUser: boolean; readonly onOpenLight?: () => void };
  readonly children: ReactNode;
}

/** The one user menu; `children` is the target (Sidebar row, Rail avatar or phone avatar). */
export function UserMenu(props: UserMenuProps) {
  return (
    <Menu position="bottom-end" withinPortal transitionProps={{ duration: 0 }}>
      <Menu.Target>{props.children}</Menu.Target>
      <Menu.Dropdown>
        <Menu.Label>{fillTemplate(labels.signedInAs, { name: props.displayName })}</Menu.Label>
        {props.phone?.isDemoUser && (
          <Group px="sm" pb="xs">
            <Badge color="gray">{labels.demoBadge}</Badge>
          </Group>
        )}
        {props.phone?.onOpenLight && <Menu.Item onClick={props.phone.onOpenLight}>{labels.openLight}</Menu.Item>}
        <Menu.Item onClick={props.onSignOut} data-testid="sign-out">
          {labels.signOut}
        </Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}

/** Menu target: forwards the props and ref that `Menu.Target` injects (React 19 passes `ref` as a prop). */
export function UserAvatarButton({ displayName, ...rest }: { displayName: string } & ComponentPropsWithRef<"button">) {
  return (
    <UnstyledButton {...rest} aria-label={labels.userMenu} data-testid="user-menu">
      <Avatar name={displayName} color="gray" size="md" />
    </UnstyledButton>
  );
}

export interface SystemFacts {
  readonly tierWaitSeconds?: { readonly 1: number; readonly 2: number };
  readonly region?: string;
}

export interface SidebarProps {
  readonly items: readonly NavItem[];
  readonly active: NavKey;
  readonly system: SystemFacts;
  /** Absent while the Light_Flag is off: no button (10.4). */
  readonly light?: Omit<LightButtonProps, "label" | "visibleHint">;
  /** Absent unless Phone_Available: no button (virtual-phone 2.2). */
  readonly onOpenPhone?: () => void;
  readonly displayName: string;
  readonly isDemoUser: boolean;
  readonly onSignOut: () => void;
}

export function Sidebar(props: SidebarProps) {
  const { tierWaitSeconds, region } = props.system;
  return (
    <aside className="cr-sidebar cr-side-panel cr-surface" data-testid="side-panel">
      <Group gap="xs" className="cr-brand">
        <span className="cr-brand-mark" aria-hidden />
        <Text fw={600} size="lg">
          {labels.appName}
        </Text>
      </Group>
      <nav>
        <NavLinks items={props.items} active={props.active} short={false} />
      </nav>
      <Stack gap={4} data-testid="system-block">
        <Text size="xs" tt="uppercase" c="dimmed" fw={500} className="cr-system-label">
          {labels.system}
        </Text>
        <Box className="cr-system-grid">
          {tierWaitSeconds && (
            <>
              <Text size="sm" c="dimmed">
                {labels.tier1Wait}
              </Text>
              <Text size="sm" ff="monospace" className="cr-figure">
                {formatDuration(tierWaitSeconds[1])}
              </Text>
              <Text size="sm" c="dimmed">
                {labels.tier2Wait}
              </Text>
              <Text size="sm" ff="monospace" className="cr-figure">
                {formatDuration(tierWaitSeconds[2])}
              </Text>
            </>
          )}
          {region && (
            <>
              <Text size="sm" c="dimmed">
                {labels.region}
              </Text>
              <Text size="sm">{region}</Text>
            </>
          )}
        </Box>
      </Stack>
      {(props.light || props.onOpenPhone) && (
        <Stack gap={0} data-testid="open-windows">
          {props.light && <LightButton {...props.light} label={labels.openLight} visibleHint />}
          {props.onOpenPhone && <PhoneButton onOpen={props.onOpenPhone} />}
        </Stack>
      )}
      <div className="cr-grow" />
      <UserMenu displayName={props.displayName} onSignOut={props.onSignOut}>
        <UnstyledButton data-testid="user-menu" className="cr-user-row">
          <Group gap="sm" wrap="nowrap">
            <Avatar name={props.displayName} color="gray" size="md" />
            <Stack gap={0} className="cr-grow cr-user-text">
              <Text size="sm" data-testid="user-name">
                {props.displayName}
              </Text>
              {props.isDemoUser && (
                <Text size="xs" c="dimmed">
                  {labels.demoBadge}
                </Text>
              )}
            </Stack>
            <span className="cr-user-more" aria-hidden>
              <MoreIcon />
            </span>
          </Group>
        </UnstyledButton>
      </UserMenu>
    </aside>
  );
}

export interface RailProps {
  readonly items: readonly NavItem[];
  readonly active: NavKey;
  /** Absent while the Light_Flag is off: no button (10.4). */
  readonly light?: Omit<LightButtonProps, "label" | "visibleHint">;
  /** Absent unless Phone_Available: no button (virtual-phone 2.2). */
  readonly onOpenPhone?: () => void;
  readonly displayName: string;
  readonly onSignOut: () => void;
}

/** Level 3, 768 px and wider: navigation, Light and the avatar stay; facts (System block, name) hide (5.1). */
export function Rail(props: RailProps) {
  return (
    <aside className="cr-rail cr-surface" data-testid="rail">
      <span className="cr-brand-mark cr-rail-mark" aria-hidden />
      <nav>
        <NavLinks items={props.items} active={props.active} short />
      </nav>
      {props.light && <LightButton {...props.light} label={labels.lightShort} visibleHint={false} />}
      {props.onOpenPhone && <PhoneButton onOpen={props.onOpenPhone} short />}
      <div className="cr-grow" />
      <UserMenu displayName={props.displayName} onSignOut={props.onSignOut}>
        <UserAvatarButton displayName={props.displayName} />
      </UserMenu>
    </aside>
  );
}

export function TabBar(props: { items: readonly NavItem[]; active: NavKey }) {
  return (
    <nav className="cr-tabbar cr-surface" data-testid="tab-bar">
      <NavLinks items={props.items} active={props.active} short />
    </nav>
  );
}

export function LinkChip(props: { connection: ConnectionStatus }) {
  const text =
    props.connection === "connected"
      ? labels.linkLive
      : props.connection === "connecting"
        ? labels.linkConnecting
        : labels.linkOffline;
  // Offline is neutral grey and never a level color (ui.md "Hierarchy").
  return (
    <Badge
      variant="dot"
      color={props.connection === "connected" ? "green" : "gray"}
      className="cr-link-chip"
      data-testid="link-chip"
      data-state={props.connection}
    >
      {text}
    </Badge>
  );
}

export interface TopBarProps {
  readonly phone: boolean;
  readonly connection: ConnectionStatus;
  /** Status_Line text; its content comes from the helper in `src/state/status-line.ts` (task 7). */
  readonly statusText: string;
  readonly updatedAt: number | undefined;
  readonly pageTitle: string;
  /** Phone only: avatar that opens the user menu. */
  readonly avatar?: ReactNode;
  /** Drill_Control slot right after the link chip; the Shell fills it only when Drill_On (3.1). */
  readonly drillSlot?: ReactNode;
}

export function TopBar(props: TopBarProps) {
  const updated =
    props.updatedAt === undefined ? null : (
      <Text size="xs" component="span" data-testid="updated-at">
        {fillTemplate(labels.updated, { time: "" })}
        <time className="cr-figure" dateTime={new Date(props.updatedAt).toISOString()}>
          {formatTime(props.updatedAt)}
        </time>
      </Text>
    );
  return (
    <header className="cr-topbar">
      {props.phone && (
        <Group justify="space-between" className="cr-topbar-row">
          <Group gap="xs">
            <span className="cr-brand-mark" aria-hidden />
            <Text fw={600}>{labels.appName}</Text>
          </Group>
          <Group gap="xs">
            <LinkChip connection={props.connection} />
            {props.drillSlot}
            {props.avatar}
          </Group>
        </Group>
      )}
      <Group justify="space-between" className="cr-status-line" data-testid="status-row">
        <Text size="sm" className="cr-status-text" data-testid="status-line">
          {props.statusText}
        </Text>
        <Group gap="xs">
          {updated}
          {!props.phone && <LinkChip connection={props.connection} />}
          {!props.phone && props.drillSlot}
        </Group>
      </Group>
      {props.phone && (
        <Title order={1} size="h3" className="cr-phone-title" data-testid="page-title">
          {props.pageTitle}
        </Title>
      )}
    </header>
  );
}
