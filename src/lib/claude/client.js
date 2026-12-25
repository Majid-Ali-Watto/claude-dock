// Runs a request through the Claude Code CLI in headless mode (`claude -p`).
// The CLI signs in with the same login as Claude Code in the terminal and in
// VS Code (~/.claude/.credentials.json), refreshes that token itself, and
// loads the same user settings, so the default model and effort match too.
// It runs as a full Claude Code agent: it can use tools (git, gh, docker, …)
// within the permission mode it is given.
//
// The message goes in on stdin (--input-format stream-json) so it can carry
// images as content blocks. With --output-format stream-json the CLI prints
// one JSON object per line;
// --include-partial-messages adds the raw API stream events, which carry the
// reply text as it arrives.
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import {runCommand} from '../git.js';
import {findClaude} from './locate.js';
import {commandOf, describePermission, describeTool, outputOf, rememberOf, resultBody, todosOf, toolBody} from './tools.js';

const noop = () => {};

const SIGINT = 2;
// Headless runs keep no file checkpoints unless asked (the terminal and VS Code do). They are what lets
// rewindFiles put files back; an environment variable, so the request itself, and its prompt cache, are unchanged.
const CHECKPOINTS = {CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING: '1'};
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
// After Ctrl+C, how long Claude Code gets to save its session and exit before it is killed.
const STOP_GRACE_SECONDS = 4;

export class ClaudeClient {
    /** `settings` supplies the "claude-command" key (see locate.js). */
    constructor(settings = null) {
        this._settings = settings;
        this._command = null; // {setting, argv} once found
    }

    /**
     * The command that starts Claude Code, as an argv array. Remembered until the
     * setting changes; a failed search is not, so installing it needs no restart.
     * Pass `fresh` to look again.
     */
    async command({fresh = false} = {}) {
        // A key added by a newer version isn't in the schema a running Shell loaded: treat it as unset.
        const setting = this._settings?.settings_schema.has_key('claude-command')
            ? this._settings.get_string('claude-command') : '';
        if (fresh || this._command?.setting !== setting)
            this._command = null;
        if (!this._command)
            this._command = {setting, argv: await findClaude(setting)};
        return this._command.argv;
    }

    /**
     * Puts the files Claude Code changed in `workingDirectory` back to how they were when user message `messageId`
     * of session `sessionId` was sent (its checkpoints, which exist for sessions run with checkpointing on: ours
     * since `ask` switches it on, and the terminal's and VS Code's; a file Claude created since then is removed,
     * one it changed with a command instead of its edit tools is not restored). Rejects with the CLI's explanation.
     */
    async rewindFiles({workingDirectory, sessionId, messageId}) {
        for (const id of [sessionId, messageId]) {
            if (!UUID.test(id))
                throw new Error('Not an id from Claude Code');
        }
        const {ok, stdout, stderr} = await runCommand(
            [...await this.command(), '--resume', sessionId, '--rewind-files', messageId], {cwd: workingDirectory, env: CHECKPOINTS});
        if (!ok)
            throw new Error((stderr || stdout).trim().split('\n').pop() || 'Claude Code could not restore the files');
    }

    /**
     * Runs one request. `content` is the user message as API content blocks
     * (text and images); `addDirs` are extra folders Claude may read. `resume` is the session ID of an earlier request to
     * continue that conversation, or null for a new one; with `fork` the conversation continues in a new session
     * and `resume` stays as it was, and with `resumeAt` (an entry id from sessions.js `turnPoints`) the new session
     * starts from that point of it, not its end.
     * Callbacks:
     *   onInit({sessionId, model, slashCommands, skills, terminalCommands}) once the CLI has started the session,
     *   onText(chunk) for each piece of reply text,
     *   onToolUse({id, name, detail, body, todos}) when Claude starts using a tool (see tools.js),
     *   onToolResult(id, isError, output, text) when that tool finishes; `output` is the lines worth showing and
     *     `text` the same output whole (up to a limit),
     *   onStatus(text|null) while Claude Code compacts the conversation,
     *   onCompact({trigger, preTokens, postTokens}) after it has,
     *   onRateLimit(info) with the plan's usage windows (rate_limit_event),
     *   onPermission({tool, detail, body, always}) → Promise<{allow, always}> when Claude asks to use a tool the
     *     permission mode doesn't allow by itself. Without it, such requests are denied. `always` in the
     *     request ({label, where}) is set when Claude Code can remember an allow-rule for it; answering
     *     `always: true` with `allow` makes Claude Code save that rule (and not ask again).
     * Callbacks are optional. `persist: false` doesn't save the session.
     * `quick` runs without tools, MCP servers or skills (much smaller
     * requests); `allowCommands` keeps slash commands working in that mode.
     * Empty `model` or `effort` leaves the choice to Claude Code's settings; `fallbackModel` answers when `model` is overloaded.
     * Resolves to {stopReason, denied, usage}, where `denied` lists the tools
     * the permission mode blocked and `usage` is described at usageFromResult. Rejects on launch, CLI or API errors.
     * Cancelling `cancellable` interrupts the CLI (Ctrl+C, so it saves the session and
     * the conversation can be resumed), waits until it has exited, and rejects with
     * Gio.IOErrorEnum.CANCELLED.
     */
    async ask({model, fallbackModel = '', effort, permissionMode, workingDirectory, resume, fork = false, resumeAt = null,
        content, addDirs = [], quick = false, allowCommands = true, persist = true,
        onInit = noop, onText = noop, onToolUse = noop, onToolResult = noop, onStatus = noop,
        onCompact = noop, onRateLimit = noop, onPermission = null, cancellable = null}) {
        // Without tools (quick mode) there is nothing to approve.
        const askUser = onPermission !== null && !quick;
        const argv = [...await this.command(), ...requestArguments({model, fallbackModel, effort, permissionMode, resume, fork,
            resumeAt, addDirs, quick, allowCommands, persist, askUser})];

        const launcher = new Gio.SubprocessLauncher({
            flags: Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE |
                Gio.SubprocessFlags.STDERR_PIPE,
        });
        launcher.set_cwd(workingDirectory || GLib.get_home_dir());
        if (!quick) {
            for (const [name, value] of Object.entries(CHECKPOINTS)) // no tools in quick mode: nothing to checkpoint
                launcher.setenv(name, value, true);
        }
        const proc = launcher.spawnv(argv);
        let killTimerId = 0;
        const cancelId = cancellable?.connect(() => {
            proc.send_signal(SIGINT);
            killTimerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, STOP_GRACE_SECONDS, () => {
                killTimerId = 0;
                proc.force_exit();
                return GLib.SOURCE_REMOVE;
            });
        }) ?? 0;

        // Closing stdin tells the CLI there is no more, so it stays open while it may still need answers.
        const stdin = jsonWriter(proc.get_stdin_pipe(), cancellable);
        stdin.send({type: 'user', message: {role: 'user', content}});
        if (!askUser)
            stdin.close();

        const lines = new Gio.DataInputStream({
            base_stream: proc.get_stdout_pipe(),
            close_base_stream: true,
        });
        // Drained alongside stdout: a full stderr pipe would block the CLI.
        const stderrCancellable = new Gio.Cancellable();
        const stderr = readTail(new Gio.DataInputStream({
            base_stream: proc.get_stderr_pipe(),
            close_base_stream: true,
        }), stderrCancellable);

        const parser = new ReplyParser({onInit, onText, onToolUse, onToolResult, onStatus, onCompact, onRateLimit,
            onPermission}, response => stdin.send(response));
        try {
            let line;
            while ((line = await readLine(lines, cancellable)) !== null) { // null: the CLI exited
                const msg = parseMessage(line);
                if (!msg)
                    continue;
                parser.handle(msg);
                if (msg.type === 'result')
                    stdin.close(); // nothing more to answer
            }
            if (!parser.result)
                throw new Error((await stderr).trim().split('\n').pop() || 'Claude Code exited without a reply');
            return parser.outcome();
        } finally {
            const interrupted = cancellable?.is_cancelled() ?? false;
            if (cancelId)
                cancellable.disconnect(cancelId);
            if (interrupted) {
                // Keep reading (and dropping) its output until it exits: it still writes its last message, and
                // a full stdout pipe would block it until the kill timer. While it lives the session must not be resumed.
                // Not until its output ends: a process Claude started may still hold that open.
                const exited = new Gio.Cancellable();
                const dropped = drain(lines, exited);
                await waitForExit(proc);
                exited.cancel();
                await dropped;
            } else {
                proc.force_exit(); // no-op if it already exited
            }
            if (killTimerId)
                GLib.source_remove(killTimerId);
            lines.close(null);
            if (askUser)
                stdin.close();
            // A process Claude started may still hold stderr open.
            stderrCancellable.cancel();
        }
    }
}

/**
 * The CLI's arguments for one request, after the command that starts it (options as in ClaudeClient.ask;
 * `askUser`: approvals are answered on stdin). Throws on a `resumeAt` that is not an id from Claude Code.
 */
export function requestArguments({model = '', fallbackModel = '', effort = '', permissionMode, resume = null, fork = false, resumeAt = null,
    addDirs = [], quick = false, allowCommands = true, persist = true, askUser = false}) {
    const args = [
        '-p',
        '--input-format', 'stream-json',
        '--output-format', 'stream-json',
        '--verbose', // required by stream-json in print mode
        '--include-partial-messages',
        '--permission-mode', permissionMode,
    ];
    // "stdio" makes the CLI send a can_use_tool request on stdout and wait
    // for our answer on stdin. Without a handler, deny instead of hanging.
    args.push(...askUser ? ['--permission-prompt-tool', 'stdio'] : ['--permission-prompts', 'none']);
    if (model)
        args.push('--model', model);
    // Only retry behaviour: the prompt and tools stay the same, so the cache does too.
    if (fallbackModel && fallbackModel !== model)
        args.push('--fallback-model', fallbackModel);
    if (effort)
        args.push('--effort', effort);
    if (resume)
        args.push('--resume', resume);
    if (resume && fork)
        args.push('--fork-session'); // a new session that starts as a copy of `resume`
    if (resume && fork && resumeAt) {
        // A hidden flag of the CLI (the SDK's resumeSessionAt): the copy keeps only what comes up to and
        // including that entry. Forking keeps the original's file as it is; resuming in place would add a branch to it.
        if (!UUID.test(resumeAt))
            throw new Error('Not a message id from Claude Code');
        args.push('--resume-session-at', resumeAt);
    }
    for (const dir of addDirs)
        args.push('--add-dir', dir);
    if (!persist)
        args.push('--no-session-persistence');
    if (quick) {
        // Keeps Claude Code's own prompt and context handling (auto-compact),
        // but drops the ~50k tokens of tool, MCP and skill definitions.
        args.push('--tools', '', '--strict-mcp-config');
        if (!allowCommands)
            args.push('--disable-slash-commands');
    }
    return args;
}

// One line of the CLI's output as a message, or null for anything else it prints.
function parseMessage(line) {
    if (!line.startsWith('{'))
        return null;
    try {
        return JSON.parse(line);
    } catch {
        return null;
    }
}

/**
 * Turns the CLI's stream-json messages into ClaudeClient.ask's callbacks (all of them required here) and
 * keeps what its answer needs. `respond(object)` writes a message back to the CLI (an approval's answer).
 */
export class ReplyParser {
    constructor(callbacks, respond) {
        this._on = callbacks;
        this._respond = respond;
        this.result = null; // the final `result` message
        this.stopReason = null;
        this.model = '';
        this._wroteText = false;
        this._retrying = false;
        // Replies are streamed, except slash-command output, which only arrives as a whole assistant message.
        this._streamed = new Set();
        this._toolNames = new Map(); // tool_use id → tool name, to know what its result is worth
    }

    /** Handles one message from the CLI. */
    handle(msg) {
        // What subagents say carries the id of the tool call that started them: only the main thread is shown.
        const shown = !msg.parent_tool_use_id;
        switch (msg.type) {
        case 'rate_limit_event':
            this._on.onRateLimit(msg.rate_limit_info ?? {});
            break;
        case 'system':
            this._system(msg);
            break;
        case 'stream_event':
            if (shown)
                this._streamEvent(msg.event);
            break;
        case 'assistant':
            if (shown)
                this._assistant(msg.message);
            break;
        case 'user':
            if (shown && Array.isArray(msg.message?.content))
                this._toolResults(msg.message.content);
            break;
        case 'control_request':
            if (msg.request?.subtype === 'can_use_tool')
                this._permission(msg);
            break;
        case 'result':
            this.result = msg;
            break;
        }
    }

    /** What ClaudeClient.ask resolves to, once the result has come: {stopReason, denied, usage}. Throws on an error result. */
    outcome() {
        const result = this.result;
        if (result.is_error)
            throw new Error(result.result || result.errors?.join('; ') || 'Claude Code reported an error');
        const denied = [...new Set((result.permission_denials ?? []).map(d => d.tool_name))];
        return {stopReason: this.stopReason, denied, usage: usageFromResult(result, this.model)};
    }

    _system(msg) {
        switch (msg.subtype) {
        case 'status':
            this._on.onStatus(msg.status === 'compacting' ? 'Compacting the conversation' : null);
            break;
        case 'api_retry':
            // The CLI retries failed API calls silently for a long while; without this the
            // popup says "Working" until it gives up.
            this._retrying = true;
            this._on.onStatus(`Can't reach Claude, retrying (${msg.attempt}/${msg.max_retries})`);
            break;
        case 'compact_boundary': {
            const meta = msg.compact_metadata ?? {};
            this._on.onCompact({trigger: meta.trigger ?? 'auto', preTokens: meta.pre_tokens, postTokens: meta.post_tokens});
            break;
        }
        case 'init':
            this.model = msg.model ?? '';
            this._on.onInit({
                sessionId: msg.session_id,
                model: this.model,
                slashCommands: msg.slash_commands ?? [],
                skills: msg.skills ?? [],
                terminalCommands: msg.terminal_slash_commands ?? [],
            });
            break;
        }
    }

    _streamEvent(event) {
        if (event.type === 'message_start') {
            this._streamed.add(event.message?.id);
            if (this._retrying)
                this._on.onStatus(null);
            this._retrying = false;
        } else if (event.type === 'content_block_start' && event.content_block.type === 'text' && this._wroteText) {
            this._on.onText('\n\n'); // separate text from earlier turns
        } else if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
            // Thinking deltas are skipped; only reply text is shown.
            this._on.onText(event.delta.text);
            this._wroteText = true;
        } else if (event.type === 'message_delta') {
            this.stopReason = event.delta.stop_reason ?? this.stopReason;
        }
    }

    _assistant(message) {
        const unstreamed = !this._streamed.has(message.id);
        for (const block of message.content) {
            if (block.type === 'text' && unstreamed && block.text) {
                this._on.onText(this._wroteText ? `\n\n${block.text}` : block.text);
                this._wroteText = true;
            } else if (block.type === 'tool_use') {
                this._toolNames.set(block.id, block.name);
                this._on.onToolUse({id: block.id, name: block.name, detail: describeTool(block),
                    body: toolBody(block.name, block.input), command: commandOf(block.name, block.input),
                    todos: todosOf(block.name, block.input)});
            }
        }
    }

    _toolResults(content) {
        for (const block of content) {
            if (block.type !== 'tool_result')
                continue;
            const name = this._toolNames.get(block.tool_use_id) ?? '';
            const isError = block.is_error === true;
            this._on.onToolResult(block.tool_use_id, isError, resultBody(name, isError, block.content),
                outputOf(name, isError, block.content));
        }
    }

    // Claude asks to use a tool: the answer goes back as a control_response (denied without a handler).
    _permission({request, request_id: requestId}) {
        const {tool_name: tool, input = {}} = request;
        const remember = rememberOf(request.permission_suggestions);
        const ask = this._on.onPermission ?? (() => ({allow: false}));
        Promise.resolve(ask({tool, detail: describePermission(tool, input), body: toolBody(tool, input),
            always: remember && {label: remember.label, where: remember.where}}))
            .catch(() => ({allow: false}))
            .then(({allow, always}) => this._respond({
                type: 'control_response',
                response: {
                    subtype: 'success',
                    request_id: requestId,
                    response: allow
                        ? {behavior: 'allow', updatedInput: input,
                            ...always && remember ? {updatedPermissions: remember.rules} : {}}
                        : {behavior: 'deny', message: 'The user declined this action in the popup.'},
                },
            }));
    }
}

/**
 * Token usage from the CLI's final `result` message:
 *   contextTokens   size of the conversation after this request (the last
 *                   API call's input + output), or null if there was no call
 *   contextWindow   the model's context window, or null if unknown
 *   inputTokens     input sent by this request, all API calls together,
 *   cachedTokens      of which read from the prompt cache
 *   outputTokens    output generated by this request
 *   costUSD         what this would cost at API list prices
 */
export function usageFromResult(result, model = '') {
    const u = result.usage ?? {};
    const last = u.iterations?.at(-1);
    const total = x => (x?.input_tokens ?? 0) + (x?.cache_read_input_tokens ?? 0) + (x?.cache_creation_input_tokens ?? 0);
    const models = Object.entries(result.modelUsage ?? {});
    const main = models.find(([name]) => name === model) ??
        models.sort((a, b) => (b[1].outputTokens ?? 0) - (a[1].outputTokens ?? 0))[0];
    return {
        contextTokens: last ? total(last) + (last.output_tokens ?? 0) : null,
        contextWindow: main?.[1].contextWindow ?? null,
        inputTokens: total(u),
        cachedTokens: u.cache_read_input_tokens ?? 0,
        outputTokens: u.output_tokens ?? 0,
        costUSD: result.total_cost_usd ?? 0,
    };
}

function waitForExit(proc) {
    return new Promise(resolve => {
        proc.wait_async(null, (p, res) => {
            try {
                p.wait_finish(res);
            } catch {} // already reaped
            resolve();
        });
    });
}

// Writes JSON messages to `stream` one line at a time, in order. Writes run alongside the reading of the
// CLI's output; if one fails the CLI exits and the error surfaces there.
function jsonWriter(stream, cancellable) {
    let writes = Promise.resolve();
    return {
        send(object) {
            writes = writes.then(() => writeLine(stream, JSON.stringify(object), cancellable)).catch(e => {
                if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    console.warn(`Claude Dock: could not write to Claude Code: ${e.message}`);
            });
        },
        close() {
            writes = writes.then(() => closeStream(stream));
        },
    };
}

function writeLine(stream, text, cancellable) {
    return new Promise((resolve, reject) => {
        stream.write_all_async(new TextEncoder().encode(`${text}\n`), GLib.PRIORITY_DEFAULT, cancellable,
            (src, res) => {
                try {
                    src.write_all_finish(res);
                    resolve();
                } catch (e) {
                    reject(e);
                }
            });
    });
}

function closeStream(stream) {
    return new Promise(resolve => {
        stream.close_async(GLib.PRIORITY_DEFAULT, null, (src, res) => {
            try {
                src.close_finish(res);
            } catch {} // the CLI already exited
            resolve();
        });
    });
}

// Reads and drops lines until the stream ends, fails or is cancelled.
async function drain(stream, cancellable) {
    try {
        while (await readLine(stream, cancellable) !== null) {
            // dropped
        }
    } catch {} // cancelled or broken: nothing more to read
}

function readLine(stream, cancellable) {
    return new Promise((resolve, reject) => {
        stream.read_line_async(GLib.PRIORITY_DEFAULT, cancellable, (src, res) => {
            try {
                const [line] = src.read_line_finish_utf8(res);
                resolve(line);
            } catch (e) {
                reject(e);
            }
        });
    });
}

// Reads a stream to the end (or until cancelled), closes it, and resolves to
// its last few lines. Never rejects.
async function readTail(stream, cancellable, maxLines = 20) {
    const out = [];
    try {
        let line;
        while ((line = await readLine(stream, cancellable)) !== null) {
            out.push(line);
            if (out.length > maxLines)
                out.shift();
        }
    } catch {
    } finally {
        stream.close(null);
    }
    return out.join('\n');
}
