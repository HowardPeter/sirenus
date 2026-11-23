# contracts/device-signal

> **Status: v0 draft, proposed by Claude Code for owner review.** Not merged yet.

This is the message the Sirenus core sends **out** to light devices. It is the output plugin boundary, as [`incident-event`](../incident-event/README.md) is the input one: the core publishes one state to one topic and **does not know which devices exist**. Any device that speaks MQTT over TLS and follows this contract can show the state its own way: the owner's ESP32 beacon, a script on a laptop, a siren, anything.

Design background: `docs/briefs/m6-beacon.md`.

## Files

| Path | What |
| --- | --- |
| `v0/schema.json` | JSON Schema, draft 2020-12. The source of truth. |
| `v0/types.ts` | TypeScript types generated from the schema. Never edit by hand. |
| `v0/examples/valid/*.json` | Messages that must validate. |
| `v0/examples/invalid/*.json` | Messages that must fail. Each breaks exactly one rule, named in the file name. |
| `v0/schema.test.ts` | Vitest: valid pass, invalid fail on their named rule, no PII fields, largest message under 256 bytes. |
| `scripts/gen-types.mjs` | Regenerates `types.ts`. |

## Transport

| Item | Value |
| --- | --- |
| Broker | AWS IoT Core in the core's account and region (ATS data endpoint) |
| Topic | `sirenus/signal`, one topic for every device |
| QoS | 1 |
| Retained | yes: a device that subscribes gets the current state at once |
| Publisher | the core only |
| Devices | subscribe and receive only; they never publish |
| Auth | mTLS with the device's own certificate; client id = its thing name |

A device is registered by the owner (one thing + certificate per device, see `docs/briefs/m6-beacon-infra.md`). The IoT policy lets a device connect as its own thing name and subscribe to `sirenus/signal`, nothing else.

## Fields

Strict envelope (`additionalProperties: false`). Every field is required.

| Field | Type | Meaning |
| --- | --- | --- |
| `schemaVersion` | `"0"` | Contract major version. Always `"0"` in the `v0/` folder. |
| `level` | `0` \| `1` \| `2` \| `3` | Light level, see [Levels](#levels). |
| `incidentId` | string, `^[A-Za-z0-9_-]{1,80}$` | The incident this state belongs to. Opaque to devices. |
| `seq` | integer, 1 to 2147483647 | The incident's timeline sequence counter when the core read the state. Grows within an incident, restarts for the next one. Fits a signed 32-bit integer. |
| `at` | RFC 3339, UTC, ends in `Z` | When the core published. For display and latency checks; devices order by `seq`, never by time. |

There is no `summary`, no `details`, no PII and nothing about people or tiers. The largest valid message is under 256 bytes.

## Levels

"Level" means severity 0–3, as everywhere in Sirenus. The pattern column is a suggestion for lights; each device decides how to show a level.

| Level | Meaning | Published today | Suggested light |
| --- | --- | --- | --- |
| 0 Quiet | incident closed | yes | green, steady |
| 1 Whisper | burn rate rising, no call | **no** (LATER) | yellow, slow breathe |
| 2 Awake | primary paged | yes | red blink |
| 3 Lost control | no ack, secondary paged | yes | red fast blink |

An ack does not change the level. The light stays at its level until the incident closes.

## Rules for devices

Third-party devices are responsible for these; the reference firmware follows them.

1. **Flash at most 3 times per second**, at any level.
2. **Order by `seq` within an incident.** Drop a message whose `incidentId` equals the last applied one and whose `seq` is lower. A message with a different `incidentId` is always applied, because `seq` restarts per incident.
3. **Ignore what you cannot read.** An invalid message or an unknown `schemaVersion` changes nothing; keep the current state.
4. **Empty payload means "no signal".** An empty retained message clears the topic (for example after a teardown). Show the same "no signal" state as before the first message.
5. **Offline must look different from every level.** When Wi-Fi or MQTT is down, show a distinct state. A dead link must never look like green.
6. **Re-subscribe after every reconnect.** The retained message then brings the device back to the right state, also after a power cycle.

## Rules for the core

1. Publish **the current state**, read again from the incident, not the level that was asked for. Reason: two steps can publish close together (a late level 3 after the level 0 of a close). Reading again means the last publish always carries the truth.
2. Publish after the timeline write commits. The timeline (`light_set`) stays the record; this message is only an effect, and a failed publish never fails the incident.
3. Publish with QoS 1 and the retained flag.

## Limits

- **One topic, one state.** If two incidents are open at once, the latest change wins. The composite alarm gives one page point, so the MVP has one open incident at a time. A later version can publish the highest level over open incidents.

## Example

```json
{
  "schemaVersion": "0",
  "level": 2,
  "incidentId": "inc-0mhj3k2a1-4f9c2b7e1d0a8c6b5e3f",
  "seq": 2,
  "at": "2026-11-19T08:15:42.317Z"
}
```

More examples are in `v0/examples/valid/`.

## Using the types

```ts
import type { DeviceSignalV0 } from "../../contracts/device-signal/v0/types";

const message: DeviceSignalV0 = { schemaVersion: "0", level: 0, incidentId, seq, at: new Date().toISOString() };
```

Validate at runtime with `v0/schema.json` and ajv's 2020-12 build (`ajv/dist/2020`) plus `ajv-formats`. Code that publishes or reads this message uses these types; never redefine the shape locally. Firmware cannot import them: it follows the field table and the rules above.

## Regenerating types and running tests

```bash
cd contracts/device-signal
npm install
npm run gen        # writes v0/types.ts from v0/schema.json; commit the result
npm run gen:check  # CI: fails if v0/types.ts is missing or stale
npm test           # vitest
```

## Versioning

- **Before merge:** while the v0 PR is open, `v0/` is edited in place.
- **After merge, a breaking change means a new major folder** (`v1/` with its own schema, examples, types and `schemaVersion: "1"`). The core may publish both versions on separate topics during a move; `v0/` stays until no device reads it.
- **Breaking** includes adding *any* field, even an optional one: the envelope is strict, so a device that validates would ignore the new message. Removing, renaming, tightening or changing the meaning of a field is breaking too. A change that only touches `description` text is not.
- **Both agents must be told** about every contract change: Kiro (services, firmware) and Claude Code (infra, `scripts/fake-device`, golden-path). Note it in the PR and in the next brief.
- The owner approves every change to `contracts/`.

## Open questions

1. **Several open incidents.** Publish the highest level over open incidents (and which `incidentId`, `seq`)? Not needed for the MVP; see [Limits](#limits).
2. **Calm mode and the thermal printer** (both LATER). Each needs new data (a calm flag, a print payload), so each is a `v1` or a separate topic, decided when built.
