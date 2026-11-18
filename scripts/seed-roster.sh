#!/usr/bin/env bash
# M3 roster seed: SSM phone parameters (placeholder) + ROSTER items in the core table.
# M4: also the Connect source number parameter (placeholder), named by source_number_param.
# Reads names from infra/outputs/core.json (written by `terraform apply` in infra/core).
#
# A real phone or source number is never in this script, the repo, Terraform state or the table. The table holds only the
# SSM parameter name. Parameters are created with value PLACEHOLDER only if missing, so the
# owner's real number (set by hand) is never overwritten. Set it with:
#   aws ssm put-parameter --overwrite --type SecureString --name <param> --value '<number>'
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUTPUTS="$ROOT/infra/outputs/core.json"

TIER1_NAME="${TIER1_NAME:-Primary on-call}"
TIER1_ROLE="${TIER1_ROLE:-primary}"
TIER2_NAME="${TIER2_NAME:-Secondary on-call}"
TIER2_ROLE="${TIER2_ROLE:-secondary}"

usage() {
  cat <<USAGE
Usage: $(basename "$0") [--skip-tier 1|2] [--dry-run]

Creates the roster SSM parameters and the Connect source number parameter (SecureString,
value PLACEHOLDER, only if missing; never overwritten) and writes ROSTER / TIER#1, TIER#2
items to the core table.

  --skip-tier N  Do not write tier N; delete its ROSTER item if present (missing-roster test).
                 The SSM parameter is left alone.
  --dry-run      Print what would be done, change nothing.
  -h, --help     This text.

Env: TIER1_NAME, TIER1_ROLE, TIER2_NAME, TIER2_ROLE (display only, no contact data);
     AWS_REGION / AWS_PROFILE as usual (region defaults to core.json).
USAGE
}

SKIP_TIER=""
DRY_RUN=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --skip-tier)
      [[ "${2:-}" == "1" || "${2:-}" == "2" ]] || { echo "--skip-tier takes 1 or 2" >&2; exit 2; }
      SKIP_TIER="$2"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

need() { command -v "$1" >/dev/null || { echo "missing dependency: $1" >&2; exit 1; }; }
need aws; need jq

[[ -f "$OUTPUTS" ]] || { echo "missing $OUTPUTS: apply infra/core first" >&2; exit 1; }

if [[ -z "${AWS_REGION:-}" && -z "${AWS_DEFAULT_REGION:-}" ]]; then
  AWS_REGION="$(jq -r .region "$OUTPUTS")"
  export AWS_REGION
fi

TABLE="$(jq -r '.table_name // empty' "$OUTPUTS")"
[[ -n "$TABLE" ]] || { echo "table_name not in $OUTPUTS: apply the M3 infra first" >&2; exit 1; }

run() {
  if [[ "$DRY_RUN" == 1 ]]; then
    printf 'dry-run:'; printf ' %q' "$@"; printf '\n'
  else
    "$@"
  fi
}

ensure_param() {
  local name="$1" description="$2"
  if aws ssm get-parameter --name "$name" --query Parameter.Name --output text >/dev/null 2>&1; then
    echo "param exists, left as is: $name"
  else
    run aws ssm put-parameter --name "$name" --type SecureString --value PLACEHOLDER \
      --description "$description" >/dev/null
    echo "param created with PLACEHOLDER: $name"
  fi
}

seed_tier() {
  local tier="$1" name="$2" role="$3" param="$4"
  local key
  key="$(jq -cn --arg sk "TIER#$tier" '{pk: {S: "ROSTER"}, sk: {S: $sk}}')"

  if [[ "$SKIP_TIER" == "$tier" ]]; then
    run aws dynamodb delete-item --table-name "$TABLE" --key "$key"
    echo "tier $tier skipped (ROSTER item removed if present)"
    return
  fi

  local item
  item="$(jq -cn --arg sk "TIER#$tier" --arg tier "$tier" --arg name "$name" \
    --arg role "$role" --arg param "$param" \
    '{pk: {S: "ROSTER"}, sk: {S: $sk}, tier: {N: $tier}, name: {S: $name},
      role: {S: $role}, phoneParameterName: {S: $param}}')"
  run aws dynamodb put-item --table-name "$TABLE" --item "$item"
  echo "tier $tier seeded: $name ($role) -> $param"
}

for tier in 1 2; do
  param="$(jq -r --arg t "tier$tier" '.roster_phone_params[$t]' "$OUTPUTS")"
  [[ -n "$param" && "$param" != "null" ]] || { echo "roster_phone_params.tier$tier missing in $OUTPUTS" >&2; exit 1; }
  ensure_param "$param" "Sirenus roster phone number (set by the owner by hand)"
  if [[ "$tier" == 1 ]]; then
    seed_tier 1 "$TIER1_NAME" "$TIER1_ROLE" "$param"
  else
    seed_tier 2 "$TIER2_NAME" "$TIER2_ROLE" "$param"
  fi
done

# M4: Connect source number (the claimed number calls are placed from).
SOURCE_PARAM="$(jq -r '.source_number_param // empty' "$OUTPUTS")"
if [[ -n "$SOURCE_PARAM" ]]; then
  ensure_param "$SOURCE_PARAM" "Sirenus Connect source number (set by the owner by hand)"
else
  echo "warning: source_number_param not in $OUTPUTS (M4 infra not applied); skipped" >&2
fi

echo "done: table $TABLE, region ${AWS_REGION:-${AWS_DEFAULT_REGION:-}}"
