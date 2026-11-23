// Wi-Fi, mTLS and MQTT. Spec: .kiro/specs/beacon-firmware/design.md,
// "Libraries", "Boot" and "Secrets header" (4.7, 4.8, 5.1, 5.2, 5.9).
// Subscribes to the Signal_Topic only and never publishes.
#pragma once

#include <cstddef>
#include <cstdint>

namespace net {

// Called for every message on the Signal_Topic, with the raw payload bytes.
// The payload may be empty (length 0, "no signal"). Not null-terminated.
// The pointer is valid only during the call. Runs inside poll().
using MessageHandler = void (*)(const uint8_t* payload, size_t length);

// Registers the handler for task 9.3. Call before begin().
void setMessageHandler(MessageHandler handler);

// Configures the TLS and MQTT clients. Call once from setup(). Does not block.
void begin();

// Drives Wi-Fi, connect, subscribe, backoff and the MQTT loop.
// Call often from loop(). A connect attempt can block for a few seconds
// (timeouts are bounded); the LED task keeps animating meanwhile.
void poll();

// True only while Wi-Fi is up, MQTT is connected and the subscription is made.
// False from power-on until the first successful connect (5.3), and whenever
// the link is lost (5.5).
bool isLinkUp();

}  // namespace net
