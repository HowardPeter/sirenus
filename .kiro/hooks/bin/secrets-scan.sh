#!/usr/bin/env bash
# Deterministic secrets scan. Usage: secrets-scan.sh <file>
# With no argument, reads the hook event JSON on stdin and uses the first string value that is an existing file.
# Silent and exit 0 when clean. On a hit: prints matches to stderr, exit 2.
set -u

file="${1:-}"
if [ -z "$file" ] && [ ! -t 0 ]; then
  while IFS= read -r cand; do
    cand="${cand%\"}"; cand="${cand#\"}"
    if [ -f "$cand" ]; then file="$cand"; break; fi
  done < <(cat | grep -oE '"[^"]+"' | grep -E '/|\.')
fi
[ -n "$file" ] && [ -f "$file" ] || exit 0

# Skips: node_modules, dist, lockfiles, binary files
case "$file" in
  */node_modules/*|node_modules/*|*/dist/*|dist/*) exit 0 ;;
  *package-lock.json|*pnpm-lock.yaml|*yarn.lock|*.lock|*npm-shrinkwrap.json) exit 0 ;;
esac
grep -Iq . "$file" 2>/dev/null || exit 0

hits=""
add() { hits+="$1"$'\n'; }

# E.164 numbers, except the 555-01xx fakes (+1555 01xx, +1 NPA 555 01xx)
while IFS=: read -r ln num; do
  [ -z "$num" ] && continue
  printf '%s' "$num" | grep -qE '^\+1([0-9]{3})?55501[0-9]{2}$' && continue
  add "phone number, line $ln: $num"
done < <(grep -noE '\+[1-9][0-9]{7,14}' "$file")

# Amazon Connect ARNs and instance/flow/queue IDs
x=$(grep -nE 'arn:aws:connect:[a-z0-9-]*:[0-9]*:instance/[0-9a-fA-F-]+|(instance|contact-flow|queue)/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}' "$file" | sed -E 's/^/Connect ARN or ID, line /')
[ -n "$x" ] && add "$x"

# Private keys and certificates
x=$(grep -nE -e '-----BEGIN' "$file" | sed -E 's/^/-----BEGIN block, line /')
[ -n "$x" ] && add "$x"

# AWS access keys
x=$(grep -nE '\b(AKIA|ASIA)[0-9A-Z]{16}\b' "$file" | sed -E 's/^/AWS access key, line /')
[ -n "$x" ] && add "$x"

# Supabase project URLs, pooler hosts, secret keys, JWTs
x=$(grep -nE '[a-z0-9]{20}\.supabase\.(co|com)|[a-z0-9-]+\.pooler\.supabase\.com|sb_secret_[A-Za-z0-9_-]+|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+' "$file" | sed -E 's/^/Supabase key or URL, line /')
[ -n "$x" ] && add "$x"

if [ -n "$hits" ]; then
  {
    echo "Secrets guard: possible secret in $file"
    printf '%s' "$hits"
    echo "Move the value to SSM Parameter Store (or read non-secret ARNs/URLs from infra/outputs/)."
  } >&2
  exit 2
fi
exit 0
