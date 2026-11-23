// Wi-Fi, mTLS and MQTT. Spec: .kiro/specs/beacon-firmware/design.md.
// The serial log prints state names only. It never prints a secrets macro or
// a raw payload (6.4).
#include "net.h"

#include <Arduino.h>
#include <MQTT.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>

#include "backoff.h"
#include "hardware.h"

#ifdef BEACON_USE_EXAMPLE_SECRETS
#include "secrets.example.h"
#else
#include "secrets.h"
#endif

namespace net {
namespace {

// Signal_Topic, owned by contracts/device-signal (README, "Topic").
constexpr const char* kSignalTopic = "sirenus/signal";
constexpr uint16_t kMqttTlsPort = 8883;

// Bounded waits so a dead network cannot hold the loop task (design, 3.6).
constexpr uint32_t kWifiConnectTimeoutMs = 10000;
constexpr uint32_t kSocketTimeoutMs = 5000;  // MQTT connect and I/O
constexpr uint32_t kTlsHandshakeTimeoutSec = 5;

enum class State : uint8_t { WifiConnecting, MqttConnecting, Online };

WiFiClientSecure tls;
MQTTClient mqtt(hw::kMqttBufferBytes);
beacon::Backoff backoff;
MessageHandler handler = nullptr;

State state = State::WifiConnecting;
bool wifiStarted = false;
uint32_t wifiStartedAt = 0;
uint32_t nextAttemptAt = 0;  // millis(); attempts wait until this time
bool linkUp = false;

const char* stateName(State s) {
  switch (s) {
    case State::WifiConnecting: return "wifi_connecting";
    case State::MqttConnecting: return "mqtt_connecting";
    case State::Online: return "online";
  }
  return "unknown";
}

void setState(State next) {
  if (next != state) {
    state = next;
    Serial.printf("net: state=%s\n", stateName(state));
  }
  linkUp = (state == State::Online);
}

bool due(uint32_t now) { return static_cast<int32_t>(now - nextAttemptAt) >= 0; }

// Schedules the next attempt with the shared backoff (5.9).
void scheduleRetry(uint32_t now) {
  uint32_t delayMs = backoff.nextDelayMs();
  nextAttemptAt = now + delayMs;
  Serial.printf("net: retry_in_ms=%lu\n", static_cast<unsigned long>(delayMs));
}

void onMessage(MQTTClient*, char*, char* bytes, int length) {
  if (handler != nullptr && length >= 0) {
    handler(reinterpret_cast<const uint8_t*>(bytes), static_cast<size_t>(length));
  }
}

void dropLink(uint32_t now) {
  mqtt.disconnect();
  tls.stop();
  WiFi.disconnect();
  wifiStarted = false;
  setState(State::WifiConnecting);
  scheduleRetry(now);
}

void stepWifi(uint32_t now) {
  if (WiFi.status() == WL_CONNECTED) {
    setState(State::MqttConnecting);
    return;
  }
  if (!wifiStarted) {
    if (!due(now)) return;
    WiFi.mode(WIFI_STA);
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
    wifiStarted = true;
    wifiStartedAt = now;
    return;
  }
  if (now - wifiStartedAt >= kWifiConnectTimeoutMs) {
    Serial.println("net: wifi_timeout");
    WiFi.disconnect();
    wifiStarted = false;
    scheduleRetry(now);
  }
}

void stepMqtt(uint32_t now) {
  if (WiFi.status() != WL_CONNECTED) {
    dropLink(now);
    return;
  }
  if (!due(now)) return;
  // Thing name is the client id (5.1).
  if (!mqtt.connect(THING_NAME)) {
    Serial.printf("net: mqtt_connect_failed err=%d\n", static_cast<int>(mqtt.lastError()));
    mqtt.disconnect();
    tls.stop();
    scheduleRetry(now);
    return;
  }
  // QoS 1, Signal_Topic only (4.7, 4.8, 5.2). The retained message follows (5.8).
  if (!mqtt.subscribe(kSignalTopic, 1)) {
    Serial.println("net: subscribe_failed");
    mqtt.disconnect();
    tls.stop();
    scheduleRetry(now);
    return;
  }
  backoff.reset();
  setState(State::Online);
}

void stepOnline(uint32_t now) {
  mqtt.loop();
  if (WiFi.status() != WL_CONNECTED || !mqtt.connected()) {
    Serial.println("net: link_lost");
    dropLink(now);
  }
}

}  // namespace

void setMessageHandler(MessageHandler h) { handler = h; }

void begin() {
  // mTLS with the thing's own certificate (5.1).
  tls.setCACert(ROOT_CA_PEM);
  tls.setCertificate(DEVICE_CERT_PEM);
  tls.setPrivateKey(DEVICE_KEY_PEM);
  tls.setHandshakeTimeout(kTlsHandshakeTimeoutSec);
  tls.setTimeout(kSocketTimeoutMs / 1000);

  WiFi.persistent(false);
  WiFi.setAutoReconnect(false);  // reconnects go through the shared backoff

  mqtt.begin(IOT_ENDPOINT, kMqttTlsPort, tls);
  // keep-alive (s), clean session, connect/I-O timeout (ms)
  mqtt.setOptions(hw::kMqttKeepAliveSeconds, true, kSocketTimeoutMs);
  mqtt.onMessageAdvanced(onMessage);

  nextAttemptAt = millis();
  setState(State::WifiConnecting);
  Serial.println("net: begin");
}

void poll() {
  uint32_t now = millis();
  switch (state) {
    case State::WifiConnecting: stepWifi(now); break;
    case State::MqttConnecting: stepMqtt(now); break;
    case State::Online: stepOnline(now); break;
  }
}

bool isLinkUp() { return linkUp; }

}  // namespace net
