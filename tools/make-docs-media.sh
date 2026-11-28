#!/bin/sh
# Regenerates docs/images/ from the scripted demo in tools/docs-media/.
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
WORK="$ROOT/build/docs-media"
rm -rf "$WORK" && mkdir -p "$WORK/steps"

# The steps need the repo path (the demo's working folder).
for f in "$ROOT"/tools/docs-media/steps/*.js; do
    sed "s#@ROOT@#$ROOT#g" "$f" >"$WORK/steps/$(basename "$f")"
done

set -- "$WORK/steps/00-setup.js" sleep:1
for f in "$WORK"/steps/[0-9]*.js; do
    name=$(basename "$f" .js)
    [ "$name" = 00-setup ] && continue
    # Suggestions and file lists update asynchronously, so give each step a moment.
    set -- "$@" "$f" sleep:1.2 "shot:docs-$name" "$WORK/steps/bounds.js"
done
"$ROOT/tools/nested-shell.sh" "$@" >"$WORK/run.log"
grep -o 'QA-BOUNDS .*' "$ROOT/build/nested-shell.log" | cut -d' ' -f2- >"$WORK/bounds.jsonl"

python3 "$ROOT/tools/docs-media/compose.py" "$ROOT"
