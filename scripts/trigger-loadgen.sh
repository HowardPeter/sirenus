#!/usr/bin/env bash
# Drill toggle and checks for the demo load generator (EventBridge Scheduler -> loadgen Lambda).
# Run from anywhere; reads names from `terraform output` in infra/demo. Never runs terraform apply.
#
# A CLI toggle is drift: the next `terraform apply` resets State to var.loadgen_enabled (default false).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TF_DIR="$ROOT/infra/demo"
MINUTES="${MINUTES:-10}"

usage() {
  cat <<USAGE
Usage: $(basename "$0") <action>

Actions:
  enable     Set the schedule to ENABLED (no terraform apply)
  disable    Set the schedule to DISABLED
  status     Show schedule state and expression
  metrics    POST /checkout Count per minute, last \$MINUTES min (expect Sum >= 10, ~20)
  alarm      Show the checkout 5xx alarm state (expect OK with real datapoints)
  verify     metrics + alarm (run ~3 min after enable)
  invoke     Invoke the loadgen Lambda once, now
  help       This text

Env: MINUTES=<n> metrics window (default 10); AWS_REGION / AWS_PROFILE as usual.
Durable enable: cd infra/demo && terraform apply -var loadgen_enabled=true
USAGE
}

need() { command -v "$1" >/dev/null || { echo "missing dependency: $1" >&2; exit 1; }; }
need aws; need jq; need terraform

tfout() { terraform -chdir="$TF_DIR" output -raw "$1"; }

# Region comes from the handoff file written by terraform, unless already set.
if [[ -z "${AWS_REGION:-}" && -z "${AWS_DEFAULT_REGION:-}" && -f "$ROOT/infra/outputs/demo.json" ]]; then
  export AWS_REGION="$(jq -r .region "$ROOT/infra/outputs/demo.json")"
fi

set_state() {
  local state="$1" sched tmp
  sched="$(tfout loadgen_schedule_name)"
  tmp="$(mktemp)"; trap 'rm -f "$tmp"' RETURN
  # update-schedule replaces the whole schedule, so send it back in full.
  aws scheduler get-schedule --name "$sched" --output json \
    | jq --arg s "$state" 'del(.Arn,.CreationDate,.LastModificationDate) | .State=$s' > "$tmp"
  aws scheduler update-schedule --cli-input-json "file://$tmp" >/dev/null
  echo "schedule $sched -> $state"
  [[ "$state" == ENABLED ]] && echo "Wait ~3 min, then: $(basename "$0") verify"
  echo "Note: drift. The next terraform apply resets State to var.loadgen_enabled."
  return 0
}

status() {
  aws scheduler get-schedule --name "$(tfout loadgen_schedule_name)" \
    --query '[Name,State,ScheduleExpression]' --output text
}

metrics() {
  aws cloudwatch get-metric-statistics --namespace AWS/ApiGateway --metric-name Count \
    --dimensions "Name=ApiId,Value=$(tfout api_id)" 'Name=Stage,Value=$default' \
                 Name=Method,Value=POST Name=Resource,Value=/checkout \
    --start-time "$(date -u -d "-${MINUTES} min" +%FT%TZ)" --end-time "$(date -u +%FT%TZ)" \
    --period 60 --statistics Sum \
    --query 'sort_by(Datapoints,&Timestamp)[].[Timestamp,Sum]' --output table
}

alarm() {
  aws cloudwatch describe-alarms --alarm-names "$(tfout checkout_5xx_alarm_name)" \
    --query 'MetricAlarms[].[StateValue,StateReason]' --output text
}

invoke() {
  local out; out="$(mktemp)"; trap 'rm -f "$out"' RETURN
  aws lambda invoke --function-name "$(tfout loadgen_function_name)" \
    --cli-binary-format raw-in-base64-out --payload '{}' "$out" >/dev/null
  cat "$out"; echo
}

case "${1:-help}" in
  enable)  set_state ENABLED ;;
  disable) set_state DISABLED ;;
  status)  status ;;
  metrics) metrics ;;
  alarm)   alarm ;;
  verify)  metrics; alarm ;;
  invoke)  invoke ;;
  help|-h|--help) usage ;;
  *) echo "unknown action: $1" >&2; usage >&2; exit 2 ;;
esac
