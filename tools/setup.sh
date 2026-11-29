#!/bin/sh
# Checks what Claude Dock needs and offers to install what is missing.
#   tools/setup.sh          asks before installing (when run in a terminal)
#   tools/setup.sh --yes    installs without asking
#   tools/setup.sh --check  only reports
# Exits 1 only when something the install itself needs is missing; Claude Code
# and the optional programs are reported but never fail it (the popup's /setup
# covers them too).
set -u

MODE=ask
case "${1:-}" in
    --yes) MODE=yes ;;
    --check) MODE=check ;;
    '') [ -t 0 ] || MODE=check ;;
    *) echo "usage: $0 [--yes|--check]" >&2; exit 2 ;;
esac

have() { command -v "$1" >/dev/null 2>&1; }

# Yes when --yes, no when only checking, otherwise asks.
confirm() {
    [ "$MODE" = yes ] && return 0
    [ "$MODE" = check ] && return 1
    printf '%s [y/N] ' "$1"
    read -r answer
    case "$answer" in y | Y | yes) return 0 ;; *) return 1 ;; esac
}

# The package manager's command for a package, by distribution.
package_command() {
    . /etc/os-release 2>/dev/null
    case " ${ID:-} ${ID_LIKE:-} " in
        *' debian '* | *' ubuntu '*) echo "sudo apt install $1" ;;
        *' fedora '* | *' rhel '*) echo "sudo dnf install $1" ;;
        *' arch '*) echo "sudo pacman -S $1" ;;
        *' suse '*) echo "sudo zypper install $1" ;;
        *) echo "" ;;
    esac
}

# Reports a missing program; installs it with the package manager when allowed (needs sudo).
need_package() { # program package-for-apt/dnf/pacman description
    have "$1" && return 0
    command=$(package_command "$2")
    echo "missing: $1 ($3)"
    if [ -z "$command" ]; then
        echo "  install the package that provides $1"
    elif confirm "  run '$command'?"; then
        $command && have "$1" && return 0
    else
        echo "  install it with: $command"
    fi
    return 1
}

# Where installers put claude, which GNOME Shell's PATH may not include.
find_claude() {
    have claude && { command -v claude; return 0; }
    for dir in "$HOME/.local/bin" "$HOME/.claude/local" "$HOME/.npm-global/bin" "$HOME/.local/share/pnpm" \
        "$HOME/.bun/bin" "$HOME/.volta/bin" "$HOME/.nix-profile/bin" /usr/local/bin /usr/bin \
        /home/linuxbrew/.linuxbrew/bin /snap/bin; do
        [ -x "$dir/claude" ] && { echo "$dir/claude"; return 0; }
    done
    return 1
}

failed=0
echo "Required to install:"
need_package gjs gjs "runs the extension's helpers" || failed=1
need_package glib-compile-schemas libglib2.0-bin "compiles the settings schema (libglib2.0-dev-bin on some systems)" || failed=1
need_package gnome-extensions gnome-shell "installs and enables extensions" || failed=1
if have gnome-shell; then
    version=$(gnome-shell --version | sed 's/[^0-9]*\([0-9]*\).*/\1/')
    [ "$version" -ge 45 ] 2>/dev/null || echo "warning: GNOME Shell $version found; this extension needs 45 to 50 (it was developed on 50)"
    [ "$version" -le 50 ] 2>/dev/null || echo "note: GNOME Shell $version is newer than 50, the newest this extension was tested on"
fi

echo "Claude Code:"
claude=$(find_claude) || claude=
if [ -z "$claude" ]; then
    echo "missing: Claude Code (the extension runs it)"
    if confirm "  install it with Anthropic's installer (curl -fsSL https://claude.ai/install.sh | bash)?"; then
        have curl || { echo "  curl is needed for that"; }
        have curl && curl -fsSL https://claude.ai/install.sh | bash
        claude=$(find_claude) || claude=
    else
        echo "  install it from https://docs.claude.com/en/docs/claude-code, or type /setup install in the popup."
        echo "  Already installed somewhere unusual (or behind a wrapper)? Set it in the extension's Settings."
    fi
fi
if [ -n "$claude" ]; then
    echo "found: $claude ($("$claude" --version 2>/dev/null || echo 'did not run'))"
    status=$("$claude" auth status 2>/dev/null)
    case "$status" in
        *'"loggedIn": true'*) echo "signed in" ;;
        *'"loggedIn": false'*)
            echo "not signed in"
            if confirm "  sign in now (opens your browser)?"; then
                "$claude" auth login
            else
                echo "  sign in later with: claude auth login (or /login in the popup)"
            fi ;;
    esac
fi

echo "Optional:"
need_package git git "the review bar and branch list" || true
if ! have gh; then
    echo "missing: gh (PR reviews: comments, approval, copying a pasted link's repository)"
    echo "  install: https://github.com/cli/cli#installation, then run: gh auth login"
elif ! gh auth status >/dev/null 2>&1; then
    echo "gh is installed but not signed in: run gh auth login for PR reviews"
fi
have code || have code-insiders || [ -x /snap/bin/code ] || echo "missing: VS Code (continuing a chat there)"

exit "$failed"
