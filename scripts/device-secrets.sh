#!/usr/bin/env bash
# Renders the firmware secrets header (firmware/include/secrets.h) for one registered device.
# docs/briefs/m6-beacon-infra.md "scripts/device-secrets.sh"; macro names pinned by
# .kiro/specs/beacon-firmware/design.md (firmware/include/secrets.example.h).
#
# Reads the device cert and key from SSM with the caller's AWS credentials, the endpoint and the
# thing name from infra/outputs/core.json, Wi-Fi from env or a prompt, and Amazon Root CA 1 from
# scripts/certs/AmazonRootCA1.pem (public, pinned by fingerprint below).
#
# Never prints a secret value: on success it prints the output path only. It refuses to write to
# a path inside the repo that git does not ignore.
set -euo pipefail
set +x

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUTPUTS="$ROOT/infra/outputs/core.json"
OUT="$ROOT/firmware/include/secrets.h"
CA_FILE="$ROOT/scripts/certs/AmazonRootCA1.pem"
# SHA-256 fingerprint of Amazon Root CA 1 (DER), as published by Amazon Trust Services.
CA_SHA256="8E:CD:E6:88:4F:3D:87:B1:12:5B:A3:1A:C3:FC:B1:3D:70:16:DE:7F:57:CC:90:4F:E1:CB:97:C6:AE:98:19:6E"

usage() {
  cat <<USAGE
Usage: $(basename "$0") <name> [out] [--outputs <file>]

Renders the firmware secrets header for device <name> (an entry of beacon_devices, e.g. beacon-1).

  <name>            Device name as in the beacon_devices Terraform variable.
  [out]             Output header (default firmware/include/secrets.h, git-ignored).
  --outputs <file>  Core outputs (default infra/outputs/core.json).
  -h, --help        This text.

Wi-Fi: WIFI_SSID and WIFI_PASSWORD from the environment, else prompted (password hidden).
Region: AWS_REGION / AWS_DEFAULT_REGION, else .region from the outputs file.
Needs: aws CLI v2, jq, openssl. Prerequisite: infra/core applied with <name> in beacon_devices.
USAGE
}

die() { echo "device-secrets: $*" >&2; exit 1; }

NAME=""
OUT_SET=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --outputs)
      [[ -n "${2:-}" ]] || { echo "--outputs takes a file" >&2; exit 2; }
      OUTPUTS="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    -*) echo "unknown flag: $1" >&2; usage >&2; exit 2 ;;
    *)
      if [[ -z "$NAME" ]]; then NAME="$1"
      elif [[ "$OUT_SET" == 0 ]]; then OUT="$1"; OUT_SET=1
      else echo "unexpected argument: $1" >&2; usage >&2; exit 2
      fi
      shift ;;
  esac
done

[[ -n "$NAME" ]] || { usage >&2; exit 2; }
[[ "$NAME" =~ ^[a-zA-Z0-9_-]{1,64}$ ]] || die "invalid name '$NAME' (must match ^[a-zA-Z0-9_-]{1,64}\$)"

for dep in aws jq openssl; do
  command -v "$dep" >/dev/null || die "missing dependency: $dep"
done

# ---------------------------------------------------------------- outputs

[[ -f "$OUTPUTS" ]] || die "missing $OUTPUTS: apply infra/core first"
for k in iot_endpoint device_param_prefix; do
  jq -e --arg k "$k" '.[$k] | type == "string" and length > 0' "$OUTPUTS" >/dev/null \
    || die "key $k missing in $OUTPUTS (apply the M6 infra in infra/core)"
done
jq -e '.beacon_devices | type == "array"' "$OUTPUTS" >/dev/null \
  || die "key beacon_devices missing in $OUTPUTS (apply the M6 infra in infra/core)"

ENDPOINT="$(jq -r '.iot_endpoint' "$OUTPUTS")"
PARAM_PREFIX="$(jq -r '.device_param_prefix' "$OUTPUTS")"
REGION="${AWS_REGION:-${AWS_DEFAULT_REGION:-$(jq -r '.region // empty' "$OUTPUTS")}}"
[[ -n "$REGION" ]] || die "no region: set AWS_REGION or add .region to $OUTPUTS"
export AWS_REGION="$REGION"

[[ "$ENDPOINT" =~ ^[a-z0-9-]+-ats\.iot\.[a-z0-9-]+\.amazonaws\.com$ ]] \
  || die "iot_endpoint in $OUTPUTS is not an ATS data endpoint host"

# Thing name = the beacon_devices entry ending in -<name>; same rule as scripts/fake-device.
mapfile -t MATCHES < <(jq -r --arg s "-$NAME" '.beacon_devices[] | select(endswith($s))' "$OUTPUTS")
case "${#MATCHES[@]}" in
  0) die "device '$NAME' is not registered: add it to beacon_devices in infra/core and apply" ;;
  1) THING_NAME="${MATCHES[0]}" ;;
  *) die "device '$NAME' is ambiguous in beacon_devices: ${MATCHES[*]}" ;;
esac

# ---------------------------------------------------------------- output path guard

OUT_DIR="$(dirname "$OUT")"
[[ -d "$OUT_DIR" ]] || die "output directory $OUT_DIR does not exist"
OUT="$(cd "$OUT_DIR" && pwd)/$(basename "$OUT")"

# Inside the repo the header must be ignored and untracked; outside the repo anything goes.
if git -C "$ROOT" rev-parse --is-inside-work-tree >/dev/null 2>&1 && [[ "$OUT" == "$ROOT"/* ]]; then
  rel="${OUT#"$ROOT"/}"
  if git -C "$ROOT" ls-files --error-unmatch -- "$rel" >/dev/null 2>&1; then
    die "refusing to write $rel: it is tracked by git"
  fi
  git -C "$ROOT" check-ignore -q -- "$rel" \
    || die "refusing to write $rel: it is not git-ignored (add it to .gitignore first)"
fi

# ---------------------------------------------------------------- Root CA

[[ -f "$CA_FILE" ]] || die "missing $CA_FILE"
ca_fp="$(openssl x509 -in "$CA_FILE" -noout -fingerprint -sha256 2>/dev/null | sed 's/^.*=//')" \
  || die "cannot parse $CA_FILE"
[[ "$ca_fp" == "$CA_SHA256" ]] || die "$CA_FILE is not Amazon Root CA 1 (fingerprint mismatch)"
ROOT_CA="$(cat "$CA_FILE")"

# ---------------------------------------------------------------- SSM (values stay in variables)

ERR="$(mktemp)"
trap 'rm -f "$ERR"' EXIT

# ssm_get <path> [--with-decryption]: prints the value. On error prints the AWS error line (it
# names the code and path, never a value) and exits.
ssm_get() {
  local path="$1"; shift
  if ! aws ssm get-parameter --name "$path" "$@" --query Parameter.Value --output text 2>"$ERR"; then
    die "cannot read SSM parameter $path: $(grep -m1 -E 'error|Error' "$ERR" || echo 'aws cli failed')"
  fi
}

CERT_PEM="$(ssm_get "$PARAM_PREFIX/$NAME/cert")"
KEY_PEM="$(ssm_get "$PARAM_PREFIX/$NAME/key" --with-decryption)"

[[ "$CERT_PEM" == "-----BEGIN CERTIFICATE-----"* ]] \
  || die "SSM $PARAM_PREFIX/$NAME/cert is not a PEM certificate"
[[ "$KEY_PEM" =~ ^-----BEGIN\ (RSA\ |EC\ )?PRIVATE\ KEY----- ]] \
  || die "SSM $PARAM_PREFIX/$NAME/key is not a PEM private key"

# The key must belong to the cert (catches a stale or swapped parameter).
cert_pub="$(printf '%s\n' "$CERT_PEM" | openssl x509 -noout -pubkey 2>/dev/null)" \
  || die "SSM $PARAM_PREFIX/$NAME/cert does not parse as X.509"
key_pub="$(printf '%s\n' "$KEY_PEM" | openssl pkey -pubout 2>/dev/null)" \
  || die "SSM $PARAM_PREFIX/$NAME/key does not parse as a private key"
[[ "$cert_pub" == "$key_pub" ]] || die "the key in SSM does not match the certificate of '$NAME'"
unset cert_pub key_pub

# PEMs go into C++ raw strings delimited by R"PEM( ... )PEM".
for v in "$CERT_PEM" "$KEY_PEM" "$ROOT_CA"; do
  [[ "$v" != *')PEM"'* ]] || die "a PEM value contains the raw-string delimiter )PEM\""
done

# ---------------------------------------------------------------- Wi-Fi

if [[ -z "${WIFI_SSID:-}" ]]; then
  [[ -t 0 ]] || die "WIFI_SSID is not set and stdin is not a terminal"
  read -r -p "Wi-Fi SSID: " WIFI_SSID
fi
if [[ -z "${WIFI_PASSWORD:-}" ]]; then
  [[ -t 0 ]] || die "WIFI_PASSWORD is not set and stdin is not a terminal"
  read -r -s -p "Wi-Fi password: " WIFI_PASSWORD; echo >&2
fi
[[ -n "$WIFI_SSID" ]] || die "empty Wi-Fi SSID"
(( ${#WIFI_SSID} <= 32 )) || die "Wi-Fi SSID is longer than 32 bytes"
(( ${#WIFI_PASSWORD} <= 64 )) || die "Wi-Fi password is longer than 64 characters"
# No control characters (newline, tab...) in a C string literal.
for v in "$WIFI_SSID" "$WIFI_PASSWORD"; do
  [[ "$v" != *[[:cntrl:]]* ]] || die "Wi-Fi values must not contain control characters"
done

# c_str <value>: escapes \ and " for a C string literal.
c_str() { local s="${1//\\/\\\\}"; printf '%s' "${s//\"/\\\"}"; }

# ---------------------------------------------------------------- render

umask 077
TMP="$(mktemp "$OUT_DIR/.secrets.XXXXXX")"
trap 'rm -f "$ERR" "$TMP"' EXIT

{
  printf '%s\n' "// Generated by scripts/device-secrets.sh for $THING_NAME. Git-ignored; never commit."
  printf '%s\n' "// Re-run the script to refresh; do not edit by hand."
  printf '%s\n\n' "#pragma once"
  printf '#define WIFI_SSID "%s"\n' "$(c_str "$WIFI_SSID")"
  printf '#define WIFI_PASSWORD "%s"\n\n' "$(c_str "$WIFI_PASSWORD")"
  printf '#define IOT_ENDPOINT "%s"\n' "$ENDPOINT"
  printf '#define THING_NAME "%s"\n\n' "$THING_NAME"
  printf '#define DEVICE_CERT_PEM R"PEM(\n%s\n)PEM"\n\n' "$CERT_PEM"
  printf '#define DEVICE_KEY_PEM R"PEM(\n%s\n)PEM"\n\n' "$KEY_PEM"
  printf '%s\n' "// Amazon Root CA 1"
  printf '#define ROOT_CA_PEM R"PEM(\n%s\n)PEM"\n' "$ROOT_CA"
} >"$TMP"

chmod 600 "$TMP"
mv -f "$TMP" "$OUT"
unset KEY_PEM WIFI_PASSWORD

echo "$OUT"
