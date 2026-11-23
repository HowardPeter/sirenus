#include "message.h"

#include <ArduinoJson.h>

#include <cstring>

namespace beacon {

namespace {

constexpr size_t kMaxIncidentIdLength = 80;

bool isIdChar(char c) {
  return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') ||
         c == '_' || c == '-';
}

bool validIncidentId(const char* s) {
  size_t n = std::strlen(s);
  if (n < 1 || n > kMaxIncidentIdLength) return false;
  for (size_t i = 0; i < n; ++i) {
    if (!isIdChar(s[i])) return false;
  }
  return true;
}

bool isKnownKey(const char* key) {
  static const char* const kKnown[] = {"schemaVersion", "level", "incidentId", "seq", "at"};
  for (const char* k : kKnown) {
    if (std::strcmp(key, k) == 0) return true;
  }
  return false;
}

}  // namespace

bool parseMessage(const char* payload, size_t length, Message& out) {
  if (payload == nullptr || length == 0) return false;

  JsonDocument doc;
  if (deserializeJson(doc, payload, length)) return false;
  if (!doc.is<JsonObjectConst>()) return false;
  JsonObjectConst obj = doc.as<JsonObjectConst>();

  for (JsonPairConst kv : obj) {
    if (!isKnownKey(kv.key().c_str())) return false;
  }

  // schemaVersion: the string "0" exactly.
  JsonVariantConst version = obj["schemaVersion"];
  if (!version.is<const char*>() || std::strcmp(version.as<const char*>(), "0") != 0) return false;

  // level: integer 0..3. Strings and floats fail is<int32_t>().
  JsonVariantConst level = obj["level"];
  if (!level.is<int32_t>()) return false;
  int32_t levelValue = level.as<int32_t>();
  if (levelValue < 0 || levelValue > 3) return false;

  // incidentId: string of 1..80 chars from [A-Za-z0-9_-].
  JsonVariantConst id = obj["incidentId"];
  if (!id.is<const char*>() || !validIncidentId(id.as<const char*>())) return false;

  // seq: integer 1..2^31-1 (the int32_t check covers the upper bound).
  JsonVariantConst seq = obj["seq"];
  if (!seq.is<int32_t>()) return false;
  int32_t seqValue = seq.as<int32_t>();
  if (seqValue < 1) return false;

  // at: present, a string, ending in 'Z'. Devices order by seq, not by time.
  JsonVariantConst at = obj["at"];
  if (!at.is<const char*>()) return false;
  const char* atValue = at.as<const char*>();
  size_t atLength = std::strlen(atValue);
  if (atLength == 0 || atValue[atLength - 1] != 'Z') return false;

  out.level = static_cast<int>(levelValue);
  out.incidentId = id.as<const char*>();
  out.seq = seqValue;
  return true;
}

}  // namespace beacon
