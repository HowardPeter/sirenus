// Beacon shell. Spec: .kiro/specs/beacon-firmware/design.md, "Seq rule and state machine"
// and "Boot" (4.1 to 4.6, 5.3, 5.4, 5.7, 5.8).
// Every decision lives in lib/beacon_logic; this file only connects the pieces.
// The serial log prints state names, levels and seq only: no payload, no secrets (6.4).
#include <Arduino.h>

#include "display_state.h"
#include "led_task.h"
#include "message.h"
#include "net.h"
#include "seq_rule.h"

namespace {

beacon::LastApplied lastApplied;
int lastAppliedLevel = 0;
bool shown = false;
beacon::DisplayState shownState = beacon::DisplayState::Offline;

const char* stateName(beacon::DisplayState state) {
  switch (state) {
    case beacon::DisplayState::Level0: return "level_0";
    case beacon::DisplayState::Level1: return "level_1";
    case beacon::DisplayState::Level2: return "level_2";
    case beacon::DisplayState::Level3: return "level_3";
    case beacon::DisplayState::Offline: return "offline";
    case beacon::DisplayState::NoSignal: return "no_signal";
  }
  return "unknown";
}

// Recomputes the display state from link, applied flag and last applied level,
// and hands it to the LED task. Logs only when the state changes.
void refreshDisplay() {
  const beacon::DisplayState next =
      beacon::displayState(net::isLinkUp(), lastApplied.has, lastAppliedLevel);
  if (shown && next == shownState) return;
  shown = true;
  shownState = next;
  led::setState(next);
  Serial.printf("main: display=%s\n", stateName(next));
}

void onMessage(const uint8_t* payload, size_t length) {
  if (length == 0) {
    // Empty payload: no signal. Forget the last applied incident and seq (4.6).
    lastApplied = beacon::LastApplied();
    Serial.println("main: cleared");
    refreshDisplay();
    return;
  }

  beacon::Message msg;
  if (!beacon::parseMessage(reinterpret_cast<const char*>(payload), length, msg)) {
    // Invalid, unknown version or unknown field: nothing changes (4.5).
    Serial.println("main: ignored reason=invalid");
    return;
  }

  if (!beacon::shouldApply(lastApplied, msg.incidentId, msg.seq)) {
    Serial.printf("main: ignored reason=stale level=%d seq=%ld\n", msg.level,
                  static_cast<long>(msg.seq));
    return;
  }

  lastApplied.has = true;
  lastApplied.incidentId = msg.incidentId;
  lastApplied.seq = msg.seq;
  lastAppliedLevel = msg.level;
  Serial.printf("main: applied level=%d seq=%ld\n", msg.level, static_cast<long>(msg.seq));
  refreshDisplay();
}

}  // namespace

void setup() {
  Serial.begin(115200);
  led::start();  // shows Offline until a state is set (5.3)
  refreshDisplay();  // link is down at boot, so this sets Offline explicitly
  net::setMessageHandler(onMessage);
  net::begin();
}

void loop() {
  net::poll();  // delivers the retained message after connect (5.8)
  refreshDisplay();  // link changes show Offline or restore the level (5.3, 5.4, 5.7)
  delay(10);
}
