# Claude Quick Ask

A GNOME Shell 50 extension. Press **Super+Alt+C** (or click the **?** icon in the top bar), type a question, press Enter, and Claude's answer streams into the popup.

## Files

| File | Purpose |
|---|---|
| `extension.js` | Panel button, popup UI, keyboard shortcut |
| `claudeClient.js` | Runs `claude -p` (Claude Code CLI) and streams its answer |
| `prefs.js` | Settings window: model, effort |
| `schemas/` | Stored settings. Run `glib-compile-schemas schemas/` after editing |

## Run it

The folder is symlinked to `~/.local/share/gnome-shell/extensions/claude-quick-ask@learning.local`.

Test in a nested Shell (safe, opens in a window):

```bash
dbus-run-session gnome-shell --devkit --wayland
# inside the nested session's terminal:
gnome-extensions enable claude-quick-ask@learning.local
```

Or log out and back in, then run `gnome-extensions enable claude-quick-ask@learning.local`.

Sign-in: the extension runs the Claude Code CLI (`~/.local/bin/claude` or `claude` on `PATH`), so it uses the same login as Claude Code in the terminal and VS Code (`~/.claude/.credentials.json`). Run `claude` once and log in if you haven't. Change model and effort with `gnome-extensions prefs claude-quick-ask@learning.local`.

Watch logs: `journalctl -f -o cat /usr/bin/gnome-shell`

## Change the shortcut

```bash
gsettings --schemadir schemas set org.gnome.shell.extensions.claude-quick-ask toggle-shortcut "['<Super><Alt>a']"
```

## Ideas for next steps

- Keep a conversation going (send earlier turns in `messages`)
- Render Markdown (bold, code) using Pango markup
- A "Stop" button that cancels the request
- Ask about the clipboard contents ("explain this")
