#!/bin/sh
# Stands in for the Claude Code CLI while the docs images are made, so no real
# account, server or plugin list is ever read or shown. The scripted steps put
# their own demo data on screen; this only answers the checks the popup makes.
case "$1" in
    --version) echo "2.1.0 (Claude Code)" ;;
    auth) echo '{"loggedIn": true}' ;;
    plugin) echo '{"installed": [], "available": []}' ;;
esac
exit 0
