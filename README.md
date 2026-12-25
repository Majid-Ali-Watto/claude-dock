# Claude Dock

Claude Dock puts Claude Code in your GNOME top bar: a chat popup modelled on the Claude Code panel in VS Code, with PR reviews, MCP server, plugin and skill management, and sign-in and setup help. Press **Super+Alt+C** (or click the Claude icon in the top bar), type a message and press Enter. Shift+Enter starts a new line. It is a GNOME Shell extension (versions 45 to 50) for Ubuntu, Fedora, Debian, Arch and other Linux desktops that use GNOME, and an open-source way to use Anthropic's Claude Code AI coding assistant without leaving the desktop.

Claude Dock is an independent project and is not affiliated with or endorsed by Anthropic. "Claude" and the Claude logo are Anthropic's trademarks.

It runs the Claude Code CLI, so it uses the same sign-in, settings, skills and MCP servers as Claude Code in your terminal and VS Code, and shares its chats with them.

<p align="center"><img src="docs/images/demo.gif" alt="Demo: opening the popup from the top bar, using / commands and @ files, a reply with tool calls and token usage, quick mode, and the chat list" width="594"></p>

## Where it is

The Claude icon in the top bar, next to the system icons. Click it or press **Super+Alt+C**. It shows a blue dot while Claude is working and an orange dot when a reply arrives while the popup is closed.

The logo is Anthropic's, so the extension's code doesn't include it: it uses the copy that comes with your Claude Code installation for VS Code (or Cursor, Windsurf, VSCodium). Without one, it shows its own sparkle icon. (The screenshots below were taken with the logo, and with made-up usage figures, servers, plugins and skills: no real account data.)

![The extension's icon in the GNOME top bar](docs/images/where.png)

## How it works

![Diagram: popup → Claude Dock extension → Claude Code CLI → Claude, the reply streaming back, and the chats shared with the terminal and VS Code](docs/images/how-it-works.svg)

The extension doesn't call the Claude API itself. Each message starts the Claude Code CLI (`claude -p`, resuming the chat's session), which talks to Claude with your existing login and counts against your plan's limits. In quick mode the CLI runs without its tools, so simple questions cost far fewer tokens.

## Features

- **Plan usage.** The strip under the header is one row: **Plan usage  Session 46%  Weekly 29%**, with the refresh button and a maximize button. Maximize opens each limit as a title with its reset time and a bar with the percentage inside it; minimize folds it back to one row to save space. It updates after every message (free) and when you open the popup (`/usage`, which costs no tokens), and turns amber at 80% and red at 95%. From 80% the panel button also shows the session percentage, so you see it without opening the popup.
- **Chats.** Follow-ups continue the same Claude Code session; **+** starts a new chat. Click the chat title to switch between chats, search them (by title or by anything said in them), pin, rename, fork or delete them, or see which are still running. A pinned chat stays at the top; **Fork** makes a new chat that starts as a copy of the conversation (a new Claude Code session), to try another direction. Each of your messages also has three small buttons (dim until you point at it): **Fork** opens a new chat with the conversation up to that message and Claude's answer; **Rewind** takes this chat back to before that message, puts the message back in the box to change and send again, and leaves the longer conversation in Claude Code as a session of its own; **Fork and rewind** is Fork plus putting your files back as they were after that answer (Claude Code restores them from its file checkpoints; it asks first, because your own later changes to those files are overwritten). Fork and Rewind leave your files as they are. Checkpoints cover what Claude changed with its edit tools (not what its commands changed) and exist for work done with this version of Claude Dock or later, and in the terminal and VS Code. Press **Enter** while Claude is still working to queue your next message: it is sent when Claude has finished (Stop clears the queue). Several chats can run at once. When one finishes, or needs your answer, a notification shows a preview and opens the chat when clicked; one that needs your answer also has **Allow** (only when the whole action fits in the notification) and **Deny** buttons (on GNOME 45 it is a plain notification without buttons that doesn't open the chat). Chats resume in the folder they started in, and survive restarts: Claude Code keeps the conversation (it removes sessions after 30 days unless its `cleanupPeriodDays` setting says otherwise), and the popup keeps a small record per chat (the last 50). Unsent text is kept with its chat, and **Up**/**Down** in the message box bring back earlier messages.
- **Approvals.** When the permission mode doesn't let Claude do something by itself (write a file, run a command), the chat shows exactly what it wants with **Allow** and **Deny** buttons, and Claude waits for your answer. **Always allow** appears when Claude Code can remember a rule for it: Claude Code saves the rule itself in this folder's `.claude/settings.local.json`, the same as answering "don't ask again" in the terminal. Not in quick mode, which has no tools.
- **Ask about a selection.** Press **Super+Alt+X** to start a new chat with the text selected in any app (or, if nothing is selected, the clipboard) attached, ready for your question.
- **Working folder.** Click the folder in the header to pick one from the folders you've used, or **Browse…** (also `/folder`). Picking a project that has PR reviews opens its latest review. Folders you pick stay in that list, also after you move to another folder or restart, until you remove them with the **×** on their row (the folder and its chats are kept). A chat that has started keeps its folder, so choosing another one starts a new chat.
- **Chat without a folder.** Pick **No folder: just chat** in that list (or `/folder none`) for a plain conversation, such as learning something. Claude runs with no tools, in an empty folder of its own, so it can't read your files or run anything, and replies are fast and cheap. The Quick chip is hidden because such a chat is always quick.
- **New chat or review (+).** The **+** button in the header offers where the next chat goes: **New chat in this folder** (or this repository, or without a folder), **New chat in another folder…** (the folders you've used, or Browse), or **Review a repository…**. Each is a chat of its own in the same popup; the chat list keeps them all, and the folder list has a VS Code button per folder that opens it there with a new Claude conversation.
- **Review, with or without a pull request.** The bar above any chat in a git repository shows the repository, how the checked-out branch stands against its upstream, **Fetch**, and the two branches of a review as **Source → Target**: the **Source** is the branch with the changes (it starts as the checked-out branch), the **Target** the one they go into (empty until you choose it or a link gives it). The repository you reviewed last is remembered and offered first by **+**. **Fetch** asks origin for its branches: all of them appear in Source, and the ones the review rules keep (`main`, `master`, `develop`, `release/*`, `feature/*`, `hotfix/*`, `bugfix/*`) are downloaded and appear in Target (other remote branches fetched earlier are dropped); a Source branch that isn't downloaded yet comes down when you press **Review**. **Review** first updates both branches from origin (fast-forward only, so it never makes a merge commit or overwrites your commits), checks the Source out, and then Claude reviews, in that chat. Only the difference between the two is reviewed.
  - **With an open pull request** for the two branches: if the repository has its own PR reviewer (a `pr-reviewer` agent, or a `review-pr` command, in its `.claude` folder), that reviewer does the review, including re-reviews and approval. Otherwise it uses the `code-review` skill: it posts a comment on each problem where something needs changing, and approves the pull request when nothing does. On a re-review it first checks whether the earlier comments are resolved, and approves once they are.
  - **Without a pull request** (for example Source `MAR-10`, Target `release/15`, nothing opened yet): nothing is posted anywhere. Claude lists the problems in the chat, most serious first, each with `file:line`, why it matters and the fix.
  - **Afterwards** the chat offers **Fix these issues** (Claude fixes them in the checked-out branch, asking before each change in the default mode, and doesn't commit or push), **Open in VS Code** (continues the conversation there), **Create a pull request** (when there isn't one; it shows you the title and description first), **Copy the review** and **Review again**.
  
  It refuses to switch branches while tracked files have uncommitted changes.
- **A pasted PR link.** Paste a GitHub pull request link (`/pull/N`) or compare link (`/compare/release/15...MAR-10`) in the message box and Claude reviews it: the branches come from the link (read with `gh` for a pull request), the repository is used from this computer if it has a clean checkout of it, and otherwise copied to a temporary folder. That copy is deleted when the review is done; the chat then needs the link again for follow-up questions about the code. Pull requests from forks are not supported.
- **Continue in VS Code.** The **</>** button in the header (or `/vscode`), or the one on any row of the chat list, opens that chat's folder, and any folders added with `/add-dir`, in VS Code and resumes its session in the Claude Code panel there, with the whole conversation. A chat that is still working is interrupted first with Ctrl+C, so nothing is lost, and its session is saved before VS Code opens. VS Code then shows "continue" ready in the message box; press Enter to carry on. Text you've typed but not sent moves along as the message. Each chat opens in its own folder's window, so chats on different repos go to different windows. Needs VS Code with the Claude Code extension, and the folder has to be one VS Code trusts, or the extension stays off in it. If two open windows have a folder of the same name, it can't tell which is the chat's: it says so instead of guessing.
- **Shared with Claude Code.** A chat here is a Claude Code session, so `claude --resume` and the Claude Code panel in VS Code list it, and a session started there appears under **From Claude Code** in the chat list (for the folders you use here). Opening one reads its whole conversation and carries on in the same session. If a chat is continued in VS Code or the terminal, it shows the new messages the next time you open it here.
- **MCP servers, plugins and skills.** The puzzle button in the header (or `/mcp`, `/plugin`, `/skills`) lists them and manages them through Claude Code's own commands, so the terminal and VS Code see the changes too. MCP: add a remote server (link) or a local one (command), for all projects or this folder; sign in to servers that need it; remove them. Plugins: search the marketplaces' catalog and install, enable, disable or uninstall; add a marketplace. Skills: see yours, the folder's and the plugins', open one to edit it, or create a new one. Each screen explains in plain words what it is, keeps its add form closed until you ask, shows a green, amber or red dot per server, offers a few servers to try, and asks "Remove it?" before anything is removed.
- **Friendly start and errors.** A blank chat greets you with a few prompts to start from (they only fill the message box; in a git repository one of them writes a commit message for your changes, without committing). When something fails, the chat says what happened and what to do (no connection, usage limit, not signed in, Claude Code stopped) and keeps the technical message as a detail line.
- **Sign-in.** If Claude Code isn't signed in (or a request is refused for that reason), the popup offers the ways: your Claude account, the Anthropic Console, SSO (each opens a terminal and your browser), or an API key / Amazon Bedrock / Google Vertex AI, which it explains. **Check again** picks it up afterwards.
- **Per chat.** The model, effort and permission mode chips change the current chat only; Settings holds the defaults for new chats.
- **Attachments.** Use the paperclip button or **Ctrl+V** (screenshots, or files copied in Files). The camera button hides the popup, opens GNOME's screenshot tool and attaches what you capture (it is also saved in Pictures/Screenshots). Images up to 3.5 MB are sent inline; other files are passed by path, and their folders are made readable to Claude.
- **/ commands**, most-used first: `/clear`, `/compact`, `/context`, `/model`, `/effort`, `/mode`, `/resume`, `/usage`, `/init`, `/code-review`, `/memory`, `/add-dir`, `/copy`, `/export`, `/status`, `/help`, `/terminal`, `/setup`, `/mcp`, `/plugin`, `/skills`, … plus your skills. Commands Claude Code can't run headless are done by the popup; `/login`, `/doctor` and similar open Claude Code in a terminal.
- **@ files.** Type `@` to pick files and folders from the working folder. Mentioned files are attached and shown as tags. Only paths inside the working folder count as mentions; attach anything else with the paperclip or Ctrl+V.
- **Replies** stream in with Markdown: bold, code, code blocks, lists and tables; each code block has a copy button. Each tool call is one line with a status dot, like in the Claude Code panel in VS Code; click it to see the command, the lines an edit changes (green and red) or the output. A to-do list Claude keeps is shown as a checklist, and when Claude asks to edit a file the approval shows the change.
- **Quick mode** (the **Quick** chip, `/quick`, or Settings): messages go without Claude Code's tools, MCP servers and skills, so a question costs about 4k input tokens instead of about 64k. Claude can't read files or run commands; small text files you attach are sent inline. Claude Code's own context handling still applies (auto-compact, `/compact`, `/context`).
- **Token usage.** Each reply shows its input (and how much came from cache) and output tokens; the toolbar shows how full the chat's context window is, highlighted above 80%; compactions are noted in the chat. `/status` shows the chat's totals and their API list-price equivalent.
- **On/off.** Settings has an **Extension enabled** switch (the same as the one in the Extensions app).
- **Toolbar.** Hover any control for a tooltip. The working folder is in the header.

  ![The toolbar](docs/images/toolbar.png)

  From the left: the **paperclip** attaches files, the **camera** takes a screenshot, then the permission mode, model and effort chips (click to change them for this chat), **Quick**, the context meter, and the **↑ send** button, which becomes a **■ stop** button while Claude works and is faded when there is nothing to send.
- Colours follow the system light/dark style and accent colour.

| Plan usage | A reply with tool calls and usage | / commands |
|---|---|---|
| ![Plan usage](docs/images/plan-usage.png) | ![Chat](docs/images/chat.png) | ![Commands](docs/images/commands.png) |
| **@ files** | **Quick mode** | **Chats** |
| ![Files](docs/images/mentions.png) | ![Quick mode](docs/images/quick-mode.png) | ![Chat list](docs/images/chats.png) |
| **Approvals** | **Working folder, no folder** | **+ new chat or review** |
| ![Approvals](docs/images/approval.png) | ![Folders](docs/images/folders.png) | ![New chat menu](docs/images/new-chat.png) |
| **PR review** | **MCP servers** | **Plugins** |
| ![PR review](docs/images/review.png) | ![MCP servers](docs/images/mcp.png) | ![Plugins](docs/images/plugins.png) |
| **Skills** | **Sign-in** | |
| ![Skills](docs/images/skills.png) | ![Sign-in](docs/images/sign-in.png) | |

## Install

Requires GNOME Shell 45, 46, 47, 48, 49 or 50 (developed and tested on 50; older versions are covered by compatibility code and the stylesheet's fallback colours, so please report anything that looks off there) and the [Claude Code CLI](https://docs.claude.com/en/docs/claude-code), signed in. `git`, `gh` (PR reviews) and VS Code are optional; the features that use them switch off when they are missing.

```bash
make install-pack   # checks what you need (offers to install it), then installs a copy of src/
make enable
```

`make install-pack` and `make install` first run `tools/setup.sh` (also `make deps`). In a terminal it reports what is missing and asks before installing: Claude Code with Anthropic's installer, the packages the install itself needs through your package manager (`sudo`), and a sign-in. `tools/setup.sh --yes` doesn't ask; `--check` only reports. It never installs `gh` or VS Code, only tells you how.

**Claude Code installed some other way?** The extension looks for `claude` on the Shell's PATH, in the folders the native installer, npm (`~/.npm-global`, `NPM_CONFIG_PREFIX`), pnpm, Bun, Volta, mise, asdf, Nix and Homebrew use, and finally in your own shell's PATH (so nvm works). If it is somewhere else, or runs through a wrapper such as `distrobox enter dev -- claude`, set **Claude command** in Settings; it is used exactly as written.

**Already have Claude Code and are signed in?** Nothing to do: the popup uses it as it is, with the same login, settings, MCP servers, skills and plugins.

**Installed from a zip, or something is missing later?** The popup checks the first time it opens each session and speaks up only if there is a problem, with buttons: **Install Claude Code, then sign in** (Anthropic's installer in a terminal, then a choice of how to sign in), or the sign-in methods if it is installed but signed out. `/setup` shows the report any time: the Claude Code version, whether you're signed in and which optional programs are missing.

For development, `make install` links `src/` instead, so the Shell loads whatever is in your working tree (including uncommitted edits and pulled changes) at the next login.

Log out and back in to load it, and again after each change: GNOME on Wayland can't reload extensions in place. To try UI changes without logging out, use `tools/nested-shell.sh`.

Settings: `make prefs`. Change the shortcuts (`toggle-shortcut` opens the popup, `ask-selection-shortcut` asks about the selection):

```bash
gsettings --schemadir src/schemas set org.gnome.shell.extensions.claude-dock toggle-shortcut "['<Super><Alt>a']"
gsettings --schemadir src/schemas set org.gnome.shell.extensions.claude-dock ask-selection-shortcut "['<Super><Alt>s']"
```

## Safety

- Anything the permission mode doesn't allow is shown in the chat for you to Allow or Deny, in full: the whole command or path (up to 800 characters), so you approve what will actually run. Allow applies to that one action. The default mode is **Ask first** (`manual`); **Auto** lets Claude Code's safety check approve commands and edits without asking you. If you stop a chat or close the popup's chat while a question is open, it counts as Deny.
- The selection shortcut reads the primary selection and, failing that, the clipboard, and sends it to Claude only once you send the message.
- `claude -p` skips Claude Code's "trust this folder" check, so a project's `.claude/settings.json` (hooks, permissions) and `.mcp.json` apply without a prompt. Only use folders you trust as the working folder.
- The PR review runs `git fetch`, `git switch`, `git pull --ff-only` and `git fetch` into local branches in the repository you choose, and copies GitHub repositories with `gh repo clone` into a temporary folder (`~/.cache/claude-dock/reviews`, kept for follow-up questions until the review chat is deleted). Review chats are deleted after 7 days without activity (pinned ones are kept), and deleting one, automatically or by hand, also deletes its Claude Code session (so it leaves `claude --resume` and VS Code too) and its temporary copy. Everything runs without a terminal (so it never asks for a password), with `core.fsmonitor` off, and never forces anything. Fetching contacts the remote like any `git fetch`, and switching runs the repository's own hooks. A review chat can use tools in that repository like any other chat, subject to the permission mode.
- Installing Claude Code (the installer) and signing in run in a terminal you can see, and only when you click the button or type `/setup install`. The extension never stores an API key. MCP servers, plugins and skills you add apply to Claude Code everywhere (they are saved in Claude Code's own settings or the folder's `.mcp.json`), and Remove and Uninstall ask first. Names typed into those forms are checked before they reach the CLI.
- Chats here are Claude Code sessions in `~/.claude/projects`, so anything said in them is also visible to the terminal and VS Code, and a session continued there replaces what this popup shows for it the next time you open it.
- A chat without a folder has no tools, no MCP servers and no skills, and runs in an empty folder, so it can't touch your files.
- **Stop** is Ctrl+C, so Claude Code saves the session and can be resumed; it is killed only if it hasn't exited after 4 seconds.
- The popup keeps a small record of each chat in `~/.local/share/claude-dock/history.json` (readable only by you): title, folder, options, unsent text, a few recent messages for search and Up/Down recall. The conversation itself is in Claude Code's session file, so nothing is stored twice. If the file is ever damaged, it is kept as `history-damaged-<time>.json` and you are told; copies made for PR reviews are then not cleaned up until you delete that file. Pasted images too large to send inline are kept in `~/.cache/claude-dock/` for a day.

## Develop

| Command | What it does |
|---|---|
| `make test` | Unit tests (no GNOME Shell needed) |
| `tools/nested-shell.sh STEP...` | Runs the extension in a headless nested Shell and takes screenshots, without touching your session. See the comment at the top of the script |
| `make deps` | Check what the extension needs (Claude Code, git, gh, …) and offer to install it; runs before `make install` |
| `make logs` | Follow GNOME Shell's log |
| `make pack` | Build a zip in `build/` |
| `make docs-media` | Regenerate the screenshots and demo GIF in `docs/images/` (scripted, no requests to Claude) |

```
src/                    the extension, as installed
  extension.js          entry point
  prefs.js              settings window
  lib/claude/           Claude Code CLI: client, finding it, setup and sign-in, sessions, MCP/plugins/skills, tool and error text
  lib/chat/             chats, shared store, history, attachments
  lib/commands/         / command catalog, / and @ suggestions
  lib/git.js            branches, switch, review prompt (PR review)
  lib/review.js         PR links, which branches to keep and update, temporary copies
  lib/ui/               indicator (panel button); panel/ (the popup: coordinator, message box, chat actions, commands),
                        review/ (review bar and reviews), views/ (chat view, lists, MCP/plugins/skills screens), widgets/
  icons/, styles/, schemas/
tests/                  unit tests
tools/                  development scripts (setup check, nested Shell, docs media)
docs/images/            README screenshots, demo GIF, diagram
```

`CLAUDE.md` has the architecture notes and the non-obvious rules.

## Author and contact

**Majid Ali**, Full Stack Web Developer (Islamabad, Pakistan).

- Email: [majidaliqau@gmail.com](mailto:majidaliqau@gmail.com)
- Portfolio: [majidev.netlify.app](https://majidev.netlify.app)
- LinkedIn: [majid-ali-074b97245](https://www.linkedin.com/in/majid-ali-074b97245/)
- GitHub: [@Majid-Ali-Watto](https://github.com/Majid-Ali-Watto)

Bug reports and ideas: [open an issue](https://github.com/Majid-Ali-Watto/claude-dock/issues).

## License

[MIT](LICENSE). The Claude logo seen in the screenshots is Anthropic's artwork, not part of this project and not covered by this license; "Claude" and "Claude Code" are Anthropic's names, and this project is not affiliated with or endorsed by Anthropic.
