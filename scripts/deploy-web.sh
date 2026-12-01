#!/usr/bin/env bash
# M7 control room: builds web/ and uploads it to the web bucket, then invalidates CloudFront.
# Run by the owner after `terraform apply` in infra/core (names from infra/outputs/core.json).
#
# config.json is never uploaded or deleted: Terraform owns the deployed one, and Vite copies a
# developer's git-ignored web/public/config.json into dist/.
# drill.json is never uploaded or deleted either: infra/demo owns it (M8). Deleting it would turn the
# drill off in the web.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUTPUTS="$ROOT/infra/outputs/core.json"
WEB="$ROOT/web"

usage() {
  cat <<USAGE
Usage: $(basename "$0") [--skip-build]

  --skip-build  Upload the existing web/dist as is.
  -h, --help    This text.

Env: AWS_REGION / AWS_PROFILE as usual (region defaults to core.json).
USAGE
}

BUILD=1
while [[ $# -gt 0 ]]; do
  case "$1" in
    --skip-build) BUILD=0; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

need() { command -v "$1" >/dev/null || { echo "missing dependency: $1" >&2; exit 1; }; }
need aws; need jq
if [[ "$BUILD" == 1 ]]; then need npm; fi

[[ -f "$OUTPUTS" ]] || { echo "missing $OUTPUTS: apply infra/core first" >&2; exit 1; }
out() { jq -r --arg k "$1" '.[$k] // empty' "$OUTPUTS"; }

if [[ -z "${AWS_REGION:-}" && -z "${AWS_DEFAULT_REGION:-}" ]]; then
  AWS_REGION="$(out region)"
  export AWS_REGION
fi

BUCKET="$(out web_bucket)"
DIST_ID="$(out cloudfront_distribution_id)"
[[ -n "$BUCKET" && -n "$DIST_ID" ]] \
  || { echo "web_bucket or cloudfront_distribution_id not in $OUTPUTS: apply the M7 infra first" >&2; exit 1; }

if [[ "$BUILD" == 1 ]]; then
  (cd "$WEB" && npm ci && npm run build)
fi
[[ -f "$WEB/dist/index.html" ]] || { echo "missing web/dist/index.html: the build failed or was skipped" >&2; exit 1; }

S3="s3://$BUCKET"
KEEP=(--exclude config.json --exclude config.example.json --exclude drill.json)

# 1. Content-hashed assets, before the page that names them.
if [[ -d "$WEB/dist/assets" ]]; then
  aws s3 sync "$WEB/dist/assets/" "$S3/assets/" --cache-control "public,max-age=31536000,immutable"
fi
# 2. Other files (favicon and the like), without deleting anything yet.
aws s3 sync "$WEB/dist/" "$S3/" "${KEEP[@]}" --exclude index.html --exclude "assets/*" --cache-control "no-cache"
# 3. The page. cp, not sync: an index.html of the same size must still be replaced.
aws s3 cp "$WEB/dist/index.html" "$S3/index.html" --cache-control "no-cache" --content-type "text/html; charset=utf-8"
# 4. Remove what the build no longer has. Excluded keys are never deleted.
aws s3 sync "$WEB/dist/" "$S3/" "${KEEP[@]}" --size-only --delete

aws cloudfront create-invalidation --distribution-id "$DIST_ID" --paths /index.html >/dev/null

echo "deployed to $(out web_url) (a minute or so for the invalidation)"
