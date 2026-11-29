/**
 * Drill_Notice (control-room-drill requirements 14.1, 14.2, 14.4 to 14.8). The "Fault is on" notification:
 * indigo, top right under the Top_Bar, no auto-close, a close button, full width under 768 px.
 * Props-driven: the state closes it on the Socket `opened` event or when the Run leaves `injecting`.
 * Desktop: fixed in the Shell slot. Phone: in flow right under the Top_Bar. Mantine `Notification`, so no
 * package, provider or CSS import is added. No motion.
 */
import { Box, Notification } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { drillText } from "../text/ui-text";

export interface DrillNoticeProps {
  readonly visible: boolean;
  readonly onClose: () => void;
}

export function DrillNotice({ visible, onClose }: DrillNoticeProps) {
  const narrow = useMediaQuery("(max-width: 767px)", false, { getInitialValueInEffect: false }) ?? false;
  if (!visible) return null;
  const { title, body, close } = drillText.faultOnNotice;
  // Under 768 px the phone Top_Bar is two rows plus the status bar, so a fixed offset would cover the
  // drill chip; the Shell renders the notice in flow right under the Top_Bar there instead (14.8).
  if (narrow) {
    return (
      <Box w="100%" px="sm" pt="xs" data-testid="drill-notice" data-narrow="true">
        <NoticeCard title={title} body={body} close={close} onClose={onClose} />
      </Box>
    );
  }
  return (
    <Box
      pos="fixed"
      top="var(--mantine-spacing-xl)"
      right={0}
      w={400}
      maw="100%"
      p="xs"
      data-testid="drill-notice"
      data-narrow="false"
      style={{ zIndex: 300 }}
    >
      <NoticeCard title={title} body={body} close={close} onClose={onClose} />
    </Box>
  );
}

function NoticeCard(props: {
  readonly title: string;
  readonly body: string;
  readonly close: string;
  readonly onClose: () => void;
}) {
  const { title, body, close, onClose } = props;
  return (
    <Notification
      color="indigo"
      title={title}
      withBorder
      withCloseButton
      closeButtonProps={{ "aria-label": close, "data-testid": "drill-notice-close" }}
      onClose={onClose}
      role="status"
      data-testid="drill-notice-card"
    >
      {body}
    </Notification>
  );
}
