# Claude developer topics in Claude Dock

This page maps the Claude Certified Developer – Foundations (CCDV-F) exam domains to the parts of Claude Dock that apply them, with where each one is in the code.

Claude Dock does not call the Claude API directly. It runs the Claude Code CLI (`claude -p`), so most topics show up as CLI flags, the CLI's stream-json messages and Claude Code's own files.

## Exam domains and coverage

The domains and weights are from the blueprint in effect since 7 December 2026, as reported by third-party study guides ([studytech.ai](https://studytech.ai/blog/claude-certified-developer-foundations-exam-guide), [aicertguides.com](https://aicertguides.com/ccdv-f), [timolabs.dev](https://www.timolabs.dev/claude-certification-exam-changes)). Check Anthropic's official exam guide before relying on the exact figures.

Coverage is a judgment of how much of each domain this project exercises:

- **Strong**: the domain's main ideas are used in working code.
- **Partial**: some ideas are used and others are absent. The gaps are listed.

| Domain | Exam weight | Coverage in Claude Dock | What is missing |
|---|---|---|---|
| Applications and Integration | 20% | Partial | No direct Messages API or SDK calls, no batching. Integration goes through the CLI. |
| Agents and Workflows | 17% | Strong | |
| Prompt and Context Engineering | 15% | Strong | No custom system prompts (on purpose, to keep the prompt cache). |
| Model Selection and Optimization | 12% | Strong | |
| Eval, Testing, and Debugging | 10% | Partial | Unit and CLI-contract tests only. No evals of Claude's output quality. |
| Tools and MCP | 10% | Partial | Uses and manages tools and MCP servers, but defines no tool schemas and builds no MCP server. |
| Claude Code | 8% | Strong | |
| Security and Safety | 8% | Strong | |

Counting Strong as the full weight and Partial as half gives roughly 80% of the exam's weight touched by this project:

20 × ½ + 17 + 15 + 12 + 10 × ½ + 10 × ½ + 8 + 8 = **80%**

## Topics and where they are used

| Topic | Domain | How Claude Dock uses it | Where |
|---|---|---|---|
| Agentic loop and streaming | Applications and Integration | Reads the CLI's stream-json output line by line and shows reply text as it arrives. | [src/lib/claude/client.js](../src/lib/claude/client.js) (`ask`, `ReplyParser`) |
| Multimodal input | Applications and Integration | Images go in as base64 content blocks, and text files are inlined when tools are off. | [src/lib/chat/attachments.js](../src/lib/chat/attachments.js) |
| Authentication | Applications and Integration | Checks sign-in with `claude auth status`, and signs in with a Claude account, the Console or SSO. An API key goes in Claude Code's settings and is never stored by the extension. | [src/lib/claude/setup.js](../src/lib/claude/setup.js) |
| Process control | Applications and Integration | Stop sends SIGINT so the session is saved, then SIGKILL after 4 seconds. | [src/lib/claude/client.js:120](../src/lib/claude/client.js#L120) |
| Sessions, resume and fork | Agents and Workflows | `--resume` continues a conversation and `--fork-session` branches it. Chats are Claude Code sessions, so they are shared with the terminal and VS Code. | [src/lib/claude/client.js:207](../src/lib/claude/client.js#L207), [src/lib/claude/sessions.js](../src/lib/claude/sessions.js), [src/lib/ui/panel/chatActions.js](../src/lib/ui/panel/chatActions.js) |
| Checkpoints and rewind | Agents and Workflows | File checkpoints are switched on, and `--rewind-files` restores files to an earlier message. | [src/lib/claude/client.js:25](../src/lib/claude/client.js#L25) (`rewindFiles`) |
| Subagents | Agents and Workflows | Creates and lists `.claude/agents/*.md` files. PR review hands work to the repository's own `pr-reviewer` agent. | [src/lib/claude/manage.js:243](../src/lib/claude/manage.js#L243), [src/lib/review.js:31](../src/lib/review.js#L31) |
| Background agents | Agents and Workflows | Lists running sessions with `claude agents --json`. | [src/lib/claude/manage.js:333](../src/lib/claude/manage.js#L333) |
| Multi-step review workflow | Agents and Workflows | Prepares branches, reviews, then offers fix, PR and re-review steps, with a Fix button per finding. | [src/lib/ui/review/reviewController.js](../src/lib/ui/review/reviewController.js) |
| Prompt design | Prompt and Context Engineering | Structured review prompts with a clear scope, numbered steps and a fixed output format. | [src/lib/git.js](../src/lib/git.js) (`reviewPrompt`, `reviewFindings`) |
| Prompt caching | Prompt and Context Engineering | The system prompt and tool list are never changed, so the cache is reused across front ends. For the same reason, review findings are parsed from text instead of `--json-schema`, which would add a tool. | [CLAUDE.md](../CLAUDE.md), [src/lib/ui/review/reviewController.js:376](../src/lib/ui/review/reviewController.js#L376) |
| Context window and compaction | Prompt and Context Engineering | Shows context use, and handles `compact_boundary` and the "compacting" status. | [src/lib/claude/client.js:313](../src/lib/claude/client.js#L313), [src/lib/chat/chat.js](../src/lib/chat/chat.js) |
| Memory (CLAUDE.md) | Prompt and Context Engineering | Lists and opens the CLAUDE.md files Claude Code loads: the user's file, then each folder from the top down. | [src/lib/commands/catalog.js:268](../src/lib/commands/catalog.js#L268) (`memoryPaths`) |
| Model and effort selection | Model Selection and Optimization | Model and effort chosen per chat, with Settings defaults. | [src/lib/choices.js](../src/lib/choices.js), [src/prefs.js](../src/prefs.js) |
| Fallback model (availability) | Model Selection and Optimization | `--fallback-model` answers when the chosen model is overloaded. | [src/lib/claude/client.js:203](../src/lib/claude/client.js#L203), [src/lib/ui/panel/panel.js:262](../src/lib/ui/panel/panel.js#L262) |
| Token usage and cost | Model Selection and Optimization | Per-turn and per-chat input, cached and output tokens, from the `result` message. | [src/lib/claude/client.js](../src/lib/claude/client.js) (`usageFromResult`), [src/lib/ui/views/chatList.js](../src/lib/ui/views/chatList.js) |
| Cost control | Model Selection and Optimization | Quick mode (`--tools "" --strict-mcp-config`) cuts a request from about 64k to about 4k input tokens. Throwaway runs use `--no-session-persistence`. | [src/lib/claude/client.js:224](../src/lib/claude/client.js#L224), [src/lib/claude/client.js:220](../src/lib/claude/client.js#L220) |
| Rate limits | Model Selection and Optimization | Reads `rate_limit_event` and `/usage` for the 5-hour and weekly windows, and notifies at 90%, at the limit and at reset. | [src/lib/claude/planUsage.js](../src/lib/claude/planUsage.js) (`usageAlerts`), [src/lib/ui/indicator.js](../src/lib/ui/indicator.js) |
| Testing against the CLI contract | Eval, Testing, and Debugging | Recorded CLI output in a fixture is replayed through the parser. | [tests/client.test.js](../tests/client.test.js), [tests/fixtures/quick-reply.jsonl](../tests/fixtures/quick-reply.jsonl) |
| Error handling | Eval, Testing, and Debugging | Explains failures in plain language: a summary, what to do and the details. | [src/lib/claude/errors.js:23](../src/lib/claude/errors.js#L23) |
| Version compatibility | Eval, Testing, and Debugging | `/setup` warns about a CLI that is too old or newer than tested. | [src/lib/claude/setup.js](../src/lib/claude/setup.js) (`versionStatus`) |
| Tool use and tool results | Tools and MCP | Shows each tool call with its command or edit, and its output, clipped for the saved history. | [src/lib/claude/tools.js](../src/lib/claude/tools.js), [src/lib/ui/views/chatView.js](../src/lib/ui/views/chatView.js) |
| Model Context Protocol (MCP) | Tools and MCP | Add, remove and sign in to MCP servers through `claude mcp`. | [src/lib/claude/manage.js](../src/lib/claude/manage.js), [src/lib/ui/views/manageView.js](../src/lib/ui/views/manageView.js) |
| Plugins and marketplaces | Claude Code | Search, install, turn on or off and uninstall plugins through `claude plugin`. | [src/lib/claude/manage.js](../src/lib/claude/manage.js) |
| Skills | Claude Code | Lists skills and creates `SKILL.md` files. | [src/lib/claude/manage.js](../src/lib/claude/manage.js) (`createSkill`) |
| Hooks | Claude Code | Read-only list of the hooks in the settings files, with their full commands. | [src/lib/claude/manage.js:292](../src/lib/claude/manage.js#L292) (`parseHooks`) |
| Slash commands | Claude Code | Each command is marked as handled by the popup, by the CLI, or in a terminal. | [src/lib/commands/catalog.js](../src/lib/commands/catalog.js), [src/lib/ui/panel/localCommands.js](../src/lib/ui/panel/localCommands.js) |
| Human in the loop (permissions) | Security and Safety | `--permission-prompt-tool stdio`: Claude asks with a `control_request`, and the popup answers Allow or Deny. The default mode asks first. | [src/lib/claude/client.js:198](../src/lib/claude/client.js#L198), [src/lib/claude/client.js:283](../src/lib/claude/client.js#L283) |
| Permission modes | Security and Safety | Ask first, accept edits, plan and auto, per chat. | [src/lib/choices.js](../src/lib/choices.js), [src/lib/claude/client.js](../src/lib/claude/client.js) (`--permission-mode`) |
| Remembered permission rules | Security and Safety | "Always allow" passes Claude Code's suggested allow-rules back, so the CLI saves them itself. | [src/lib/claude/tools.js:40](../src/lib/claude/tools.js#L40) (`rememberOf`) |
| Trust boundaries | Security and Safety | @mentions stay inside the working folder, a cloned repository's `.claude/` settings are trusted only after the user agrees, and approval cards show the full command. | [src/lib/files.js](../src/lib/files.js), [src/lib/ui/review/reviewController.js:164](../src/lib/ui/review/reviewController.js#L164) |

## Topics not used

- **Calling the Claude API or the Agent SDK directly.** The extension uses the CLI, so it runs on the user's Claude subscription instead of API billing.
- **Custom system prompts.** `--system-prompt` and `--append-system-prompt` would break the shared prompt cache.
- **Structured output with `--json-schema`.** It adds a tool, which breaks the cache for follow-up messages.
- **Per-chat tool allow-lists** (`--allowedTools`). They would also change the tool list and break the cache.
- **Evals of Claude's answers.** There are no test sets that score the quality of replies.
