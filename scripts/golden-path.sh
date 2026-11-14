#!/usr/bin/env bash
# Golden path (P1): replays golden-path steps 2, 3 and 5 against the deployed core by calling the
# core HTTP API directly (no CloudWatch alarm, no infra/demo), for the three M3 branches:
# ack at tier 1, ack at tier 2, no ack. Prints PASS/FAIL per step plus alarm->light and
# alarm->call times, and exits non-zero on any FAIL.
#
# Prerequisites: infra/core applied (infra/outputs/core.json written), scripts/seed-roster.sh run.
# Out of scope for P1: real phone key presses (tested by hand) and the step 4/7 IoT checks
# (`light_set` timeline events stand in for the IoT light state until M6).
#
# Never prints credentials or signed headers, and never reads SSM.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUTPUTS="$ROOT/infra/outputs/core.json"
TEMPLATE="$ROOT/contracts/incident-event/v0/examples/valid/manual-open-minimal.json"
BRANCH="tier1"
ALL=0
CHANNEL="web"
SLA_SECONDS=60

usage() {
  cat <<USAGE
Usage: $(basename "$0") [--outputs <file>] [--branch tier1|tier2|none | --all] [--channel web|phone]

Replays golden-path steps 2 (page), 3 (light + call) and 5 (ack) against the deployed core via
the signed HTTP API, then resolves the incident (cleanup).

  --outputs <file>  Core outputs (default infra/outputs/core.json).
  --branch B        tier1: ack at tier 1 (default); tier2: wait for escalation, ack at tier 2;
                    none: never ack, expect unacknowledged (level 3, tierStage exhausted).
  --all             Run tier1, tier2 and none in sequence.
  --channel C       Ack channel sent to the ack API: web (default) or phone.
  -h, --help        This text.

Prerequisites: apply infra/core, then run scripts/seed-roster.sh.
Needs: aws CLI v2, jq, curl >= 7.75 (--aws-sigv4), GNU date.
Region: AWS_REGION / AWS_DEFAULT_REGION, else .region from the outputs file.
Out of scope: real phone key presses and the step 4/7 IoT checks (light_set stands in until M6).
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
    --channel)
      case "${2:-}" in web|phone) CHANNEL="$2" ;; *) echo "--channel takes web or phone" >&2; exit 2 ;; esac
      shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

need() { command -v "$1" >/dev/null || { echo "missing dependency: $1" >&2; exit 1; }; }
need aws; need jq; need curl; need awk

date -u -d "2026-01-01T00:00:00.000Z" +%s%3N >/dev/null 2>&1 \
  || { echo "GNU date is required (date -d)" >&2; exit 1; }
curl_ver="$(curl --version | awk 'NR==1{print $2}')"
if [[ "$(printf '%s\n7.75.0\n' "$curl_ver" | sort -V | head -1)" != "7.75.0" ]]; then
  echo "curl >= 7.75 is required for --aws-sigv4 (found $curl_ver)" >&2; exit 1
fi

[[ -f "$OUTPUTS" ]] || { echo "missing $OUTPUTS: apply infra/core first" >&2; exit 1; }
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
mapfile -t LOG_GROUPS < <(jq -r 'to_entries[] | select(.key | endswith("_log_group_name")) | .value' "$OUTPUTS")

WORK="$(mktemp -d)"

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
signed_post() {
  local url="$1" body="$2"
  printf '%s' "$body" >"$WORK/req.json"
  : >"$WORK/resp.json"
  HTTP_STATUS="$(
    {
      printf 'aws-sigv4 = "aws:amz:%s:execute-api"\n' "$REGION"
      printf 'user = "%s:%s"\n' "$AWS_ACCESS_KEY_ID" "$AWS_SECRET_ACCESS_KEY"
      if [[ -n "${AWS_SESSION_TOKEN:-}" ]]; then
        printf 'header = "x-amz-security-token: %s"\n' "$AWS_SESSION_TOKEN"
      fi
    } | curl -sS -K - -X POST -H 'content-type: application/json' \
      --data-binary @"$WORK/req.json" -o "$WORK/resp.json" -w '%{http_code}' "$url"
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
  LIGHT_SECS="$(secs_between "$OPEN_AT" "$light_at")"
  CALL_SECS="$(secs_between "$OPEN_AT" "$call_at")"
  if awk -v l="$LIGHT_SECS" -v c="$CALL_SECS" -v s="$SLA_SECONDS" 'BEGIN { exit !(l >= s || c >= s) }'; then
    record "$name" FAIL "alarm->light ${LIGHT_SECS}s, alarm->call ${CALL_SECS}s (limit < ${SLA_SECONDS}s)"; return 1
  fi
  record "$name" PASS "alarm->light ${LIGHT_SECS}s, alarm->call ${CALL_SECS}s (light_set stands in for IoT until M6)"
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
      record "$name" PASS "unacknowledged, level 3, tierStage exhausted, no ack sent" ;;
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

# ---------------------------------------------------------------- output

print_summary() {
  local branch="$1" i failed=0
  echo
  echo "== golden path summary: branch $branch, run $RUN_ID"
  printf '%-30s %-6s %s\n' STEP RESULT DETAIL
  for i in "${!STEP_NAMES[@]}"; do
    printf '%-30s %-6s %s\n' "${STEP_NAMES[$i]}" "${STEP_RESULTS[$i]}" "${STEP_DETAILS[$i]}"
    [[ "${STEP_RESULTS[$i]}" == "PASS" ]] || failed=1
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
  echo "alarm->light: ${LIGHT_SECS}s   alarm->call: ${CALL_SECS}s   (target < ${SLA_SECONDS}s each)"
  if [[ "$failed" == 1 ]]; then
    echo
    echo "diagnostics:"
    echo "  incidentId:    ${INCIDENT_ID:-<none>}"
    echo "  dedupKey:      $DEDUP_KEY"
    echo "  execution ARN: ${EXEC_ARN:-<none>}"
    echo "  log groups:"
    printf '    %s\n' "${LOG_GROUPS[@]}"
  fi
  return "$failed"
}

run_branch() {
  local branch="$1"
  reset_state
  echo
  log "== branch $branch, run $RUN_ID, channel $CHANNEL"
  if step_preflight && step_page && step_light_call && step_branch "$branch"; then
    step_execution || true
  fi
  cleanup || true
  print_summary "$branch"
}

on_exit() {
  local rc=$?
  trap - EXIT INT TERM
  if [[ "${OPEN_SENT:-0}" == 1 && "${CLEANED:-1}" == 0 ]]; then
    log "aborted: resolving incident ${INCIDENT_ID:-<unknown>} (cleanup)"
    cleanup || true
  fi
  rm -rf "$WORK"
  exit "$rc"
}
trap on_exit EXIT
trap 'exit 130' INT TERM

# ---------------------------------------------------------------- main

echo "golden path: steps 2, 3, 5 against $STACK ($REGION); body validation skipped (no validator CLI in contracts/)"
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

summary_line="$(IFS=','; echo "${finals[*]}")"
echo
if [[ "$overall" == 0 ]]; then
  echo "golden path: PASS ($summary_line)"
else
  echo "golden path: FAIL ($summary_line)"
fi
exit "$overall"
