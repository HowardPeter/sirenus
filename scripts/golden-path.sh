#!/usr/bin/env bash
# Golden path: replays golden-path steps 2, 3 and 5 and the resolve against the deployed core by
# calling the core HTTP API directly (no CloudWatch alarm, no infra/demo), for three branches: ack at
# tier 1, ack at tier 2, no ack. Prints PASS/FAIL per step plus alarm->light and alarm->call times,
# and exits non-zero on any FAIL.
#
# Light source (--light):
#   timeline  (default) the light_set timeline events. Connects to no device, so it can run next to
#             scripts/fake-device. It proves the core decided the light, not that a device got it.
#   iot       a real MQTT subscriber (scripts/fake-device probe, contracts/device-signal):
#               step 3   probe gets level 2 for the incident; alarm->light from its receivedAt
#               step 3b  a fresh `retained` subscriber gets level 2 (virtual power cycle)
#               step 4   tier2/none: probe gets level 3; tier1: no level 3
#               step 7   after resolve, probe gets level 0; a fresh `retained` subscriber too (7b)
#               probe    no `invalid` line (the core broke the contract); `offline` is only a warning
#             IoT Core allows one connection per client id (the thing name), so it disconnects any
#             other client of the same device. Run it before each milestone.
#   auto      iot if available, else WARN and timeline.
#
# M7: with the control room deployed, it also reads steps 5, 6 and 7 back through the web API, signed
# in as the shared demo account (scripts/add-operator.sh --demo). These checks change nothing.
# The WebSocket push is checked by hand.
#
# M8 (--drill <scenarioId>): real steps 1-7 on the demo app instead of the replay. Starts a Nightmare
# Drill through the drill API's IAM route, waits for the real incident (source.ref = the run's pageAlarmArn,
# opened in the run window), checks light + call, acks per --branch, ends the fault, waits for the
# close, then checks the drill left nothing behind (run ended, load gen DISABLED, fault flag expired,
# no running experiment, run settled) and prints MTTA/MTTR from the review. Takes ~6-8 min.
#
# Prerequisites: infra/core applied (infra/outputs/core.json written), scripts/seed-roster.sh run;
# for iot: the device in beacon_devices and `npm ci` in scripts/fake-device.
# Out of scope: real phone key presses and the physical beacon (tested by hand).
#
# Never prints credentials, tokens or signed headers. It reads SSM only for the demo account's
# password (web checks) and, through fake-device, the device cert (iot).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUTPUTS="$ROOT/infra/outputs/core.json"
TEMPLATE="$ROOT/contracts/incident-event/v0/examples/valid/manual-open-minimal.json"
BRANCH="tier1"
ALL=0
CHANNEL="web"
SLA_SECONDS=60
WEB=1
CONTEXT_INCIDENT=""
DEMO_USER="${DEMO_USER:-judge}"
FAKE_DEVICE="$ROOT/scripts/fake-device/src/main.ts"
LIGHT="timeline"
DEVICE="sim-1"
# Probe waits. Both count from node start, so they include SSM reads, the mTLS handshake and the
# subscribe: 3-8 s from a far region (e.g. Vietnam -> us-east-1). They never affect alarm->light,
# which comes from the probe's receivedAt. Override with GP_READY_SECONDS / GP_RETAINED_TIMEOUT.
READY_SECONDS="${GP_READY_SECONDS:-25}"
RETAINED_TIMEOUT="${GP_RETAINED_TIMEOUT:-20}"
DRILL=""
DEMO_OUTPUTS="$ROOT/infra/outputs/demo.json"

usage() {
  cat <<USAGE
Usage: $(basename "$0") [--outputs <file>] [--branch tier1|tier2|none | --all] [--channel web|phone]
       [--light timeline|iot|auto] [--device <name>] [--no-web] [--context-incident <id>]
       $(basename "$0") --drill <scenarioId> [--branch tier1|tier2|none] [--demo-outputs <file>] [...]

Replays golden-path steps 2 (page), 3 (light + call) and 5 (ack) against the deployed core via
the signed HTTP API, then resolves the incident (cleanup). With --light iot it also checks the
light of steps 3, 4 (fast red) and 7 (green) on an MQTT subscriber (scripts/fake-device probe).

  --outputs <file>  Core outputs (default infra/outputs/core.json).
  --branch B        tier1: ack at tier 1 (default); tier2: wait for escalation, ack at tier 2;
                    none: never ack, expect unacknowledged (level 3, tierStage exhausted).
  --all             Run tier1, tier2 and none in sequence.
  --channel C       Ack channel sent to the ack API: web (default) or phone. Only a label: the
                    script sends the ack itself, so don't press a key on the phone.
  --light L         timeline (default): check light_set events only, connect to no device;
                    iot: check a real MQTT subscriber (FAIL if unavailable);
                    auto: iot if available, else WARN and timeline.
                    iot and auto use the connection of --device and disconnect any other
                    fake-device running as the same device.
  --device <name>   Device used as the probe (default sim-1, an entry of beacon_devices).
  --no-web          Skip the control room (M7) checks. They are skipped anyway when
                    core.json has no M7 keys.
  --context-incident <id>
                    Also check that the context of this incident has log lines and CloudTrail
                    events. Use an incident of a real demo drill: the replayed incidents have
                    source "manual", so their context has no logs.
  --drill <id>      M8: run a real Nightmare Drill (scenario id, e.g. the-regex) on the demo app
                    instead of the replay: steps 1-7 with the real alarm, ~10-15 min. Needs
                    infra/demo applied with drill_enabled and the web checks (M7).
  --demo-outputs <file>
                    Demo outputs for --drill (default infra/outputs/demo.json).
  -h, --help        This text.

Prerequisites: apply infra/core, then run scripts/seed-roster.sh; for --light iot, register the
device in beacon_devices and run npm ci in scripts/fake-device.
Env: DEMO_USER, the shared demo account for the web checks (default judge).
     GP_READY_SECONDS (default 25), GP_RETAINED_TIMEOUT (default 20): IoT probe waits, seconds.
Needs: aws CLI v2, jq, curl >= 7.75 (--aws-sigv4), GNU date; for --light iot, Node >= 22.18.
Region: AWS_REGION / AWS_DEFAULT_REGION, else .region from the outputs file.
Out of scope: real phone key presses and the physical beacon (tested by hand).
USAGE
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --outputs)
      [[ -n "${2:-}" ]] || { echo "--outputs takes a file" >&2; exit 2; }
      OUTPUTS="$2"; shift 2 ;;
    --branch)
      case "${2:-}" in tier1|tier2|none) BRANCH="$2" ;; *) echo "--branch takes tier1, tier2 or none" >&2; exit 2 ;; esac
      shift 2 ;;
    --all) ALL=1; shift ;;
    --no-web) WEB=0; shift ;;
    --context-incident)
      [[ "${2:-}" =~ ^[A-Za-z0-9_-]{1,80}$ ]] || { echo "--context-incident takes an incident id" >&2; exit 2; }
      CONTEXT_INCIDENT="$2"; shift 2 ;;
    --channel)
      case "${2:-}" in web|phone) CHANNEL="$2" ;; *) echo "--channel takes web or phone" >&2; exit 2 ;; esac
      shift 2 ;;
    --light)
      case "${2:-}" in timeline|iot|auto) LIGHT="$2" ;; *) echo "--light takes timeline, iot or auto" >&2; exit 2 ;; esac
      shift 2 ;;
    --device)
      [[ "${2:-}" =~ ^[a-zA-Z0-9_-]{1,64}$ ]] || { echo "--device takes a name matching ^[a-zA-Z0-9_-]{1,64}\$" >&2; exit 2; }
      DEVICE="$2"; shift 2 ;;
    --drill)
      [[ "${2:-}" =~ ^[a-z0-9-]{1,64}$ ]] || { echo "--drill takes a scenario id (e.g. the-regex)" >&2; exit 2; }
      DRILL="$2"; shift 2 ;;
    --demo-outputs)
      [[ -n "${2:-}" ]] || { echo "--demo-outputs takes a file" >&2; exit 2; }
      DEMO_OUTPUTS="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done
for v in READY_SECONDS RETAINED_TIMEOUT; do
  [[ "${!v}" =~ ^[1-9][0-9]{0,2}$ ]] || { echo "GP_$v must be 1-999 seconds (got '${!v}')" >&2; exit 2; }
done
if [[ -n "$DRILL" && "$ALL" == 1 ]]; then
  echo "--drill runs one branch: use --branch, not --all" >&2; exit 2
fi

need() { command -v "$1" >/dev/null || { echo "missing dependency: $1" >&2; exit 1; }; }
need aws; need jq; need curl; need awk

date -u -d "2026-01-01T00:00:00.000Z" +%s%3N >/dev/null 2>&1 \
  || { echo "GNU date is required (date -d)" >&2; exit 1; }
curl_ver="$(curl --version | awk 'NR==1{print $2}')"
if [[ "$(printf '%s\n7.75.0\n' "$curl_ver" | sort -V | head -1)" != "7.75.0" ]]; then
  echo "curl >= 7.75 is required for --aws-sigv4 (found $curl_ver)" >&2; exit 1
fi

[[ -f "$OUTPUTS" ]] || { echo "missing $OUTPUTS: apply infra/core first" >&2; exit 1; }
OUTPUTS="$(cd "$(dirname "$OUTPUTS")" && pwd)/$(basename "$OUTPUTS")"
[[ -f "$TEMPLATE" ]] || { echo "missing event template $TEMPLATE" >&2; exit 1; }

REQUIRED_KEYS=(region ingest_url ack_url table_name state_machine_arn tier1_wait_seconds tier2_wait_seconds)
missing_keys=()
for k in "${REQUIRED_KEYS[@]}"; do
  jq -e --arg k "$k" '.[$k] != null and .[$k] != ""' "$OUTPUTS" >/dev/null || missing_keys+=("$k")
done
if [[ ${#missing_keys[@]} -gt 0 ]]; then
  echo "FAIL preflight: keys missing in $OUTPUTS: ${missing_keys[*]} (apply the M3 infra)" >&2
  exit 1
fi

out() { jq -r --arg k "$1" '.[$k]' "$OUTPUTS"; }
REGION="${AWS_REGION:-${AWS_DEFAULT_REGION:-$(out region)}}"
export AWS_REGION="$REGION"
INGEST_URL="$(out ingest_url)"
ACK_URL="$(out ack_url)"
TABLE="$(out table_name)"
SM_ARN="$(out state_machine_arn)"
TIER1_WAIT="$(out tier1_wait_seconds)"
TIER2_WAIT="$(out tier2_wait_seconds)"
STACK="${TABLE%-incidents}"

# M7 web checks: all four keys, or skip.
WEB_SKIP=""
for k in http_api_url user_pool_id user_pool_client_id demo_password_parameter; do
  jq -e --arg k "$k" '.[$k] != null and .[$k] != ""' "$OUTPUTS" >/dev/null \
    || WEB_SKIP="no $k in core outputs (M7 infra not applied)"
done
[[ "$WEB" == 1 ]] || WEB_SKIP="--no-web"
if [[ -n "$CONTEXT_INCIDENT" && -n "$WEB_SKIP" ]]; then
  echo "--context-incident needs the web checks: $WEB_SKIP" >&2; exit 2
fi
mapfile -t LOG_GROUPS < <(jq -r 'to_entries[] | select(.key | endswith("_log_group_name")) | .value' "$OUTPUTS")

WORK="$(mktemp -d)"

# ---------------------------------------------------------------- light source

# LIGHT_SOURCE: iot or timeline. LIGHT_NOTE: why (shown in the summary).
LIGHT_SOURCE="timeline"
LIGHT_NOTE=""

# iot_unavailable_reason: prints why the IoT probe cannot run, empty when it can.
iot_unavailable_reason() {
  if ! jq -e '.iot_endpoint | type == "string" and length > 0' "$OUTPUTS" >/dev/null; then
    echo "no iot_endpoint in $(basename "$OUTPUTS") (M6 infra not applied)"; return
  fi
  if ! jq -e --arg s "-$DEVICE" '(.beacon_devices // []) | any(endswith($s))' "$OUTPUTS" >/dev/null; then
    echo "device $DEVICE not in beacon_devices"; return
  fi
  if ! command -v node >/dev/null; then echo "node not found"; return; fi
  if ! node -e 'const [a, b] = process.versions.node.split(".").map(Number);
                process.exit(a > 22 || (a === 22 && b >= 18) ? 0 : 1)' 2>/dev/null; then
    echo "Node $(node --version) < 22.18 (type stripping)"; return
  fi
  if [[ ! -f "$FAKE_DEVICE" ]]; then echo "missing scripts/fake-device/src/main.ts"; return; fi
  if [[ ! -d "$ROOT/scripts/fake-device/node_modules" ]]; then
    echo "scripts/fake-device not installed (run npm ci there)"; return
  fi
}

choose_light_source() {
  local why
  if [[ "$LIGHT" == "timeline" ]]; then
    LIGHT_SOURCE="timeline"; LIGHT_NOTE="light_set timeline (device not checked; use --light iot)"; return 0
  fi
  why="$(iot_unavailable_reason)"
  if [[ -z "$why" ]]; then
    LIGHT_SOURCE="iot"; LIGHT_NOTE="IoT ($DEVICE)"; return 0
  fi
  if [[ "$LIGHT" == "iot" ]]; then
    echo "FAIL preflight: --light iot, but $why" >&2; exit 1
  fi
  LIGHT_SOURCE="timeline"; LIGHT_NOTE="light_set (fallback: $why)"
  echo "WARN light source: $why; falling back to light_set timeline checks" >&2
}

# ---------------------------------------------------------------- helpers

log() { printf '%s  %s\n' "$(date -u +%H:%M:%S)" "$*"; }
now_iso() { date -u +%Y-%m-%dT%H:%M:%S.%3NZ; }
iso_ms() { date -u -d "$1" +%s%3N; }
# Seconds from $1 to $2 (ISO 8601), one decimal.
secs_between() { awk -v a="$(iso_ms "$1")" -v b="$(iso_ms "$2")" 'BEGIN { printf "%.1f", (b - a) / 1000 }'; }
deadline_in() { echo $(( $(date +%s) + $1 )); }
past() { (( $(date +%s) >= $1 )); }

load_credentials() {
  local env_lines
  env_lines="$(aws configure export-credentials --format env 2>/dev/null)" || return 1
  eval "$env_lines"
  [[ -n "${AWS_ACCESS_KEY_ID:-}" && -n "${AWS_SECRET_ACCESS_KEY:-}" ]]
}

# signed_post <url> <json body>: sets HTTP_STATUS and HTTP_BODY. Credentials go to curl through a
# config on stdin, so they never appear in argv, output or the process list.
HTTP_STATUS=""
HTTP_BODY=""
signed_post() { signed_request POST "$1" "$2"; }
signed_get() { signed_request GET "$1"; }

# signed_request <method> <url> [json body]
signed_request() {
  local method="$1" url="$2" data=()
  if [[ "$method" == "POST" ]]; then
    printf '%s' "$3" >"$WORK/req.json"
    data=(-H 'content-type: application/json' --data-binary @"$WORK/req.json")
  fi
  : >"$WORK/resp.json"
  HTTP_STATUS="$(
    {
      printf 'aws-sigv4 = "aws:amz:%s:execute-api"\n' "$REGION"
      printf 'user = "%s:%s"\n' "$AWS_ACCESS_KEY_ID" "$AWS_SECRET_ACCESS_KEY"
      if [[ -n "${AWS_SESSION_TOKEN:-}" ]]; then
        printf 'header = "x-amz-security-token: %s"\n' "$AWS_SESSION_TOKEN"
      fi
    } | curl -sS -K - --max-time 30 -X "$method" "${data[@]}" \
      -o "$WORK/resp.json" -w '%{http_code}' "$url"
  )" || { HTTP_STATUS="000"; HTTP_BODY=""; return 1; }
  HTTP_BODY="$(cat "$WORK/resp.json")"
}

# web_login: sets WEB_TOKEN (access token of the demo account). The password and the token stay in
# private temp files, variables and stdin, so they never appear in argv or output. The token lasts
# 1 h and is renewed after 45 min (--all can run long).
WEB_TOKEN=""
WEB_TOKEN_AT=0
web_login() {
  local param
  (( $(date +%s) - WEB_TOKEN_AT < 2700 )) && [[ -n "$WEB_TOKEN" ]] && return 0
  param="$(out demo_password_parameter)"
  (
    umask 077
    aws ssm get-parameter --with-decryption --name "$param" --query Parameter.Value --output text \
      | jq -Rs --arg p "$(out user_pool_id)" --arg c "$(out user_pool_client_id)" --arg u "$DEMO_USER" \
        '{UserPoolId: $p, ClientId: $c, AuthFlow: "ADMIN_USER_PASSWORD_AUTH",
          AuthParameters: {USERNAME: $u, PASSWORD: rtrimstr("\n")}}' >"$WORK/auth.json"
  ) || { rm -f "$WORK/auth.json"; return 1; }
  WEB_TOKEN="$(aws cognito-idp admin-initiate-auth --cli-input-json "file://$WORK/auth.json" \
    --query AuthenticationResult.AccessToken --output text)" || WEB_TOKEN=""
  rm -f "$WORK/auth.json"
  [[ -n "$WEB_TOKEN" && "$WEB_TOKEN" != "None" ]] || { WEB_TOKEN=""; return 1; }
  WEB_TOKEN_AT="$(date +%s)"
}

# web_get <path>: GET with the demo token, sets HTTP_STATUS and HTTP_BODY.
web_get() {
  : >"$WORK/resp.json"
  HTTP_STATUS="$(
    printf 'header = "authorization: Bearer %s"\n' "$WEB_TOKEN" \
      | curl -sS -K - --max-time 30 -o "$WORK/resp.json" -w '%{http_code}' "$(out http_api_url)$1"
  )" || { HTTP_STATUS="000"; HTTP_BODY=""; return 1; }
  HTTP_BODY="$(cat "$WORK/resp.json")"
}

# DynamoDB JSON -> plain JSON.
UNDDB='def unddb:
  if type != "object" then .
  elif has("S") then .S
  elif has("N") then (.N | tonumber)
  elif has("BOOL") then .BOOL
  elif has("NULL") then null
  elif has("M") then (.M | map_values(unddb))
  elif has("L") then (.L | map(unddb))
  elif has("SS") then .SS
  elif has("NS") then (.NS | map(tonumber))
  else . end;'

# ddb_get <pk> <sk>: prints the item as plain JSON, {} if absent. Non-zero on AWS error.
ddb_get() {
  local key resp
  key="$(jq -cn --arg pk "$1" --arg sk "$2" '{pk: {S: $pk}, sk: {S: $sk}}')"
  resp="$(aws dynamodb get-item --table-name "$TABLE" --key "$key" --consistent-read --output json)" || return 1
  [[ -n "$resp" ]] || resp='{}'
  jq -c "$UNDDB"' (.Item // {}) | map_values(unddb)' <<<"$resp"
}

# timeline_fetch: sets TIMELINE to the incident's E# events (plain JSON array, by seq).
TIMELINE="[]"
timeline_fetch() {
  local vals resp
  vals="$(jq -cn --arg pk "$INCIDENT_ID" '{":pk": {S: $pk}, ":p": {S: "E#"}}')"
  resp="$(aws dynamodb query --table-name "$TABLE" --consistent-read \
    --key-condition-expression 'pk = :pk AND begins_with(sk, :p)' \
    --expression-attribute-values "$vals" --output json)" || return 1
  TIMELINE="$(jq -c "$UNDDB"' [(.Items // [])[] | map_values(unddb)] | sort_by(.seq)' <<<"$resp")"
}

# wait_timeline <timeout s> <jq condition on the event array>
wait_timeline() {
  local dl
  dl="$(deadline_in "$1")"
  while :; do
    if timeline_fetch && jq -e "$2" <<<"$TIMELINE" >/dev/null; then return 0; fi
    past "$dl" && return 1
    sleep 1
  done
}

# first_at <jq select condition>: `at` of the first matching event, empty if none.
first_at() { jq -r "first(.[] | select($1)) | .at // empty" <<<"$TIMELINE"; }

execution_status() {
  aws stepfunctions describe-execution --execution-arn "$EXEC_ARN" --query status --output text 2>/dev/null
}

# ack: POST the ack, retrying 409 not_waiting up to 5 times 1 s apart (call_requested is written
# before the wait token is stored).
ack() {
  local body attempt
  body="$(jq -cn --arg id "$INCIDENT_ID" --arg ch "$CHANNEL" '{incidentId: $id, channel: $ch}')"
  for attempt in 1 2 3 4 5 6; do
    signed_post "$ACK_URL" "$body" || return 1
    [[ "$HTTP_STATUS" == "409" ]] || return 0
    if [[ "$attempt" -lt 6 ]]; then
      log "ack: 409 not_waiting, retry $attempt/5"
      sleep 1
    fi
  done
  return 0
}

# ---------------------------------------------------------------- IoT probe (scripts/fake-device)
# Interface fixed by docs/briefs/m6-fake-device.md "CLI": probe writes JSON Lines to stdout
# (ready, level, drop, invalid, no-signal, offline); retained writes exactly one line.

PROBE_PID=""
PROBE_OUT=""
PROBE_ERR=""

fake_device() { # <mode> [args...]
  (cd "$ROOT" && exec node "$FAKE_DEVICE" "$@")
}

# probe_events <jq filter>: parsed probe lines passing the filter (partial last line skipped).
probe_events() {
  [[ -s "$PROBE_OUT" ]] || return 0
  jq -cR --arg id "$INCIDENT_ID" "fromjson? | objects | select($1)" "$PROBE_OUT" 2>/dev/null || true
}

# probe_first <level>: receivedAt of the first level line of this incident, empty if none.
probe_first() {
  probe_events ".event == \"level\" and .incidentId == \$id and .level == $1" \
    | head -n 1 | jq -r '.receivedAt // empty'
}

probe_alive() { [[ -n "$PROBE_PID" ]] && kill -0 "$PROBE_PID" 2>/dev/null; }

# wait_probe <timeout s> <level>: sets PROBE_AT to the receivedAt of the level, non-zero on timeout.
PROBE_AT=""
wait_probe() {
  local dl
  dl="$(deadline_in "$1")"
  while :; do
    PROBE_AT="$(probe_first "$2")"
    [[ -n "$PROBE_AT" ]] && return 0
    past "$dl" && return 1
    probe_alive || { PROBE_AT="$(probe_first "$2")"; [[ -n "$PROBE_AT" ]]; return; }
    sleep 1
  done
}

# start_probe <branch> [resume]: starts fake-device probe, waits for ready. Records a step.
# With resume, appends to the branch's probe log (earlier lines stay countable) and waits for a
# new ready line.
# The MQTT client id is the thing name, so IoT Core allows one connection per device: a second
# client (check_retained) disconnects the first. Callers stop the probe before check_retained.
start_probe() {
  local name="probe ready ($DEVICE)" dl timeout readies=0
  PROBE_OUT="$WORK/probe-$1.jsonl"
  PROBE_ERR="$WORK/probe-$1.err"
  if [[ "${2:-}" == "resume" ]]; then
    name="probe resumed ($DEVICE)"
    readies="$(probe_events '.event == "ready"' | wc -l)"
  else
    : >"$PROBE_OUT"; : >"$PROBE_ERR"
  fi
  # Covers the longest branch (none) plus resolve; golden-path stops it earlier.
  timeout=$(( TIER1_WAIT + TIER2_WAIT + 240 ))
  # Not via fake_device: `fn &` forks a subshell that forks node again, so $! would be the
  # wrapper and TERM would orphan node (it keeps the client id and kicks later clients).
  # `( ... exec node ) &` makes $! the node process itself.
  (cd "$ROOT" && exec node "$FAKE_DEVICE" probe --name "$DEVICE" --outputs "$OUTPUTS" --timeout "$timeout") \
    >>"$PROBE_OUT" 2>>"$PROBE_ERR" &
  PROBE_PID=$!
  dl="$(deadline_in "$READY_SECONDS")"
  while :; do
    if (( $(probe_events '.event == "ready"' | wc -l) > readies )); then
      record "$name" PASS "subscribed to $(jq -r '.signal_topic // "sirenus/signal"' "$OUTPUTS")"
      return 0
    fi
    if ! probe_alive; then
      record "$name" FAIL "probe exited before ready: $(tail -n 1 "$PROBE_ERR" 2>/dev/null)"; return 1
    fi
    if past "$dl"; then
      record "$name" FAIL "no ready within ${READY_SECONDS}s: $(tail -n 1 "$PROBE_ERR" 2>/dev/null)"; return 1
    fi
    sleep 0.5
  done
}

stop_probe() {
  [[ -n "$PROBE_PID" ]] || return 0
  kill -TERM "$PROBE_PID" 2>/dev/null || true
  wait "$PROBE_PID" 2>/dev/null || true
  PROBE_PID=""
}

# check_retained <step name> <level...>: a fresh subscriber (power cycle) must get one of the
# levels for this incident, as a retained message.
check_retained() {
  local name="$1" line levels
  shift
  levels="$(printf '%s\n' "$@" | jq -sc '.')"
  line="$(fake_device retained --name "$DEVICE" --outputs "$OUTPUTS" --timeout "$RETAINED_TIMEOUT" \
    2>"$WORK/retained.err" | head -n 1 || true)"
  if [[ -z "$line" ]]; then
    record "$name" FAIL "no retained message within ${RETAINED_TIMEOUT}s: $(tail -n 1 "$WORK/retained.err" 2>/dev/null)"
    return 1
  fi
  if jq -e --arg id "$INCIDENT_ID" --argjson ls "$levels" \
      '.event == "level" and .incidentId == $id and (.level as $l | $ls | index($l)) != null and .retained == true' \
      <<<"$line" >/dev/null 2>&1; then
    record "$name" PASS "fresh subscriber got retained level $(jq -r '.level' <<<"$line") seq $(jq -r '.seq' <<<"$line")"
    return 0
  fi
  record "$name" FAIL "expected retained level $(IFS=/; echo "$*") for this incident, got $line"
  return 1
}

# step_probe_health: after the branch, no invalid line; offline lines are a warning only.
step_probe_health() {
  local name="probe health" invalid offline drops
  invalid="$(probe_events '.event == "invalid"' | wc -l)"
  offline="$(probe_events '.event == "offline"' | wc -l)"
  drops="$(probe_events '.event == "drop" and .incidentId == $id' | wc -l)"
  if (( invalid > 0 )); then
    record "$name" FAIL "$invalid invalid message(s) on the topic: the core broke contracts/device-signal"
    return 1
  fi
  if (( offline > 0 )); then
    record "$name" PASS "WARN $offline offline event(s) during the run; $drops seq drop(s)"
  else
    record "$name" PASS "no invalid message, no offline, $drops seq drop(s)"
  fi
}

# ---------------------------------------------------------------- per-branch state

STEP_NAMES=()
STEP_RESULTS=()
STEP_DETAILS=()
record() {
  STEP_NAMES+=("$1"); STEP_RESULTS+=("$2"); STEP_DETAILS+=("$3")
  log "$2  $1: $3"
}

reset_state() {
  STEP_NAMES=(); STEP_RESULTS=(); STEP_DETAILS=()
  RUN_ID="$(date -u +%Y%m%dT%H%M%SZ)-$(od -An -N3 -tx1 /dev/urandom | tr -d ' \n')"
  DEDUP_KEY="manual:golden-path:$RUN_ID"
  INCIDENT_ID=""
  EXEC_ARN=""
  OPEN_SENT=0
  CLEANED=1
  OPEN_AT=""
  LIGHT_SECS="-"
  CALL_SECS="-"
  TIMELINE="[]"
  PROBE_OUT=""
  PROBE_ERR=""
  PROBE_AT=""
}

open_body() { # <eventId> <occurredAt>
  jq -c --arg e "$1" --arg d "$DEDUP_KEY" --arg t "$2" \
    '.eventId = $e | .dedupKey = $d | .occurredAt = $t' "$TEMPLATE"
}

resolve_body() { # <eventId> <occurredAt>
  jq -c --arg e "$1" --arg d "$DEDUP_KEY" --arg t "$2" \
    '.action = "resolve" | del(.level) | .eventId = $e | .dedupKey = $d | .occurredAt = $t
     | .summary = "Golden path cleanup: resolved by scripts/golden-path."' "$TEMPLATE"
}

# ---------------------------------------------------------------- steps

step_preflight() {
  local r1 r2
  if ! load_credentials; then
    record "preflight" FAIL "no AWS credentials (aws configure export-credentials failed)"; return 1
  fi
  if ! r1="$(ddb_get ROSTER 'TIER#1')" || ! r2="$(ddb_get ROSTER 'TIER#2')"; then
    record "preflight" FAIL "cannot read table $TABLE"; return 1
  fi
  if [[ "$r1" == "{}" || "$r2" == "{}" ]]; then
    record "preflight" FAIL "ROSTER TIER#1/TIER#2 missing: run scripts/seed-roster.sh"; return 1
  fi
  record "preflight" PASS "stack $STACK, region $REGION, waits tier1=${TIER1_WAIT}s tier2=${TIER2_WAIT}s, roster ok"
}

step_page() {
  local name="step 2 page" open1 open2 lock dl id2 opened st
  OPEN_AT="$(now_iso)"
  open1="$(open_body "golden-path-$RUN_ID-open" "$OPEN_AT")"
  if ! signed_post "$INGEST_URL" "$open1" || [[ "$HTTP_STATUS" != "202" ]]; then
    record "$name" FAIL "open: expected 202, got $HTTP_STATUS $HTTP_BODY"; return 1
  fi
  OPEN_SENT=1; CLEANED=0

  dl="$(deadline_in 10)"
  while :; do
    lock="$(ddb_get "KEY#$DEDUP_KEY" STATE || echo '{}')"
    INCIDENT_ID="$(jq -r '.openIncidentId // empty' <<<"$lock")"
    [[ -n "$INCIDENT_ID" ]] && break
    past "$dl" && { record "$name" FAIL "no openIncidentId on the dedup lock after 10 s"; return 1; }
    sleep 1
  done
  EXEC_ARN="${SM_ARN/:stateMachine:/:execution:}:$INCIDENT_ID"
  log "incident $INCIDENT_ID"

  if ! signed_post "$INGEST_URL" "$open1" || [[ "$HTTP_STATUS" != "202" ]]; then
    record "$name" FAIL "re-POST of the same open: expected 202, got $HTTP_STATUS $HTTP_BODY"; return 1
  fi
  open2="$(open_body "golden-path-$RUN_ID-open2" "$(now_iso)")"
  if ! signed_post "$INGEST_URL" "$open2" || [[ "$HTTP_STATUS" != "202" ]]; then
    record "$name" FAIL "second open, same dedupKey: expected 202, got $HTTP_STATUS $HTTP_BODY"; return 1
  fi

  lock="$(ddb_get "KEY#$DEDUP_KEY" STATE || echo '{}')"
  id2="$(jq -r '.openIncidentId // empty' <<<"$lock")"
  if [[ "$id2" != "$INCIDENT_ID" ]]; then
    record "$name" FAIL "openIncidentId changed after duplicate opens: $INCIDENT_ID -> ${id2:-<none>}"; return 1
  fi
  if ! timeline_fetch; then record "$name" FAIL "cannot query the timeline"; return 1; fi
  opened="$(jq '[.[] | select(.type == "opened")] | length' <<<"$TIMELINE")"
  if [[ "$opened" != "1" ]]; then
    record "$name" FAIL "expected exactly 1 opened event, found $opened"; return 1
  fi
  st="$(execution_status || true)"
  if [[ "$st" != "RUNNING" && "$st" != "SUCCEEDED" ]]; then
    record "$name" FAIL "execution status ${st:-<not found>} (expected RUNNING)"; return 1
  fi
  record "$name" PASS "3 opens -> 202 x3, 1 incident, 1 opened event, execution $st"
}

step_light_call() {
  local name="step 3 light+call" light_at call_at
  if ! wait_timeline "$SLA_SECONDS" \
    'any(.[]; .type == "light_set" and .lightLevel == 2) and any(.[]; .type == "call_requested" and .tier == 1)'; then
    light_at="$(first_at '.type == "light_set" and .lightLevel == 2')"
    call_at="$(first_at '.type == "call_requested" and .tier == 1')"
    record "$name" FAIL "after ${SLA_SECONDS}s: light_set 2 ${light_at:-missing}, call_requested tier 1 ${call_at:-missing}"
    return 1
  fi
  light_at="$(first_at '.type == "light_set" and .lightLevel == 2')"
  call_at="$(first_at '.type == "call_requested" and .tier == 1')"
  CALL_SECS="$(secs_between "$OPEN_AT" "$call_at")"
  local src="light_set" extra=""
  if [[ "$LIGHT_SOURCE" == "iot" ]]; then
    # light_set 2 is committed; the publish follows it. Allow what is left of the SLA, at least 5 s.
    local left=$(( SLA_SECONDS - ${CALL_SECS%.*} ))
    (( left < 5 )) && left=5
    if ! wait_probe "$left" 2; then
      record "$name" FAIL "light_set 2 at $light_at, but $DEVICE got no level 2 for the incident (alarm->call ${CALL_SECS}s)"
      return 1
    fi
    LIGHT_SECS="$(secs_between "$OPEN_AT" "$PROBE_AT")"
    src="IoT $DEVICE"
    # Lambda clock vs local clock: approximate.
    extra=", light_set->device ~$(secs_between "$light_at" "$PROBE_AT")s"
  else
    LIGHT_SECS="$(secs_between "$OPEN_AT" "$light_at")"
  fi
  if awk -v l="$LIGHT_SECS" -v c="$CALL_SECS" -v s="$SLA_SECONDS" 'BEGIN { exit !(l >= s || c >= s) }'; then
    record "$name" FAIL "alarm->light ${LIGHT_SECS}s ($src), alarm->call ${CALL_SECS}s (limit < ${SLA_SECONDS}s)"; return 1
  fi
  record "$name" PASS "alarm->light ${LIGHT_SECS}s ($src), alarm->call ${CALL_SECS}s$extra"
}

# step 3b: power cycle at level 2. On tier2/none the escalation may already have set level 3.
# The probe is stopped for the check (one connection per client id) and resumed after it.
step_retained_open() {
  local rc=0
  [[ "$LIGHT_SOURCE" == "iot" ]] || return 0
  stop_probe
  if [[ "$1" == "tier1" ]]; then
    check_retained "step 3b power cycle (IoT)" 2 || rc=1
  else
    check_retained "step 3b power cycle (IoT)" 2 3 || rc=1
  fi
  start_probe "$1" resume || rc=1
  return "$rc"
}

# step 4 (IoT): tier2/none must show level 3 on the device.
step_fast_red() {
  local name="step 4 fast red (IoT)"
  [[ "$LIGHT_SOURCE" == "iot" ]] || return 0
  if ! wait_probe 30 3; then
    record "$name" FAIL "light_set 3 committed, but $DEVICE got no level 3 within 30 s"; return 1
  fi
  record "$name" PASS "level 3 at alarm+$(secs_between "$OPEN_AT" "$PROBE_AT")s"
}

# step 4 (IoT), tier1: acked at tier 1, the execution has ended, so level 3 must never show.
step_no_escalation() {
  local name="step 4 no escalation (IoT)"
  [[ "$LIGHT_SOURCE" == "iot" ]] || return 0
  if [[ -n "$(probe_first 3)" ]]; then
    record "$name" FAIL "acked at tier 1, but $DEVICE got level 3"; return 1
  fi
  record "$name" PASS "acked at tier 1, no level 3 on $DEVICE"
}

# expect_ack <tier>: ack via the API, then expect the acked event.
expect_ack() {
  local tier="$1" name="step 5 ack (tier $1, $CHANNEL)" res rtier
  if ! ack; then record "$name" FAIL "ack request failed (curl)"; return 1; fi
  res="$(jq -r '.result // empty' <<<"$HTTP_BODY" 2>/dev/null || true)"
  rtier="$(jq -r '.tier // empty' <<<"$HTTP_BODY" 2>/dev/null || true)"
  if [[ "$HTTP_STATUS" != "200" || "$res" != "acked" || "$rtier" != "$tier" ]]; then
    record "$name" FAIL "expected 200 acked tier $tier, got $HTTP_STATUS $HTTP_BODY"; return 1
  fi
  if ! wait_timeline 10 "any(.[]; .type == \"acked\" and .tier == $tier and .channel == \"$CHANNEL\")"; then
    record "$name" FAIL "200 acked, but no acked event with tier $tier and channel $CHANNEL"; return 1
  fi
  record "$name" PASS "200 acked tier $tier, acked event (channel $CHANNEL)"
}

step_branch() {
  local name inc
  case "$1" in
    tier1)
      expect_ack 1 ;;
    tier2)
      name="tier 2 escalation"
      if ! wait_timeline $(( TIER1_WAIT + 30 )) \
        'any(.[]; .type == "escalated") and any(.[]; .type == "light_set" and .lightLevel == 3) and any(.[]; .type == "call_requested" and .tier == 2)'; then
        record "$name" FAIL "no escalated + light_set 3 + call_requested tier 2 within $(( TIER1_WAIT + 30 ))s"; return 1
      fi
      record "$name" PASS "escalated, light_set 3, call_requested tier 2"
      step_fast_red || return 1
      expect_ack 2 ;;
    none)
      name="no-ack outcome"
      if ! wait_timeline $(( TIER1_WAIT + TIER2_WAIT + 45 )) 'any(.[]; .type == "unacknowledged")'; then
        record "$name" FAIL "no unacknowledged event within $(( TIER1_WAIT + TIER2_WAIT + 45 ))s"; return 1
      fi
      inc="$(ddb_get "$INCIDENT_ID" INCIDENT || echo '{}')"
      if ! jq -e '.level == 3 and .tierStage == "exhausted"' <<<"$inc" >/dev/null; then
        record "$name" FAIL "unacknowledged, but incident $(jq -c '{level, tierStage}' <<<"$inc") (expected level 3, exhausted)"
        return 1
      fi
      record "$name" PASS "unacknowledged, level 3, tierStage exhausted, no ack sent"
      step_fast_red ;;
  esac
}

step_execution() {
  local name="execution" dl st
  dl="$(deadline_in 30)"
  while :; do
    st="$(execution_status || true)"
    [[ "$st" == "SUCCEEDED" ]] && { record "$name" PASS "SUCCEEDED"; return 0; }
    if [[ "$st" == "FAILED" || "$st" == "TIMED_OUT" || "$st" == "ABORTED" ]] || past "$dl"; then
      record "$name" FAIL "status ${st:-<not found>} (expected SUCCEEDED within 30 s)"; return 1
    fi
    sleep 1
  done
}

# ---------------------------------------------------------------- web checks (M7, read-only)

web_ready() { # <step name>: records SKIP or FAIL and returns 1 when the web cannot be checked.
  if [[ -n "$WEB_SKIP" ]]; then record "$1" SKIP "$WEB_SKIP"; return 1; fi
  if ! web_login; then
    record "$1" FAIL "cannot sign in as $DEMO_USER: run scripts/add-operator.sh --demo $DEMO_USER"; return 1
  fi
}

# Step 5: the incident read shows the ack with its channel (or no ack on the none branch).
step_web_incident() {
  local name="step 5 web incident" cond
  web_ready "$name" || return 0
  if ! web_get "/v0/incidents/$INCIDENT_ID" || [[ "$HTTP_STATUS" != "200" ]]; then
    record "$name" FAIL "expected 200, got $HTTP_STATUS"; return 0
  fi
  if [[ "$1" == "none" ]]; then
    cond='any(.timeline[]; .type == "unacknowledged") and (any(.timeline[]; .type == "acked") | not)'
  else
    cond="any(.timeline[]; .type == \"acked\" and .channel == \"$CHANNEL\")"
  fi
  if ! jq -e "$cond" <<<"$HTTP_BODY" >/dev/null 2>&1; then
    record "$name" FAIL "200, but the timeline does not match branch $1 (channel $CHANNEL)"; return 0
  fi
  record "$name" PASS "timeline matches branch $1"
}

# Section names: the brief says cloudTrail, web/src/data/data-source.ts says cloudtrail.
TRAIL='(.cloudtrail // .cloudTrail)'

# Step 6 on the replayed incident: source "manual" has no logs section, only CloudTrail (the core
# works without a client alarm).
step_web_context() {
  local name="step 6 web context" st
  web_ready "$name" || return 0
  if ! web_get "/v0/incidents/$INCIDENT_ID/context" || [[ "$HTTP_STATUS" != "200" ]]; then
    record "$name" FAIL "expected 200, got $HTTP_STATUS"; return 0
  fi
  st="$(jq -r "$TRAIL.status // \"missing\"" <<<"$HTTP_BODY" 2>/dev/null || echo unreadable)"
  if ! jq -e '.logs == null' <<<"$HTTP_BODY" >/dev/null 2>&1; then
    record "$name" FAIL "a manual incident has a logs section"; return 0
  fi
  # A CloudTrail throttle (2 lookups/s per account) is a valid section status.
  if [[ "$st" != "ok" && "$st" != "throttled" ]]; then
    record "$name" FAIL "CloudTrail section status $st"; return 0
  fi
  record "$name" PASS "no logs section (manual source), CloudTrail $st"
}

# Step 7, after the close: the review lists the incident with MTTR, and with MTTA when it was acked.
step_web_review() {
  local name="step 7 web review" dl cond
  web_ready "$name" || return 0
  # Metric keys are mttaMs (services) or mttaSeconds (web); accept either, as a number.
  cond='first(.. | objects | select(.incidentId? == $id)) as $i
    | def metric($p): any($i | .. | objects | to_entries[]; (.key | startswith($p)) and (.value | type) == "number");
      metric("mttr") and (if $acked then metric("mtta") else (metric("mtta") | not) end)'
  dl="$(deadline_in 15)"
  while :; do
    if web_get "/v0/review?limit=50" && [[ "$HTTP_STATUS" == "200" ]] \
      && jq -e --arg id "$INCIDENT_ID" --argjson acked "$([[ "$1" == none ]] && echo false || echo true)" \
        "$cond" <<<"$HTTP_BODY" >/dev/null 2>&1; then
      record "$name" PASS "incident listed, MTTR$([[ "$1" == none ]] || echo ' and MTTA') present"; return 0
    fi
    past "$dl" && { record "$name" FAIL "incident or its metrics not in the review after 15 s (HTTP $HTTP_STATUS)"; return 0; }
    sleep 2
  done
}

# Step 6 with real data: an incident of a demo drill, given by --context-incident. Prints PASS/FAIL.
check_context_incident() {
  local logs trail
  if ! web_login; then echo "FAIL  context of $CONTEXT_INCIDENT: cannot sign in as $DEMO_USER"; return 1; fi
  if ! web_get "/v0/incidents/$CONTEXT_INCIDENT/context" || [[ "$HTTP_STATUS" != "200" ]]; then
    echo "FAIL  context of $CONTEXT_INCIDENT: expected 200, got $HTTP_STATUS"; return 1
  fi
  logs="$(jq '.logs.lines // [] | length' <<<"$HTTP_BODY" 2>/dev/null || echo 0)"
  trail="$(jq "$TRAIL.events // [] | length" <<<"$HTTP_BODY" 2>/dev/null || echo 0)"
  if (( logs == 0 || trail == 0 )); then
    echo "FAIL  context of $CONTEXT_INCIDENT: $logs log line(s), $trail CloudTrail event(s) (CloudTrail can lag several minutes)"
    return 1
  fi
  echo "PASS  context of $CONTEXT_INCIDENT: $logs log line(s), $trail CloudTrail event(s)"
}

cleanup() {
  local name="cleanup" body dl inc
  [[ "$OPEN_SENT" == 1 && "$CLEANED" == 0 ]] || return 0
  CLEANED=1
  body="$(resolve_body "golden-path-$RUN_ID-resolve" "$(now_iso)")"
  if ! signed_post "$INGEST_URL" "$body" || [[ "$HTTP_STATUS" != "202" ]]; then
    record "$name" FAIL "resolve: expected 202, got $HTTP_STATUS $HTTP_BODY"; return 1
  fi
  if [[ -z "$INCIDENT_ID" ]]; then
    record "$name" PASS "resolve sent (incident id unknown, closure not checked)"; return 0
  fi
  if ! wait_timeline 15 \
    '(first(.[] | select(.type == "light_set" and .lightLevel == 0) | .seq) // null) as $l
     | (first(.[] | select(.type == "closed") | .seq) // null) as $c
     | $l != null and $c != null and $c > $l'; then
    record "$name" FAIL "no light_set 0 followed by closed within 15 s"; return 1
  fi
  dl="$(deadline_in 5)"
  while :; do
    inc="$(ddb_get "$INCIDENT_ID" INCIDENT || echo '{}')"
    jq -e '.status == "closed"' <<<"$inc" >/dev/null && break
    past "$dl" && { record "$name" FAIL "incident status $(jq -r '.status // "?"' <<<"$inc") (expected closed)"; return 1; }
    sleep 1
  done
  record "$name" PASS "resolve 202, light_set 0, closed, status closed"
}

# step 7 (IoT), after the close: green, and green for a device that boots now (the race in the M6
# brief: a late level 3 publish after close must not leave the retained state red).
# Not part of cleanup, so an abort does not wait for the device and the web review still runs.
step_green() {
  local name="step 7 green (IoT)"
  [[ "$LIGHT_SOURCE" == "iot" && "$OPEN_SENT" == 1 && -n "$INCIDENT_ID" ]] || return 0
  probe_alive || [[ -n "$(probe_first 0)" ]] || {
    record "$name" FAIL "probe not running: $(tail -n 1 "$PROBE_ERR" 2>/dev/null)"; return 1; }
  if ! wait_probe 15 0; then
    record "$name" FAIL "closed, but $DEVICE got no level 0 within 15 s"; return 1
  fi
  record "$name" PASS "level 0 at alarm+$(secs_between "$OPEN_AT" "$PROBE_AT")s"
  stop_probe
  check_retained "step 7b power cycle (IoT)" 0
}

# ---------------------------------------------------------------- M8 drill (--drill)
# Real steps 1-7: the drill breaks checkout, the real page alarm opens the incident. The incident is
# found through the web read (source.ref = page alarm ARN, occurredAt in the run window), so the web
# checks are required. Reads demo outputs for the drill API and the leftovers check.

DRILL_RUN_ID=""
DRILL_ENDED=1
DRILL_RUN="{}"
MTTA_SECS="-"
MTTR_SECS="-"

dout() { jq -r --arg k "$1" '.[$k] // empty' "$DEMO_OUTPUTS"; }

drill_get_run() { # sets DRILL_RUN from GET /v0/drills/{runId}; non-zero on error
  signed_get "$DRILL_API/v0/drills/$DRILL_RUN_ID" && [[ "$HTTP_STATUS" == "200" ]] || return 1
  DRILL_RUN="$HTTP_BODY"
}

drill_end() { # POST End fault; sets HTTP_STATUS/HTTP_BODY
  signed_post "$DRILL_API/v0/drills/$DRILL_RUN_ID/end" '{}'
}

step_drill_preflight() {
  local name="drill preflight" k missing=()
  [[ -f "$DEMO_OUTPUTS" ]] || { record "$name" FAIL "missing $DEMO_OUTPUTS: apply infra/demo"; return 1; }
  for k in drill_api_url page_alarms loadgen_schedule_name fault_flag_param_name; do
    [[ -n "$(dout "$k")" ]] || missing+=("$k")
  done
  if [[ ${#missing[@]} -gt 0 ]]; then
    record "$name" FAIL "keys missing in $(basename "$DEMO_OUTPUTS"): ${missing[*]} (apply infra/demo with drill_enabled = true)"
    return 1
  fi
  if [[ -n "$WEB_SKIP" ]]; then
    record "$name" FAIL "--drill finds the incident through the web read: $WEB_SKIP"; return 1
  fi
  if ! web_login; then
    record "$name" FAIL "cannot sign in as $DEMO_USER: run scripts/add-operator.sh --demo $DEMO_USER"; return 1
  fi
  DRILL_API="$(dout drill_api_url)"
  record "$name" PASS "drill API ok, page alarms $(jq -r '.page_alarms | keys | join(", ")' "$DEMO_OUTPUTS")"
}

# Step 1: start the drill (IAM route).
step_drill_start() {
  local name="step 1 drill start" body
  body="$(jq -cn --arg s "$DRILL" '{scenarioId: $s}')"
  if ! signed_post "$DRILL_API/v0/drills" "$body" || [[ "$HTTP_STATUS" != "202" ]]; then
    record "$name" FAIL "expected 202, got $HTTP_STATUS $(jq -r '.code // empty' <<<"$HTTP_BODY" 2>/dev/null)"; return 1
  fi
  DRILL_RUN="$HTTP_BODY"
  DRILL_RUN_ID="$(jq -r '.runId // empty' <<<"$DRILL_RUN")"
  [[ -n "$DRILL_RUN_ID" ]] || { record "$name" FAIL "202 without runId"; return 1; }
  # Each scenario pages through its own alarm (errors or latency); the run carries its ARN.
  PAGE_ALARM_ARN="$(jq -r '.pageAlarmArn // empty' <<<"$DRILL_RUN")"
  [[ -n "$PAGE_ALARM_ARN" ]] || { record "$name" FAIL "202 without pageAlarmArn"; return 1; }
  DEDUP_KEY="$PAGE_ALARM_ARN"
  DRILL_ENDED=0
  RUN_ID="$DRILL_RUN_ID"
  record "$name" PASS "run $DRILL_RUN_ID ($DRILL), phase $(jq -r .phase <<<"$DRILL_RUN"), latest fault end $(jq -r .latestFaultEnd <<<"$DRILL_RUN")"
}

# Step 2: the real page. Waits until latestFaultEnd for an open incident of the page alarm that
# opened after the run started.
step_drill_page() {
  local name="step 2 page (real alarm)" since until_ms phase
  since="$(jq -r '.phaseStartedAt.warming' <<<"$DRILL_RUN")"
  until_ms="$(iso_ms "$(jq -r '.latestFaultEnd' <<<"$DRILL_RUN")")"
  log "waiting for the page (warm-up 3 s, then the fault; up to $(jq -r .latestFaultEnd <<<"$DRILL_RUN"))"
  while :; do
    web_login || true
    if web_get "/v0/incidents?status=open&limit=20" && [[ "$HTTP_STATUS" == "200" ]]; then
      INCIDENT_ID="$(jq -r --arg ref "$PAGE_ALARM_ARN" --argjson since "$(iso_ms "$since")" '
        first(.incidents[] | select(.source.ref == $ref)
          | select((.occurredAt | sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601) * 1000 >= ($since - 1000)))
        | .incidentId // empty' <<<"$HTTP_BODY" 2>/dev/null || true)"
      if [[ -n "$INCIDENT_ID" ]]; then
        OPEN_AT="$(jq -r --arg id "$INCIDENT_ID" 'first(.incidents[] | select(.incidentId == $id)) | .occurredAt' <<<"$HTTP_BODY")"
        break
      fi
    fi
    if drill_get_run; then
      phase="$(jq -r .phase <<<"$DRILL_RUN")"
      if [[ "$phase" == "done" ]]; then
        record "$name" FAIL "the run ended ($(jq -r .endReason <<<"$DRILL_RUN")) before any page"; return 1
      fi
    fi
    if (( $(date +%s%3N) > until_ms )); then
      record "$name" FAIL "no open incident for the page alarm by latestFaultEnd"; return 1
    fi
    sleep 10
  done
  EXEC_ARN="${SM_ARN/:stateMachine:/:execution:}:$INCIDENT_ID"
  local inj start_to_page="-"
  inj="$(jq -r '.phaseStartedAt.injecting // empty' <<<"$DRILL_RUN")"
  [[ -n "$inj" ]] && start_to_page="$(secs_between "$inj" "$OPEN_AT")"
  log "incident $INCIDENT_ID"
  record "$name" PASS "incident $INCIDENT_ID opened at $OPEN_AT, fault->page ${start_to_page}s"
}

# Step 6: End fault, then the alarm returns to OK and the incident closes.
step_drill_end() {
  local name="step 6 end fault"
  if ! drill_end || [[ "$HTTP_STATUS" != "200" ]]; then
    record "$name" FAIL "expected 200, got $HTTP_STATUS $(jq -r '.code // empty' <<<"$HTTP_BODY" 2>/dev/null)"; return 1
  fi
  DRILL_ENDED=1
  record "$name" PASS "200, endRequested $(jq -r '.endRequested // "null"' <<<"$HTTP_BODY")"
}

step_drill_close() {
  local name="step 7 close (alarm OK)" closed_at
  log "waiting for the alarm to return to OK and the incident to close (up to 15 min)"
  if ! wait_timeline 900 'any(.[]; .type == "closed")'; then
    record "$name" FAIL "incident not closed within 15 min of End fault"; return 1
  fi
  closed_at="$(first_at '.type == "closed"')"
  record "$name" PASS "closed at $closed_at (alarm->close $(secs_between "$OPEN_AT" "$closed_at")s)"
}

# The drill left nothing behind: run done/ended and settled, load gen off, flag expired, no running
# experiment. The run is done a few seconds after End fault but keeps the load gen on and the lock until
# its page alarm is OK (settling, docs/briefs/m8-drill-fix-2.md); the close above already waited for OK.
step_drill_leftovers() {
  local name="drill leftovers" dl phase reason group state flag until tid exps n running=0 problems=()
  dl="$(deadline_in 180)"
  while :; do
    drill_get_run && phase="$(jq -r .phase <<<"$DRILL_RUN")" || phase="?"
    [[ "$phase" == "done" && "$(jq -r '.settling // false' <<<"$DRILL_RUN")" != "true" ]] && break
    past "$dl" && { record "$name" FAIL "run phase $phase (settling $(jq -r '.settling // false' <<<"$DRILL_RUN")) 3 min after close (expected done, settled)"; return 1; }
    sleep 10
  done
  reason="$(jq -r '.endReason // "null"' <<<"$DRILL_RUN")"
  [[ "$reason" == "ended" ]] || problems+=("endReason $reason (expected ended)")

  group="$(dout loadgen_schedule_group)"
  state="$(aws scheduler get-schedule --name "$(dout loadgen_schedule_name)" \
    --group-name "${group:-default}" --query State --output text 2>/dev/null || echo '?')"
  [[ "$state" == "DISABLED" ]] || problems+=("load gen $state")

  flag="$(aws ssm get-parameter --name "$(dout fault_flag_param_name)" --query Parameter.Value --output text 2>/dev/null || echo '{}')"
  until="$(jq -r '.until // empty' <<<"$flag" 2>/dev/null || true)"
  if [[ -n "$until" ]] && (( $(iso_ms "$until") > $(date +%s%3N) )); then problems+=("fault flag until $until"); fi

  while read -r tid; do
    [[ -n "$tid" ]] || continue
    if ! exps="$(aws fis list-experiments --experiment-template-id "$tid" --output json 2>/dev/null)"; then
      problems+=("cannot list experiments of $tid"); continue
    fi
    n="$(jq '[.experiments[]? | select(.state.status | IN("pending", "initiating", "running", "stopping"))] | length' <<<"$exps")"
    running=$(( running + ${n:-0} ))
  done < <(jq -r '(.fis_template_ids // {}) | .[]' "$DEMO_OUTPUTS")
  (( running == 0 )) || problems+=("$running FIS experiment(s) still active")

  if [[ ${#problems[@]} -gt 0 ]]; then
    record "$name" FAIL "$(IFS=';'; echo "${problems[*]}")"; return 1
  fi
  record "$name" PASS "run done/ended and settled, load gen DISABLED, fault flag expired, no active experiment"
}

# MTTA/MTTR from the review (the incident's own metrics; the drill computes none).
step_drill_review() {
  local name="step 7 review (MTTA/MTTR)" dl m
  dl="$(deadline_in 30)"
  while :; do
    web_login || true
    if web_get "/v0/review?limit=50" && [[ "$HTTP_STATUS" == "200" ]]; then
      m="$(jq -c --arg id "$INCIDENT_ID" 'first(.incidents[] | select(.incidentId == $id)) | .metrics // empty' <<<"$HTTP_BODY" 2>/dev/null || true)"
      if [[ -n "$m" ]] && jq -e '.mttrMs | type == "number"' <<<"$m" >/dev/null; then
        MTTA_SECS="$(jq -r 'if .mttaMs == null then "-" else (.mttaMs / 100 | round / 10 | tostring) end' <<<"$m")"
        MTTR_SECS="$(jq -r '.mttrMs / 100 | round / 10 | tostring' <<<"$m")"
        record "$name" PASS "MTTA ${MTTA_SECS}s, MTTR ${MTTR_SECS}s, escalations $(jq -r '.escalations' <<<"$m")"
        return 0
      fi
    fi
    past "$dl" && { record "$name" FAIL "incident or its metrics not in the review after 30 s (HTTP $HTTP_STATUS)"; return 1; }
    sleep 3
  done
}

run_drill() {
  local branch="$1" ok=0
  reset_state
  DEDUP_KEY="-"
  echo
  log "== drill $DRILL, branch $branch, channel $CHANNEL, light $LIGHT_NOTE"
  if step_preflight && step_drill_preflight && { [[ "$LIGHT_SOURCE" != "iot" ]] || start_probe "$branch"; } \
    && step_drill_start && step_drill_page && step_light_call && step_retained_open "$branch" \
    && step_branch "$branch"; then
    ok=1
    step_web_incident "$branch"
  fi
  # Always end the fault once started, even after a failed step.
  if [[ "$DRILL_ENDED" == 0 ]]; then step_drill_end || true; fi
  if [[ "$ok" == 1 && -n "$INCIDENT_ID" ]] && step_drill_close; then
    step_green || true
    step_drill_review || true
  fi
  [[ -n "$DRILL_RUN_ID" ]] && { step_drill_leftovers || true; }
  if [[ "$LIGHT_SOURCE" == "iot" && -n "$PROBE_OUT" ]]; then
    stop_probe
    step_probe_health || true
  fi
  print_summary "drill $DRILL / $branch"
  local rc=$?
  echo "drill run: ${DRILL_RUN_ID:-<none>}   MTTA: ${MTTA_SECS}s   MTTR: ${MTTR_SECS}s"
  return "$rc"
}

# ---------------------------------------------------------------- output

print_summary() {
  local branch="$1" i failed=0
  echo
  echo "== golden path summary: branch $branch, run $RUN_ID"
  printf '%-30s %-6s %s\n' STEP RESULT DETAIL
  for i in "${!STEP_NAMES[@]}"; do
    printf '%-30s %-6s %s\n' "${STEP_NAMES[$i]}" "${STEP_RESULTS[$i]}" "${STEP_DETAILS[$i]}"
    [[ "${STEP_RESULTS[$i]}" == "FAIL" ]] && failed=1
  done
  echo
  if [[ -n "$INCIDENT_ID" ]]; then
    timeline_fetch || true
    echo "timeline ($INCIDENT_ID):"
    jq -r '.[] | "\(.seq) | \(.type) | "
      + ([to_entries[] | select(.key | IN("pk", "sk", "incidentId", "seq", "type") | not)
          | "\(.key)=\(.value | if type == "object" then tojson else tostring end)"] | join(" "))' \
      <<<"$TIMELINE" | sed 's/^/  /'
    echo
  fi
  echo "light source: $LIGHT_NOTE"
  echo "alarm->light: ${LIGHT_SECS}s   alarm->call: ${CALL_SECS}s   (target < ${SLA_SECONDS}s each)"
  if [[ "$failed" == 1 ]]; then
    echo
    echo "diagnostics:"
    echo "  incidentId:    ${INCIDENT_ID:-<none>}"
    echo "  dedupKey:      $DEDUP_KEY"
    echo "  execution ARN: ${EXEC_ARN:-<none>}"
    echo "  log groups:"
    printf '    %s\n' "${LOG_GROUPS[@]}"
    if [[ "$LIGHT_SOURCE" == "iot" && -n "$PROBE_OUT" ]]; then
      echo "  probe stdout (last 20 lines):"
      tail -n 20 "$PROBE_OUT" 2>/dev/null | sed 's/^/    /'
      echo "  probe stderr (last 10 lines):"
      tail -n 10 "$PROBE_ERR" 2>/dev/null | sed 's/^/    /'
    fi
  fi
  return "$failed"
}

run_branch() {
  local branch="$1" ok=0
  reset_state
  echo
  log "== branch $branch, run $RUN_ID, channel $CHANNEL, light $LIGHT_NOTE"
  if step_preflight && { [[ "$LIGHT_SOURCE" != "iot" ]] || start_probe "$branch"; } \
    && step_page && step_light_call && step_retained_open "$branch" && step_branch "$branch"; then
    ok=1
    step_execution || true
    [[ "$branch" == "tier1" ]] && { step_no_escalation || true; }
    step_web_incident "$branch"
    step_web_context
  fi
  if cleanup; then
    step_green || true
    [[ "$ok" == 1 ]] && step_web_review "$branch"
  fi
  if [[ "$LIGHT_SOURCE" == "iot" && -n "$PROBE_OUT" ]]; then
    stop_probe
    step_probe_health || true
  fi
  print_summary "$branch"
}

on_exit() {
  local rc=$?
  trap - EXIT INT TERM
  if [[ "${OPEN_SENT:-0}" == 1 && "${CLEANED:-1}" == 0 ]]; then
    log "aborted: resolving incident ${INCIDENT_ID:-<unknown>} (cleanup)"
    cleanup || true
  fi
  if [[ -n "${DRILL_RUN_ID:-}" && "${DRILL_ENDED:-1}" == 0 ]]; then
    log "aborted: ending the fault of drill run $DRILL_RUN_ID (it then stops on its own)"
    drill_end || true
  fi
  stop_probe
  rm -rf "$WORK"
  exit "$rc"
}
trap on_exit EXIT
trap 'exit 130' INT TERM

# ---------------------------------------------------------------- main

choose_light_source
if [[ -n "$DRILL" ]]; then
  echo "golden path (drill $DRILL): against $STACK ($REGION); light source: $LIGHT_NOTE; takes ~10-15 min"
  if run_drill "$BRANCH"; then echo; echo "golden path: PASS (drill $DRILL $BRANCH)"; exit 0; fi
  echo; echo "golden path: FAIL (drill $DRILL $BRANCH)"; exit 1
fi
echo "golden path: against $STACK ($REGION); light source: $LIGHT_NOTE; body validation skipped (no validator CLI in contracts/)"
if [[ "$ALL" == 1 ]]; then
  BRANCHES=(tier1 tier2 none)
else
  BRANCHES=("$BRANCH")
fi

overall=0
finals=()
for b in "${BRANCHES[@]}"; do
  if run_branch "$b"; then
    finals+=("$b PASS")
  else
    finals+=("$b FAIL"); overall=1
  fi
done

if [[ -n "$CONTEXT_INCIDENT" ]]; then
  echo
  if check_context_incident; then finals+=("context PASS"); else finals+=("context FAIL"); overall=1; fi
fi

summary_line="$(IFS=','; echo "${finals[*]}")"
echo
if [[ "$overall" == 0 ]]; then
  echo "golden path: PASS ($summary_line)"
else
  echo "golden path: FAIL ($summary_line)"
fi
exit "$overall"
