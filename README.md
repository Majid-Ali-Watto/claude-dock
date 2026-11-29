# Claude Quick Ask

A GNOME Shell 50 extension with a chat popup modelled on the Claude Code panel in VS Code. Press **Super+Alt+C** (or click the Claude icon in the top bar), type a message and press Enter. Shift+Enter starts a new line.

It runs the Claude Code CLI, so it uses the same sign-in, settings, skills and MCP servers as Claude Code in your terminal and VS Code.

<p align="center"><img src="docs/images/demo.gif" alt="Demo: opening the popup from the top bar, using / commands and @ files, a reply with tool calls and token usage, quick mode, and the chat list" width="594"></p>

## Where it is

The Claude icon in the top bar, next to the system icons. Click it or press **Super+Alt+C**. It shows a blue dot while Claude is working and an orange dot when a reply arrives while the popup is closed.

The logo is Anthropic's, so this project doesn't include it: the extension uses the copy that comes with your Claude Code installation for VS Code (or Cursor, Windsurf, VSCodium). Without one, it shows its own sparkle icon. (The screenshots below were taken with the logo.)

![The extension's icon in the GNOME top bar](docs/images/where.png)

## How it works

![Diagram: popup → Claude Quick Ask extension → Claude Code CLI → Claude, and the reply streaming back](docs/images/how-it-works.svg)

The extension doesn't call the Claude API itself. Each message starts the Claude Code CLI (`claude -p`, resuming the chat's session), which talks to Claude with your existing login and counts against your plan's limits. In quick mode the CLI runs without its tools, so simple questions cost far fewer tokens.

## Features

- **Plan usage.** One click on the icon shows your 5-hour session and weekly limits: how much is used, when each resets and how long until then. It updates after every message (free) and when you open the popup (`/usage`, which costs no tokens), and turns amber at 80% and red at 95%.
- **Chats.** Follow-ups continue the same Claude Code session; **+** starts a new chat. Click the chat title to switch between chats, search them (by title or by anything said in them), rename or delete them, or see which are still running. Several chats can run at once. When one finishes, or needs your answer, a notification shows a preview and opens the chat when clicked. Chats (the last 50) survive restarts and resume in the folder they started in. Unsent text is kept with its chat, and **Up**/**Down** in the message box bring back earlier messages.
- **Approvals.** When the permission mode doesn't let Claude do something by itself (write a file, run a command), the chat shows exactly what it wants with **Allow** and **Deny** buttons, and Claude waits for your answer. Not in quick mode, which has no tools.
- **Ask about a selection.** Press **Super+Alt+X** to start a new chat with the text selected in any app (or, if nothing is selected, the clipboard) attached, ready for your question.
- **Working folder.** Click the folder in the header to pick one from the folders you've used, or **Browse…** (also `/folder`). A chat that has started keeps its folder, so choosing another one starts a new chat.
- **Per chat.** The model, effort and permission mode chips change the current chat only; Settings holds the defaults for new chats.
- **Attachments.** Use the paperclip button or **Ctrl+V** (screenshots, or files copied in Files). The camera button hides the popup, opens GNOME's screenshot tool and attaches what you capture (it is also saved in Pictures/Screenshots). Images up to 3.5 MB are sent inline; other files are passed by path, and their folders are made readable to Claude.
- **/ commands**, most-used first: `/clear`, `/compact`, `/context`, `/model`, `/effort`, `/mode`, `/resume`, `/usage`, `/init`, `/code-review`, `/memory`, `/add-dir`, `/copy`, `/export`, `/status`, `/help`, `/terminal`, … plus your skills. Commands Claude Code can't run headless are done by the popup; `/login`, `/doctor` and similar open Claude Code in a terminal.
- **@ files.** Type `@` to pick files and folders from the working folder. Mentioned files are attached and shown as tags. Only paths inside the working folder count as mentions; attach anything else with the paperclip or Ctrl+V.
- **Replies** stream in with Markdown: bold, code, code blocks, lists and tables; each code block has a copy button. Each tool call gets a status dot.
- **Quick mode** (the **Quick** chip, `/quick`, or Settings): messages go without Claude Code's tools, MCP servers and skills, so a question costs about 4k input tokens instead of about 64k. Claude can't read files or run commands; small text files you attach are sent inline. Claude Code's own context handling still applies (auto-compact, `/compact`, `/context`).
- **Token usage.** Each reply shows its input (and how much came from cache) and output tokens; the toolbar shows how full the chat's context window is, highlighted above 80%; compactions are noted in the chat. `/status` shows the chat's totals and their API list-price equivalent.
- **Toolbar.** Hover any control for a tooltip. The working folder is in the header.

  ![The toolbar](docs/images/toolbar.png)

  From the left: the **paperclip** attaches files, the **camera** takes a screenshot, then the permission mode, model and effort chips (click to change them for this chat), **Quick**, the context meter, and the **↑ send** button, which becomes a **■ stop** button while Claude works and is faded when there is nothing to send.
- Colours follow the system light/dark style and accent colour.

| Plan usage | A reply with tool calls and usage | / commands |
|---|---|---|
| ![Plan usage](docs/images/plan-usage.png) | ![Chat](docs/images/chat.png) | ![Commands](docs/images/commands.png) |
| **@ files** | **Quick mode** | **Chats** |
| ![Files](docs/images/mentions.png) | ![Quick mode](docs/images/quick-mode.png) | ![Chat list](docs/images/chats.png) |
| **Approvals** | **Working folder** | |
| ![Approvals](docs/images/approval.png) | ![Folders](docs/images/folders.png) | |

## Install

Requires GNOME Shell 50 and the [Claude Code CLI](https://docs.claude.com/en/docs/claude-code) (`claude` on `PATH` or in `~/.local/bin`). Run `claude` once to sign in.

```bash
make install-pack   # installs a copy of src/ into ~/.local/share/gnome-shell/extensions
make enable
```

For development, `make install` links `src/` instead, so the Shell loads whatever is in your working tree (including uncommitted edits and pulled changes) at the next login.

Log out and back in to load it, and again after each change: GNOME on Wayland can't reload extensions in place.

Settings: `make prefs`. Change the shortcuts (`toggle-shortcut` opens the popup, `ask-selection-shortcut` asks about the selection):

```bash
gsettings --schemadir src/schemas set org.gnome.shell.extensions.claude-quick-ask toggle-shortcut "['<Super><Alt>a']"
gsettings --schemadir src/schemas set org.gnome.shell.extensions.claude-quick-ask ask-selection-shortcut "['<Super><Alt>s']"
```

## Safety

- Anything the permission mode doesn't allow is shown in the chat for you to Allow or Deny, in full: the whole command or path (up to 800 characters), so you approve what will actually run. Allow applies to that one action. The default mode is **Ask first** (`manual`); **Auto** lets Claude Code's safety check approve commands and edits without asking you. If you stop a chat or close the popup's chat while a question is open, it counts as Deny.
- The selection shortcut reads the primary selection and, failing that, the clipboard, and sends it to Claude only once you send the message.
- `claude -p` skips Claude Code's "trust this folder" check, so a project's `.claude/settings.json` (hooks, permissions) and `.mcp.json` apply without a prompt. Only use folders you trust as the working folder.
- Chats are saved to `~/.local/share/claude-quick-ask/history.json`, readable only by you. Pasted images too large to send inline are kept in `~/.cache/claude-quick-ask/` for a day.

## Develop

| Command | What it does |
|---|---|
| `make test` | Unit tests (no GNOME Shell needed) |
| `tools/nested-shell.sh STEP...` | Runs the extension in a headless nested Shell and takes screenshots, without touching your session. See the comment at the top of the script |
| `make logs` | Follow GNOME Shell's log |
| `make pack` | Build a zip in `build/` |
| `make docs-media` | Regenerate the screenshots and demo GIF in `docs/images/` (scripted, no requests to Claude) |

```
src/                    the extension, as installed
  extension.js          entry point
  prefs.js              settings window
  lib/claude/           Claude Code CLI client
  lib/chat/             chats, history, attachments
  lib/commands/         / command catalog, / and @ suggestions
  lib/ui/               indicator (popup), chat view, chat list, widgets
  helpers/              subprocess helpers (GTK file chooser)
  icons/, styles/, schemas/
tests/                  unit tests
tools/                  development scripts (nested Shell, docs media)
docs/images/            README screenshots, demo GIF, diagram
```

`CLAUDE.md` has the architecture notes and the non-obvious rules.
