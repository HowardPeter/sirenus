#!/usr/bin/env bash
# PreToolUse ownership check (see .kiro/steering/structure.md). No LLM.
# Reads the hook event JSON on stdin (tool_input.path), or takes paths as arguments.
# Silent and exit 0 when the path is Kiro's. Exit 2 with a reason on stderr when it is not.
set -u

paths=()
if [ "$#" -gt 0 ]; then
  paths=("$@")
elif [ ! -t 0 ]; then
  while IFS= read -r p; do paths+=("$p"); done < <(
    cat | grep -oE '"(path|file_path|filePath|filepath|target_file|source|destination)"[[:space:]]*:[[:space:]]*"[^"]+"' \
        | sed -E 's/^"[^"]+"[[:space:]]*:[[:space:]]*"//; s/"$//'
  )
fi

root="$(pwd)"
blocked='^(infra/|contracts/|\.kiro/steering/|CLAUDE\.md$|\.claude/|docs/|\.github/|docker/|scripts/)'

for p in "${paths[@]+"${paths[@]}"}"; do
  rel="${p#"$root"/}"
  rel="${rel#./}"
  if printf '%s' "$rel" | grep -qE "$blocked"; then
    {
      echo "Ownership guard: Kiro does not own '$rel' (see .kiro/steering/structure.md)."
      echo "Do not write it. Note the needed change (resource, permission, output, contract field) in the current spec's design.md, or tell the owner."
    } >&2
    exit 2
  fi
done
exit 0
