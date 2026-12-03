# Live check: sirenus-mcp against the dev core

Run on 2026-12-03 through an MCP client over stdio (`npx tsx mcp/src/index.ts`), with the default AWS credential chain. Environment: `env = dev`, `call_mode = stub`, so no real phone call was placed. `confirmRealCall` was not used.

| Step | Tool | Result |
| --- | --- | --- |
| 1 | tool listing | `trigger_incident`, `get_timeline`, `ack_incident`, `resolve_incident` |
| 2 | `get_timeline` on a nonexistent id | `incident: null`, `events: []` |
| 3 | `trigger_incident` (level 2) | HTTP 202, incident `inc-0mx84hbgr-8cc4af3291a287526cfe` found by lock poll |
| 4 | `get_timeline` | status `open`; events 1 `opened`, 2 `light_set` (2), 3 `call_requested` (tier 1) |
| 5 | `ack_incident` (channel `web`) | HTTP 200, `acked`, tier 1 |
| 6 | `get_timeline` | event 4 `acked` (web, primary); incident `ack` set |
| 7 | `resolve_incident` | HTTP 202 |
| 8 | `get_timeline` | status `closed`, level 0; events 5 `light_set` (0), 6 `closed` |

Output carried no `phone` or `token` attributes (3.3, 5.2). Events came back in `seq` order 1 to 6 (3.1).

Not run: the `confirmRealCall` refusal against a `real` core (covered by the unit tests), and a missing-outputs-file error (covered by unit tests).
