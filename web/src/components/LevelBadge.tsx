/**
 * Level badge: "Level 2 · Awake" in the colors of that incident's own level (levels.css
 * `.cr-level-badge`). A plain span so Mantine's variant colors never apply to it.
 */
import type { Level } from "../light/display-state";

export function LevelBadge(props: { readonly level: Level | undefined; readonly text: string; readonly testId?: string }) {
  return (
    <span
      className="cr-level-badge"
      data-badge-level={props.level === undefined ? "none" : String(props.level)}
      {...(props.testId ? { "data-testid": props.testId } : {})}
    >
      {props.text}
    </span>
  );
}
