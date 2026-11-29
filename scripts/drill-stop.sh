#!/usr/bin/env bash
# M8 panic button: stops a Nightmare Drill without the drill API. Stops every active experiment of the
# drill templates, expires the checkout fault flag and disables the load gen schedule.
# Safe to repeat. It does not touch the drill table: the state machine's next tick sees the stopped
# experiment and ends the run, and a stale lock expires on its own (15 min).
#
# Names come from infra/outputs/demo.json (written by terraform apply in infra/demo).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUTPUTS="$ROOT/infra/outputs/demo.json"

usage() {
  cat <<USAGE
Usage: $(basename "$0") [--outputs <file>]

  --outputs <file>  Demo outputs (default infra/outputs/demo.json).
  -h, --help        This text.

Env: AWS_REGION / AWS_PROFILE as usual (region defaults to the outputs file).
USAGE
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --outputs)
      [[ -n "${2:-}" ]] || { echo "--outputs takes a file" >&2; exit 2; }
      OUTPUTS="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

need() { command -v "$1" >/dev/null || { echo "missing dependency: $1" >&2; exit 1; }; }
need aws; need jq

[[ -f "$OUTPUTS" ]] || { echo "missing $OUTPUTS: apply infra/demo first" >&2; exit 1; }
out() { jq -r --arg k "$1" '.[$k] // empty' "$OUTPUTS"; }

if [[ -z "${AWS_REGION:-}" && -z "${AWS_DEFAULT_REGION:-}" ]]; then
  AWS_REGION="$(out region)"
  export AWS_REGION
fi

FLAG="$(out fault_flag_param_name)"
SCHEDULE="$(out loadgen_schedule_name)"
GROUP="$(out loadgen_schedule_group)"
GROUP="${GROUP:-default}"
[[ -n "$FLAG" && -n "$SCHEDULE" ]] || { echo "fault_flag_param_name or loadgen_schedule_name not in $OUTPUTS" >&2; exit 1; }

rc=0
fail() { echo "FAIL  $*" >&2; rc=1; }

# 1. Experiments. Each is stopped independently; one failure does not skip the rest.
mapfile -t TEMPLATES < <(jq -r '(.fis_template_ids // {}) | to_entries[] | "\(.key) \(.value)"' "$OUTPUTS")
if [[ ${#TEMPLATES[@]} -eq 0 ]]; then
  echo "skip  experiments: no fis_template_ids in $(basename "$OUTPUTS") (drill_enabled = false?)"
fi
for entry in "${TEMPLATES[@]}"; do
  scenario="${entry%% *}"; tid="${entry#* }"
  if ! exps="$(aws fis list-experiments --experiment-template-id "$tid" --output json)"; then
    fail "experiments of $scenario ($tid): list failed"; continue
  fi
  mapfile -t active < <(jq -r '.experiments[]? | select(.state.status | IN("pending", "initiating", "running")) | .id' <<<"$exps")
  if [[ ${#active[@]} -eq 0 ]]; then
    echo "ok    experiments of $scenario: none active"
  fi
  for id in "${active[@]}"; do
    if aws fis stop-experiment --id "$id" >/dev/null; then
      echo "ok    stopped experiment $id ($scenario)"
    else
      fail "stop experiment $id ($scenario)"
    fi
  done
done

# 2. Fault flag: well-formed and already expired, which checkout reads as "no fault".
EXPIRED='{"mode":"error","rate":0,"until":"1970-01-01T00:00:00Z"}'
if aws ssm put-parameter --name "$FLAG" --type String --overwrite --value "$EXPIRED" >/dev/null; then
  echo "ok    fault flag $FLAG expired"
else
  fail "expire fault flag $FLAG"
fi

# 3. Load gen off. UpdateSchedule replaces the whole schedule, so resend it with State DISABLED.
if sched="$(aws scheduler get-schedule --name "$SCHEDULE" --group-name "$GROUP" --output json)"; then
  if [[ "$(jq -r .State <<<"$sched")" == "DISABLED" ]]; then
    echo "ok    load gen $SCHEDULE already DISABLED"
  else
    tmp="$(mktemp)"; trap 'rm -f "$tmp"' EXIT
    jq '{Name, GroupName, ScheduleExpression, ScheduleExpressionTimezone, StartDate, EndDate,
         Description, FlexibleTimeWindow, Target, KmsKeyArn, ActionAfterCompletion}
        | with_entries(select(.value != null)) | .State = "DISABLED"' <<<"$sched" >"$tmp"
    if aws scheduler update-schedule --cli-input-json "file://$tmp" >/dev/null; then
      echo "ok    load gen $SCHEDULE DISABLED"
    else
      fail "disable load gen $SCHEDULE"
    fi
  fi
else
  fail "read load gen schedule $SCHEDULE"
fi

if [[ "$rc" == 0 ]]; then
  echo "drill stopped. The page alarms return to OK in 2-3 minutes; the run ends at its next tick and settles when they do."
fi
exit "$rc"
