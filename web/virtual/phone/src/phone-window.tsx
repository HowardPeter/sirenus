import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button, Text, Title, UnstyledButton } from "@mantine/core";
import type { PhoneAdapter } from "./phone-adapter";
import { showNotice, type PhoneState } from "./phone-machine";
import { callingLine, formatTimer, PHONE_TEXT, windowTitle } from "./phone-text";


/** Digit keys with their letters, as wireframe 2d. Only 1 and 9 carry a ring (10.4). */
const KEYS: ReadonlyArray<readonly [string, string]> = [
  ["1", ""],
  ["2", "ABC"],
  ["3", "DEF"],
  ["4", "GHI"],
  ["5", "JKL"],
  ["6", "MNO"],
  ["7", "PQRS"],
  ["8", "TUV"],
  ["9", "WXYZ"],
  ["*", ""],
  ["0", "+"],
  ["#", ""],
];

function HandsetIcon({ down = false }: { down?: boolean }) {
  return (
    <svg
      className="phone-icon"
      data-down={down}
      viewBox="0 0 24 24"
      width="28"
      height="28"
      aria-hidden="true"
      focusable="false"
    >
      <path
        fill="currentColor"
        d="M6.6 10.8a15.1 15.1 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.25c1.1.37 2.3.57 3.6.57a1 1 0 0 1 1 1V20a1 1 0 0 1-1 1C10.6 21 3 13.4 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.58a1 1 0 0 1-.25 1z"
      />
    </svg>
  );
}

function StatusBar() {
  return (
    <div className="phone-statusbar" aria-hidden="true">
      <span className="phone-statusbar__time">{clockNow()}</span>
      <span className="phone-statusbar__camera" />
      <span className="phone-statusbar__battery" />
    </div>
  );
}

function clockNow(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** Call timer: ticks while In_Call, then keeps the last value on the ended screens. */
function useCallTimer(state: PhoneState): string {
  const [, tick] = useState(0);
  const last = useRef("00:00");
  const inCall = state.screen === "in_call";
  useEffect(() => {
    if (!inCall) return;
    const id = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => window.clearInterval(id);
  }, [inCall]);
  if (inCall && state.answeredAt !== undefined) {
    last.current = formatTimer(Date.now() - state.answeredAt);
  }
  return last.current;
}

function Message(props: { icon: string; tone: string; title: string; detail?: string }) {
  return (
    <div className="phone-card" data-testid="phone-message">
      <span className="phone-card__icon" data-tone={props.tone} aria-hidden="true">
        {props.icon}
      </span>
      <Title order={2} className="phone-card__title">
        {props.title}
      </Title>
      {props.detail !== undefined && props.detail !== "" ? (
        <Text className="phone-card__detail">{props.detail}</Text>
      ) : null}
    </div>
  );
}

function Header(props: { timer: string; tier: number | undefined }) {
  return (
    <div className="phone-header">
      <Title order={1} className="phone-header__title">
        {PHONE_TEXT.operator}
      </Title>
      <Text className="phone-header__sub">
        <span className="phone-num">{props.timer}</span> · Tier {props.tier ?? 1}
      </Text>
    </div>
  );
}

function Keypad({ onKey }: { onKey: (key: string) => void }) {
  return (
    <div className="phone-keypad" role="group" aria-label={PHONE_TEXT.inCall.keypadLabel}>
      {KEYS.map(([key, letters]) => (
        <UnstyledButton
          key={key}
          className="phone-key"
          data-testid={`key-${key}`}
          data-ring={key === "1" || key === "9" ? key : undefined}
          onClick={() => onKey(key)}
        >
          <span className="phone-key__digit">{key}</span>
          <span className="phone-key__letters">{letters}</span>
        </UnstyledButton>
      ))}
    </div>
  );
}

function Body({ state, timer, adapter }: { state: PhoneState; timer: string; adapter: PhoneAdapter }) {
  const t = PHONE_TEXT;
  switch (state.screen) {
    case "waiting":
      return (
        <>
          <div className="phone-header">
            <Title order={1} className="phone-header__title">
              {t.appName}
            </Title>
            <Text className="phone-header__sub">{t.modeLabel}</Text>
          </div>
          <Message icon="…" tone="neutral" title={t.waiting.line} detail={t.waiting.hint} />
          {showNotice(state) ? (
            <Text className="phone-notice" role="status" data-testid="phone-notice">
              {t.offlineNotice}
            </Text>
          ) : null}
          <Text className="phone-footer">{t.waiting.footer}</Text>
        </>
      );
    case "ringing":
      return (
        <div className="phone-ringing">
          <Text className="phone-ringing__label">{t.ringing.label}</Text>
          <Title order={1} className="phone-ringing__name">
            {t.operator}
          </Title>
          <Text className="phone-ringing__who" data-testid="phone-who">
            {t.ringing.source} · Tier {state.tier ?? 1}
            <br />
            {callingLine(state.name, state.role)}
          </Text>
          <Text className="phone-notice phone-toast" role="status" data-testid="light-tip">
            {t.ringing.lightTip}
          </Text>
          <div className="phone-avatar" data-ringing="true" aria-hidden="true">
            <span className="phone-avatar__disc">{t.operatorInitials}</span>
          </div>
          <div className="phone-actions">
            <div className="phone-action">
              <Button
                className="phone-round phone-round--red"
                data-testid="decline"
                aria-label={t.ringing.decline}
                onClick={() => adapter.dispatch({ type: "decline" })}
              >
                <HandsetIcon down />
              </Button>
              <Text className="phone-action__label">{t.ringing.decline}</Text>
            </div>
            <div className="phone-action">
              <Button
                className="phone-round phone-round--green"
                data-testid="answer"
                aria-label={t.ringing.answer}
                onClick={() => adapter.dispatch({ type: "answer", now: Date.now() })}
              >
                <HandsetIcon />
              </Button>
              <Text className="phone-action__label">{t.ringing.answer}</Text>
            </div>
          </div>
        </div>
      );
    case "in_call":
      return (
        <>
          <Header timer={timer} tier={state.tier} />
          <div className="phone-status" data-testid="phone-status">
            <div className="phone-status__row">
              <Text className="phone-status__text">
                {state.audio === "failed" ? t.inCall.audioFailed : t.inCall.playing}
              </Text>
              <Text className="phone-status__replays">
                {t.inCall.replaysLeft} <span className="phone-num">{state.replaysLeft}</span>
              </Text>
            </div>
            <div className="phone-status__bar" data-active={state.audio === "playing"} />
          </div>
          {state.lastReplay ? (
            <Text className="phone-lastreplay" data-testid="last-replay">
              <strong>{t.inCall.lastReplayTitle}.</strong> {t.inCall.lastReplay}
            </Text>
          ) : null}
          <Text className="phone-prompt">
            {t.inCall.promptPress} <strong>1</strong> {t.inCall.promptAck} · <strong>9</strong>{" "}
            {t.inCall.promptReplay}
          </Text>
          <Keypad onKey={(key) => adapter.dispatch({ type: "key", key })} />
          <div className="phone-hangup-row">
            <Button
              className="phone-pill"
              data-testid="hang-up"
              aria-label={t.inCall.hangUp}
              onClick={() => adapter.dispatch({ type: "hangup" })}
            >
              <HandsetIcon down />
            </Button>
          </div>
        </>
      );
    case "missed":
      return (
        <>
          <Header timer={timer} tier={state.tier} />
          <Message
            icon="!"
            tone="warn"
            title={t.missed.title}
            detail={t.missed.reason[state.missedReason ?? "audio_ended"]}
          />
          <Text className="phone-footer">{t.missed.footer}</Text>
        </>
      );
    case "result": {
      const r =
        state.result === "acknowledged"
          ? state.pressedOne
            ? t.result.acknowledged
            : t.result.acknowledgedElsewhere
          : state.result === "too_late"
            ? t.result.too_late
            : t.result.ack_error;
      const icon = state.result === "acknowledged" ? "✓" : state.result === "too_late" ? "!" : "×";
      const tone = state.result === "acknowledged" ? "ok" : state.result === "too_late" ? "warn" : "bad";
      return (
        <>
          <Header timer={timer} tier={state.tier} />
          <Message icon={icon} tone={tone} title={r.title} detail={r.detail} />
          <Text className="phone-footer">{t.result.footer}</Text>
        </>
      );
    }
    case "closed":
      return (
        <>
          <div className="phone-header">
            <Title order={1} className="phone-header__title">
              {t.appName}
            </Title>
            <Text className="phone-header__sub">{t.modeLabel}</Text>
          </div>
          <Message icon="✓" tone="neutral" title={t.closed.title} detail={t.closed.detail} />
          <Text className="phone-footer">{t.closed.footer}</Text>
        </>
      );
  }
}

/** The page body; the adapter is injected so tests can use a fake channel. */
export function PhoneWindowPage({ adapter }: { adapter: PhoneAdapter }) {
  const state = useSyncExternalStore(adapter.subscribe, adapter.getState);
  const timer = useCallTimer(state);

  useEffect(() => {
    adapter.start();
    window.focus(); // 1.3
    return () => adapter.stop();
  }, [adapter]);

  // Physical keys press the keypad while In_Call (other keys do nothing, 4.7).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (/^[0-9*#]$/.test(e.key)) adapter.dispatch({ type: "key", key: e.key });
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [adapter]);

  useEffect(() => {
    document.title = windowTitle(state.screen); // 10.1
  }, [state.screen]);

  return (
    <div className="phone-page">
      <div className="phone-handset" data-screen={state.screen} data-testid="phone-handset">
        <StatusBar />
        <Body state={state} timer={timer} adapter={adapter} />
      </div>
    </div>
  );
}
