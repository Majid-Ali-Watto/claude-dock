# Claude Quick Ask

GNOME Shell 50 extension: a panel popup that chats with Claude by running the Claude Code CLI (`claude -p`). It works like the Claude Code panel in VS Code: several chats, history, `/` commands, `@` files, attachments.

## Layout

`src/` is exactly what gets installed (`make install` links it into `~/.local/share/gnome-shell/extensions/claude-quick-ask@learning.local`).

```
src/
  extension.js            entry point: adds the indicator and the shortcut
  prefs.js                settings window (GTK 4 / Adwaita, separate process)
  metadata.json, schemas/ extension info and GSettings schema
  stylesheet-dark.css     Shell loads the one matching the system style;
  stylesheet-light.css      both @import styles/base.css
  icons/                  panel, send and stop icons (*-symbolic.svg is recoloured by the Shell;
                          use filled shapes only, since the Shell forces fill and ignores strokes)
  helpers/filePicker.js   GTK file chooser, run as a subprocess
  lib/
    choices.js            models, efforts, permission modes (used by prefs too)
    files.js              async file checks (fileType)
    claude/client.js      runs the CLI, parses its stream-json output
    claude/planUsage.js   5-hour and weekly limits (rate_limit_event, /usage)
    chat/chat.js          one conversation: sends, records items, owns its view
    chat/history.js       saves chats to $XDG_DATA_HOME/claude-quick-ask/history.json
    chat/attachments.js   picked/pasted files, images and selected text -> API content blocks
    chat/promptRecall.js  Up/Down history of sent messages (pure logic)
    commands/catalog.js   the / command list and helpers for popup-run commands
    commands/completions.js  what to suggest for / and @, @mention resolution
    ui/indicator.js       panel button + popup; routes commands, owns the chats
    ui/chatView.js, chatList.js, folderList.js, suggestionList.js, planUsageView.js, widgets.js,
      markdown.js, format.js, claudeIcon.js
tests/                    unit tests (gjs, no Shell)
tools/nested-shell.sh     runs the extension in a headless nested Shell
```

## Commands

- `make test`: unit tests. Run after any change to `lib/` logic.
- `make install`: compile the schema and link `src/` (development). `make install-pack` installs a copy instead. The running Shell keeps the old code until you log out and back in (Wayland can't reload extensions).
- `tools/nested-shell.sh STEP...`: check UI changes without logging out. It starts a headless nested Shell with in-memory settings and a temporary data folder, enables the extension, then runs steps: `js:CODE` (evaluated in the Shell, `Main` in scope), `sleep:N`, `shot:NAME` (saved to `build/shots/NAME.png`). Errors go to `build/nested-shell.log`. Example:
  `tools/nested-shell.sh 'js:Main.panel.statusArea["claude-quick-ask@learning.local"].menu.open()' sleep:1 shot:open`
- `make docs-media`: regenerate `docs/images/` (demo GIF, screenshots) from the scripted steps in `tools/docs-media/steps/`. Rerun after visible UI changes. `docs/images/how-it-works.svg` is hand-written.
- `make pack`: zip for distribution. `make logs`: follow the real Shell's log.

## Things that matter

- **Two processes, two toolkits.** Code under `lib/` runs inside GNOME Shell (St/Clutter, no GTK). `prefs.js` runs in a separate GTK process. Modules imported by `prefs.js` (only `lib/choices.js` today) must not import St, Clutter or Shell modules. GTK dialogs from the Shell side must run as a subprocess (see `helpers/filePicker.js`).
- **No blocking I/O in the Shell.** Use the async Gio APIs and subprocesses (`lib/files.js` for existence/type checks); a sync call freezes the whole desktop. Drain every pipe you open: a full stderr pipe blocks the CLI.
- **Trust boundary.** `claude -p` skips the folder-trust check, so the working folder's project settings and hooks apply. @mentions resolve only inside the working folder (a mention adds its folder via `--add-dir`); `git` runs with `core.fsmonitor=false`. Default permission mode is `manual`.
- **CLI contract** (`lib/claude/client.js`): the message goes in on stdin with `--input-format stream-json` (so it can carry images); output is `--output-format stream-json --verbose --include-partial-messages`. Follow-ups use `--resume <session_id>` from the `system/init` message, which also lists `slash_commands`, `skills` and `terminal_slash_commands`. Reply text streams as `stream_event` deltas, except slash-command output, which only arrives as a whole `assistant` message. Approvals: unless the request is quick, `--permission-prompt-tool stdio` makes the CLI print a `control_request` (`can_use_tool`: `tool_name`, `input`) and wait for a `control_response` on stdin (`{behavior: 'allow', updatedInput}` or `{behavior: 'deny', message}`). So stdin stays open until the `result` message, and writes go through one queue. `onPermission` in `ask()` answers; `Chat` shows the request and resolves it (stop, dispose and the end of the request deny it). Quick and `/usage` runs use `--permission-prompts none`.
- **Don't call `St.Clipboard.get_text` from inside another clipboard callback**: it crashes the Shell. `askAboutSelection` asks for both at once and acts on an idle.
- **Per chat state.** `chat.options` (model/effort/permissionMode; absent = Settings default), `chat.draft` (unsent text; a blank chat with a draft is kept and listed) and `chat.cwd` (`null` until the first message: follows the Settings folder, or the header's choice) are saved in history. `Chat.send` and `onChange(chat, save, event)` are the only places that talk to the indicator.
- **Quick mode** adds `--tools "" --strict-mcp-config` (and `--disable-slash-commands` unless the message is a /command), cutting a request from ~64k to ~4k input tokens while keeping Claude Code's prompt and auto-compact. Without tools, file attachments must be inlined (`withText` in `lib/chat/attachments.js`). Modes can change between turns of the same session; the first request after a switch re-caches the history.
- **Plan usage** (`lib/claude/planUsage.js`): every request emits a `rate_limit_event` (`unifiedWindows.five_hour` / `seven_day`: utilization 0–1, `resetsAt` in seconds). `/usage` is answered locally by Claude Code (0 tokens) and is parsed as text; it runs with `--no-session-persistence` so refreshes don't add sessions to Claude Code's history.
- **The Claude logo** is Anthropic's ("all rights reserved"), so it is not in the repo: `lib/ui/claudeIcon.js` loads it at runtime from the user's Claude Code editor extension (`claude-logo{,-pending,-done}.svg`), falling back to `icons/claude-quick-ask-symbolic.svg`. The panel button and notifications use it. `make docs-media` runs on your machine, so the images in `docs/images/` show the logo too: that publishes Anthropic's artwork in the repo, so check its terms before making the repo public.
- **Usage** comes from the `result` message (`usageFromResult` in `lib/claude/client.js`): context size is the last API call's input + output; `modelUsage[model].contextWindow` gives the window. Compaction arrives as `system/status` (`compacting`) and `system/compact_boundary` with `pre_tokens`/`post_tokens`.
- **Slash commands** are declared in `lib/commands/catalog.js` with `runs: 'local' | 'cli' | 'terminal'`. Print mode refuses several interactive commands (/help, /status, /memory, /export, /add-dir, …), so those are `local` and handled in `QuickAskIndicator._runCommand`. Test whether a command works headless before marking it `cli`.
- **Every control has a tooltip** saying what it does and why it is there: `setTooltip(actor, text | () => text)` in `lib/ui/widgets.js` (St has no tooltips of its own), or the `tooltipText` argument of `iconButton`/`chipButton`. In `prefs.js`, rows use `tooltip_text`.
- **Clutter.FlowLayout gives St children zero height in Shell 50.** Use `ChipRow` (`lib/ui/widgets.js`) rather than FlowLayout.
- **The popup is one non-reactive `PopupBaseMenuItem`.** The theme dims insensitive items; `stylesheet-*.css` override `.qa-item:insensitive` to keep text at full colour.
- **Colours follow the system.** Neutral backgrounds use translucent grey; the input box copies the theme's StEntry colours per style; focus and the send button use `-st-accent-color`. Don't hard-code brand colours for controls.
- **Running Shell tools from VS Code's snap terminal**: snap variables (`GSETTINGS_SCHEMA_DIR`, `GTK_PATH`, …) break `gnome-shell` and `gjs` GTK code. `tools/nested-shell.sh` starts from a clean `env -i` environment for this reason.

## Style

Plain modern JavaScript (ES modules, GJS), 4-space indent, single quotes, GNOME Shell's own code style. Class names in CSS start with `qa-`. Comments explain why, not what.
