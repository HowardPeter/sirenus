#!/usr/bin/env bash
# M7 control room users (Cognito). There is no self sign-up, and no user is in Terraform, so no
# email or password is in tfvars, state or git.
# Reads names from infra/outputs/core.json (written by `terraform apply` in infra/core).
#
# Never prints a password. Passwords reach the AWS CLI through a private temp file, not argv.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUTPUTS="$ROOT/infra/outputs/core.json"

usage() {
  cat <<USAGE
Usage: $(basename "$0") <email>
       $(basename "$0") --demo <username>

  <email>            Create an operator; Cognito emails a temporary password. If the operator
                     has not signed in yet, the email is sent again.
  --demo <username>  Create the shared judge account (no email, no MFA, group "demo") with a
                     permanent generated password, stored in SSM. Run again to rotate it.
  -h, --help         This text.

Env: AWS_REGION / AWS_PROFILE as usual (region defaults to core.json).
USAGE
}

DEMO=0
NAME=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --demo) DEMO=1; shift ;;
    -h|--help) usage; exit 0 ;;
    -*) echo "unknown argument: $1" >&2; usage >&2; exit 2 ;;
    *)
      [[ -z "$NAME" ]] || { echo "one user at a time" >&2; usage >&2; exit 2; }
      NAME="$1"; shift ;;
  esac
done
[[ -n "$NAME" ]] || { usage >&2; exit 2; }

if [[ "$DEMO" == 1 ]]; then
  # An operator's username is an email: never turn one into the shared account.
  [[ "$NAME" =~ ^[A-Za-z0-9_-]{1,64}$ ]] \
    || { echo "demo username: letters, digits, - and _ only (not an email)" >&2; exit 2; }
else
  NAME="${NAME,,}"
  [[ "$NAME" =~ ^[^@[:space:]]+@[^@[:space:]]+$ ]] || { echo "not an email address" >&2; exit 2; }
fi

need() { command -v "$1" >/dev/null || { echo "missing dependency: $1" >&2; exit 1; }; }
need aws; need jq

[[ -f "$OUTPUTS" ]] || { echo "missing $OUTPUTS: apply infra/core first" >&2; exit 1; }
out() { jq -r --arg k "$1" '.[$k] // empty' "$OUTPUTS"; }

if [[ -z "${AWS_REGION:-}" && -z "${AWS_DEFAULT_REGION:-}" ]]; then
  AWS_REGION="$(out region)"
  export AWS_REGION
fi

POOL="$(out user_pool_id)"
GROUP="$(out cognito_demo_group)"
PARAM="$(out demo_password_parameter)"
WEB_URL="$(out web_url)"
[[ -n "$POOL" && -n "$GROUP" && -n "$PARAM" ]] \
  || { echo "user_pool_id, cognito_demo_group or demo_password_parameter not in $OUTPUTS: apply the M7 infra first" >&2; exit 1; }

umask 077
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# user_status: prints the Cognito status, empty if the user does not exist. Any other error stops.
user_status() {
  if aws cognito-idp admin-get-user --user-pool-id "$POOL" --username "$NAME" \
    --query UserStatus --output text 2>"$WORK/err"; then
    return 0
  fi
  grep -q UserNotFoundException "$WORK/err" && return 0
  cat "$WORK/err" >&2
  return 1
}

STATUS="$(user_status)"

# ---------------------------------------------------------------- operator

if [[ "$DEMO" == 0 ]]; then
  case "$STATUS" in
    "")
      aws cognito-idp admin-create-user --user-pool-id "$POOL" --username "$NAME" \
        --user-attributes "Name=email,Value=$NAME" Name=email_verified,Value=true \
        --desired-delivery-mediums EMAIL >/dev/null
      echo "operator created; Cognito emailed a temporary password (valid 7 days)" ;;
    FORCE_CHANGE_PASSWORD)
      aws cognito-idp admin-create-user --user-pool-id "$POOL" --username "$NAME" \
        --message-action RESEND --desired-delivery-mediums EMAIL >/dev/null
      echo "operator exists and has not signed in; temporary password sent again" ;;
    *)
      echo "operator exists ($STATUS); nothing to do" ;;
  esac
  echo "sign in at $WEB_URL"
  exit 0
fi

# ---------------------------------------------------------------- demo account

# No look-alike characters (0 O 1 I l and so on): judges copy this from a guide, and Cognito locks
# the account for a while after about 5 wrong tries. xxxx-xxxx-xxxx-xxxx satisfies the default
# policy once it has an upper case letter, a lower case letter and a digit ("-" is the symbol).
gen_password() {
  local chars='ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789' bytes b pw
  while :; do
    pw=""
    # 2 bytes per character, so the modulo bias is negligible.
    read -r -a bytes < <(od -An -v -w32 -tu2 -N32 /dev/urandom)
    for b in "${!bytes[@]}"; do
      if (( b > 0 && b % 4 == 0 )); then pw+="-"; fi
      pw+="${chars:$(( bytes[b] % ${#chars} )):1}"
    done
    [[ "$pw" =~ [A-Z] && "$pw" =~ [a-z] && "$pw" =~ [0-9] ]] && break
  done
  printf '%s' "$pw"
}

if [[ -z "$STATUS" ]]; then
  aws cognito-idp admin-create-user --user-pool-id "$POOL" --username "$NAME" \
    --message-action SUPPRESS >/dev/null
  echo "demo account created: $NAME"
fi

# The web shows the ID token `name` (else `email`, else "Signed in"); the demo account has no email.
# Set on every run, so an account created before this line gets it too (next sign-in).
aws cognito-idp admin-update-user-attributes --user-pool-id "$POOL" --username "$NAME" \
  --user-attributes "Name=name,Value=$NAME"

# Group first: the shared-use notice must never be missing on an account that can sign in.
aws cognito-idp admin-add-user-to-group --user-pool-id "$POOL" --username "$NAME" --group-name "$GROUP"

PASSWORD="$(gen_password)"
# printf is a builtin and jq reads stdin, so the password is in no process argument.
printf '%s' "$PASSWORD" | jq -Rs --arg n "$PARAM" \
  '{Name: $n, Type: "SecureString", Value: ., Overwrite: true,
    Description: "Sirenus: password of the shared demo account (scripts/add-operator.sh --demo)."}' >"$WORK/ssm.json"
printf '%s' "$PASSWORD" | jq -Rs --arg p "$POOL" --arg u "$NAME" \
  '{UserPoolId: $p, Username: $u, Password: ., Permanent: true}' >"$WORK/cognito.json"

# If the second call fails, the two differ until the next run: run this again.
aws cognito-idp admin-set-user-password --cli-input-json "file://$WORK/cognito.json"
aws ssm put-parameter --cli-input-json "file://$WORK/ssm.json" >/dev/null

echo "demo account ready: $NAME (group $GROUP), password in SSM $PARAM"
echo "read it: aws ssm get-parameter --with-decryption --name $PARAM --query Parameter.Value --output text"
echo "sign in at $WEB_URL"
