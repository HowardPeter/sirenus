/**
 * The one Mantine theme (control-room-ux design "Theme and components"). Dark scheme is forced
 * by the provider (owner decision 2026-11-30). Colors come only from the level variables of `levels.css`, so a level change
 * recolors every component at once. Motion is off for every component.
 */
import { Badge, Button, Collapse, createTheme, Menu, Modal, Paper, Popover, Tooltip, type CSSVariablesResolver } from "@mantine/core";
// Geist is bundled with the app (no CDN), as in the owner's wireframes (ui.md "Theme").
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";

const SANS = '"Geist Variable", system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif';
const MONO = '"Geist Mono Variable", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

/**
 * Neutral gray palette with real values: Mantine derives variant text and background from the
 * color, which fails for a CSS variable (ui.md "Style reference"). The level accent reaches
 * filled components through the resolver below and the status area through `levels.css`.
 */
const levelAccent = [
  "#f6f7f8", "#eceff1", "#dde2e6", "#cbd2d8", "#aab3bb",
  "#8a949e", "#55606c", "#3f4954", "#2c343c", "#1c2229",
] as unknown as [string, string, string, string, string, string, string, string, string, string];

const NO_MOTION = { transitionProps: { duration: 0 } };

export const theme = createTheme({
  fontFamily: SANS,
  fontFamilyMonospace: MONO,
  // Dense operator-console scale of the wireframes: 14 px body, 13 px secondary, 24 px page title.
  fontSizes: { xs: "0.75rem", sm: "0.8125rem", md: "0.875rem", lg: "1rem", xl: "1.25rem" },
  headings: {
    fontFamily: SANS,
    fontWeight: "600",
    sizes: {
      h1: { fontSize: "1.5rem", lineHeight: "1.3" },
      h2: { fontSize: "1.5rem", lineHeight: "1.3" },
      h3: { fontSize: "1.125rem", lineHeight: "1.35" },
      h4: { fontSize: "0.9375rem", lineHeight: "1.4" },
      h5: { fontSize: "0.875rem", lineHeight: "1.4" },
    },
  },
  primaryColor: "level",
  // Filled buttons (Acknowledge, Got it) take the text color: light buttons with dark text.
  primaryShade: 9,
  colors: { level: levelAccent },
  defaultRadius: "md",
  components: {
    // Sentence-case, quiet badges (ui.md "Style reference").
    Badge: Badge.extend({ defaultProps: { tt: "none", variant: "default", radius: "xl", fw: 500 } }),
    // Mantine draws filled text in white; on the dark theme the primary filled button is light
    // (var(--text)), so its label takes the page color instead.
    Button: Button.extend({
      defaultProps: { fw: 500 },
      vars: (_theme, props) =>
        (props.variant ?? "filled") === "filled" && (props.color === undefined || props.color === "level")
          ? { root: { "--button-bg": "var(--text)", "--button-hover": "var(--muted)", "--button-color": "var(--bg)" } }
          : { root: {} },
    }),
    Paper: Paper.extend({ defaultProps: { radius: "md" } }),
    // Dialogs and menus render in a portal outside the level root: give them the surface color.
    Modal: Modal.extend({
      defaultProps: { ...NO_MOTION, radius: "md" },
      styles: {
        content: { background: "var(--surface)" },
        header: { background: "var(--surface)" },
        title: { fontWeight: 600, fontSize: "var(--mantine-font-size-lg)" },
      },
    }),
    Menu: Menu.extend({ defaultProps: NO_MOTION, styles: { dropdown: { background: "var(--surface)" } } }),
    Popover: Popover.extend({ defaultProps: NO_MOTION }),
    Tooltip: Tooltip.extend({ defaultProps: NO_MOTION }),
    Collapse: Collapse.extend({ defaultProps: { transitionDuration: 0 } }),
  },
});

/** Maps Mantine's surface, text, border and accent variables to the level variables. */
export const cssVariablesResolver: CSSVariablesResolver = () => ({
  variables: {},
  light: {},
  dark: {
    "--mantine-color-body": "var(--bg)",
    "--mantine-color-text": "var(--text)",
    "--mantine-color-dimmed": "var(--muted)",
    "--mantine-color-default": "var(--surface)",
    "--mantine-color-default-color": "var(--text)",
    "--mantine-color-default-border": "var(--border)",
    "--mantine-color-default-hover": "var(--bg)",
    "--mantine-color-anchor": "var(--muted)",
    "--mantine-primary-color-filled": "var(--text)",
    "--mantine-primary-color-filled-hover": "var(--text)",
  },
});
