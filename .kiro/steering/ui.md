---
inclusion: fileMatch
fileMatchPattern: "web/**"
---

# UI rules (`web/`)

How the control room looks. Product rules (levels, fear is data, the screen never flashes) are in `product.md` and are not restated here. Screens and wireframes are in the spec of each feature or the brief it cites. The control room wireframes are PNGs in `docs/images/wireframes/<id>.png` (see "Visual check").

## Components

- One library: Mantine. Build layout with `AppShell`, `Stack`, `Group`, `SimpleGrid`, `Paper`/`Card`; text with `Title` and `Text`; data with `Table`, `Timeline`, `Badge`, `Code`, `Progress`, `Skeleton`, `Alert`, `Menu`, `Tabs`.
- No raw `h1`–`h6`, `p`, `ul`, `dl` or `a` for layout or navigation. Plain HTML only where Mantine has nothing (`time`, `details`).
- Navigation uses the router `Link` rendered through a Mantine component (`Tabs`, `NavLink` or `Anchor`), never a bare `<a>`.
- No inline `style` with pixel values. Spacing and sizes come from the theme scale (`xs` to `xl`).

## Style reference

The control room looks like an operator console, in the family of PagerDuty, incident.io, Grafana and the Supabase dashboard. Take these traits, not their colors, logos or layouts:

- Light, flat surfaces: white cards and sidebar on a near-white page, 1 px gray borders instead of shadows (only dialogs and popovers float).
- Dense but calm: compact rows, `sm` spacing, no hero banners, no illustrations.
- Cards with a small sentence-case label above a large value (stat tiles for MTTA, MTTR, open count); badges in sentence case too (Mantine `Badge` uppercases by default: set `tt="none"`).
- Status as a `Badge` with a dot and text; ids, sources and log lines in `Code` (monospace).
- Tables with a sticky header, right-aligned numbers and a muted secondary line.
- One accent at a time, taken from the current level and shown mainly on the status bar, the inline light and the level badge; everything else is neutral gray. Mantine's own palette stays neutral with real color values: never set a Mantine color to a CSS variable (its variants derive text and background from it, and a variable declared on `:root` does not follow `data-level`).

## Theme

- One theme file in `web/src/styles/`, passed to `MantineProvider`, light scheme forced (owner decision 2026-11-27).
- Colors come only from the level variables of `web/src/styles/levels.css`. No hex value in a component. The theme maps Mantine's surface, text and accent colors to these variables, so a level change recolors everything at once. Levels 0–2 tint only the status bar and accents on a white page; level 3 makes the status bar solid red with white text and tints the page red (`product.md` "Levels").
- Motion off everywhere: transition duration 0 for every Mantine component (Modal, Menu, Tooltip, Collapse, Skeleton). The virtual light slot is the only exception, as `product.md` allows.
- Font: Geist and Geist Mono, bundled from npm (`@fontsource-variable/geist`, `@fontsource-variable/geist-mono`), as in the wireframes (owner decision 2026-11-27). No font from an external CDN. Ids, times, durations and log lines use Geist Mono.
- Numbers that change (countdown, durations, times, MTTA, MTTR) use tabular figures so they do not jump.

## Hierarchy

- One page title per screen. The most important fact of the screen (the level, or the ack and its countdown) is the largest thing on it and sits above the fold at 390 px width.
- Severity is never shown by color alone: a level always shows its number and name ("Level 2 · Awake"); status and section errors always carry text.
- Each message appears once per screen.
- The inline light stays 24–32 px everywhere (`control-room-ui` 13.2); never enlarge it into a panel.

## States

Every region that reads data has four designed states:

- **Loading:** `Skeleton` in the shape of the content. Never an empty gap, never a spinner over the whole screen.
- **Empty:** one sentence saying what is normal and what will appear ("Nothing open. When an alarm reaches Sirenus, its incident appears here within seconds.").
- **Error:** `Alert` with a retry button; data already shown stays (`control-room-ui` 10.7).
- **Data.**

## Time and numbers

- One formatter module for all times and durations. Times: local `HH:mm:ss`; `dd/MM HH:mm` when not today. Durations: `mm:ss`, or `h:mm:ss` from one hour.
- A relative time ("open 03:12") is always next to an absolute one, never alone.
- A countdown never shows a negative number.

## Text

- UI language: **English**. All UI text lives in `web/src/text/ui-text.ts`. The incident `summary` and `details` are shown as sent, never translated.
- Level names as in `product.md`: Quiet, Whisper, Awake, Lost control.
- Buttons are verbs ("Acknowledge", "Refresh", "Sign out"). Sentence case, short, no exclamation marks.

## Responsive and access

- Desktop first (1280 px and up); one column under 768 px; works at 390 px.
- Text contrast at least 4.5:1 on the background of every level, including level 3.
- Visible keyboard focus; every action reachable by keyboard; the root has `lang="en"`.

## Visual check

- After each UI task, before marking it done: run `scripts/ui-shots.sh [filter]` from the repo root. It starts fixture mode (port 5174) if needed, saves every screen and scenario at 1440×900 and 390×844 to `web/screenshots/<screen>-<scenario>-<width>.png` (plus `-full` for the whole page), and writes `web/screenshots/README.md`, which pairs each screenshot with its wireframe. Read both images of each pair you touched, compare them and check these rules; fix what differs. A task whose screens were not looked at is not done.
- To see a wireframe, read `docs/images/wireframes/<id>.png` as an image, and `<id>.md` next to it for the exact UI text and the NOTE rules. The PNGs are generated from the owner's `docs/images/control-room-wireframes.html` by `scripts/wireframe-shots.sh`; never read that HTML as text (it is a compressed bundle). The brief lists which id matches which screen and scenario, and which wireframe details to ignore or correct; where the brief and a wireframe disagree, the brief wins.
- This is a review step, not a test suite. No Playwright or browser tests (`product.md`). Component tests select by `data-testid`; no markup snapshots.
