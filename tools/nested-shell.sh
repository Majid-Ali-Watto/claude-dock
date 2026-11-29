#!/bin/sh
# Runs the extension in a headless nested GNOME Shell and drives it, so UI
# changes can be checked without logging out. Settings live in memory and
# data in a temporary folder, so your real settings and chats are untouched.
#
#   tools/nested-shell.sh STEP...
#
# Steps run in order:
#   FILE.js     evaluated inside the Shell (Main is in scope); the result is printed
#   'js:CODE'   the same, inline
#   sleep:N     wait N seconds (requests and file loading are asynchronous)
#   shot:NAME   screenshot to build/shots/NAME.png
#
# Example: tools/nested-shell.sh 'js:Main.panel.statusArea["claude-quick-ask@learning.local"].menu.open()' sleep:1 shot:open
# The Shell's log (and any JS errors) is written to build/nested-shell.log.
set -eu

ROOT=$(cd "$(dirname "$0")/.." && pwd)
UUID=claude-quick-ask@learning.local

if [ "${QA_NESTED_INNER:-}" != 1 ]; then
    # Start again in a clean environment: variables from sandboxes such as the
    # VS Code snap (GTK_PATH, GSETTINGS_SCHEMA_DIR, …) make the nested Shell crash.
    DATA=$(mktemp -d)
    # Its own cache too (reload copies and review copies go there), so nothing is left in yours.
    # Its own runtime folder too: GNOME Shell keeps a crash marker there
    # (gnome-shell-disable-extensions) for its first 60 s. Killed sooner in the
    # real folder, the nested Shell leaves the marker behind, and the real
    # session then turns off all extensions at the next logout.
    RUNTIME=$(mktemp -d)
    chmod 700 "$RUNTIME"
    mkdir -p "$DATA/gnome-shell/extensions" "$ROOT/build/shots"
    : >"$ROOT/build/nested-shell.log"
    ln -s "$ROOT/src" "$DATA/gnome-shell/extensions/$UUID"
    glib-compile-schemas "$ROOT/src/schemas"
    status=0
    env -i HOME="$HOME" USER="${USER:-}" LANG=C.UTF-8 PATH="/usr/local/bin:/usr/bin:/bin:$HOME/.local/bin" \
        XDG_RUNTIME_DIR="$RUNTIME" XDG_DATA_HOME="$DATA" XDG_CACHE_HOME="$DATA/cache" GSETTINGS_BACKEND=memory QA_NESTED_INNER=1 \
        dbus-run-session -- "$0" "$@" 2>>"$ROOT/build/nested-shell.log" || status=$?
    rm -rf "$DATA" "$RUNTIME"
    exit $status
fi

call() {
    # gdbus parses arguments as GVariant text, which would decode escapes such
    # as \n inside the JavaScript; pass it as a quoted GVariant string instead.
    quoted=$(printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e "s/'/\\\\'/g")
    gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell \
        --method org.gnome.Shell.Eval "'$quoted'"
}

gnome-shell --headless --wayland --virtual-monitor 1400x1000 --unsafe-mode >>"$ROOT/build/nested-shell.log" 2>&1 &
SHELL_PID=$!
trap 'kill $SHELL_PID 2>/dev/null || true' EXIT

i=0
until call 1 >/dev/null 2>&1; do
    i=$((i + 1))
    [ $i -lt 60 ] || { echo "Nested Shell did not start; see build/nested-shell.log"; exit 1; }
    sleep 0.5
done
call "Main.extensionManager.enableExtension('$UUID')" >/dev/null
# Wait until the panel button exists (loading the extension is asynchronous).
i=0
until call "!!Main.panel.statusArea['$UUID']" | grep -q "'true'"; do
    i=$((i + 1))
    [ $i -lt 40 ] || { echo "Extension did not load; see build/nested-shell.log"; exit 1; }
    sleep 0.25
done

for step in "$@"; do
    case "$step" in
    sleep:*) sleep "${step#sleep:}" ;;
    shot:*)
        gdbus call --session --dest org.gnome.Shell.Screenshot --object-path /org/gnome/Shell/Screenshot \
            --method org.gnome.Shell.Screenshot.Screenshot false false "$ROOT/build/shots/${step#shot:}.png" >/dev/null
        echo "screenshot: build/shots/${step#shot:}.png" ;;
    js:*) printf '%s -> %s\n' "$step" "$(call "${step#js:}")" ;;
    *) printf '%s -> %s\n' "$step" "$(call "$(cat "$step")")" ;;
    esac
done
