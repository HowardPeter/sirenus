/**
 * Siren notice (owner request, outside the virtual-light spec). The Light_Window keeps sounding up to
 * 60 s after the Level rose, even after an ack or once the fault is being removed, because it only
 * receives the Level. This notice says so instead of leaving the user to wonder. Render it only
 * inside a DrillStateProvider.
 */
import { Alert } from "@mantine/core";
import { useState } from "react";
import type { Level } from "../light/display-state";
import { useSirenActive } from "../light/siren-window";
import { labels } from "../text/ui-text";
import { useDrillState, useDrillStep } from "./drill-state";

export function SirenNotice({ level }: { readonly level: Level }) {
  const { run } = useDrillState();
  const { step } = useDrillStep();
  const sounding = useSirenActive(level);
  const [dismissedAt, setDismissedAt] = useState<string | undefined>(undefined);

  const acked = step.step2Done;
  const removing = run?.phase === "recovering";
  if (!sounding || (!acked && !removing)) return null;
  const key = `${acked ? "acked" : "removing"}:${level}`;
  if (dismissedAt === key) return null;

  return (
    <Alert role="status" color="yellow" withCloseButton onClose={() => setDismissedAt(key)} data-testid="siren-notice">
      {acked ? labels.sirenAfterAck : labels.sirenWhileRemoving}
    </Alert>
  );
}
