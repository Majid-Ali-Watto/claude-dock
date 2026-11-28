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

const noop = () => {};

export class ClaudeClient {
    /**
     * Runs one request. `content` is the user message as API content blocks
     * (text and images); `addDirs` are extra folders Claude may read. `resume` is the session ID of an earlier request to
     * continue that conversation, or null for a new one.
     * Callbacks:
     *   onInit({sessionId, model, slashCommands, skills, terminalCommands}) once the CLI has started the session,
     *   onText(chunk) for each piece of reply text,
     *   onToolUse({id, name, detail}) when Claude starts using a tool,
     *   onToolResult(id, isError) when that tool finishes,
     *   onStatus(text|null) while Claude Code compacts the conversation,
     *   onCompact({trigger, preTokens, postTokens}) after it has,
     *   onRateLimit(info) with the plan's usage windows (rate_limit_event),
     *   onPermission({tool, detail}) → Promise<{allow}> when Claude asks to use a tool the
     *     permission mode doesn't allow by itself. Without it, such requests are denied.
     * Callbacks are optional. `persist: false` doesn't save the session.
     * `quick` runs without tools, MCP servers or skills (much smaller
     * requests); `allowCommands` keeps slash commands working in that mode.
     * Empty `model` or `effort` leaves the choice to Claude Code's settings.
     * Resolves to {stopReason, denied, usage}, where `denied` lists the tools
     * the permission mode blocked and `usage` is described at usageFromResult. Rejects on launch, CLI or API errors.
     * Cancelling `cancellable` stops the CLI and rejects with
     * Gio.IOErrorEnum.CANCELLED.
     */
    async ask({model, effort, permissionMode, workingDirectory, appendSystemPrompt, resume,
        content, addDirs = [], quick = false, allowCommands = true, persist = true,
        onInit = noop, onText = noop, onToolUse = noop, onToolResult = noop, onStatus = noop,
        onCompact = noop, onRateLimit = noop, onPermission = null, cancellable = null}) {
        // Without tools (quick mode) there is nothing to approve.
        const askUser = onPermission !== null && !quick;
        const argv = [
            findClaude(), '-p',
            '--input-format', 'stream-json',
            '--output-format', 'stream-json',
            '--verbose', // required by stream-json in print mode
            '--include-partial-messages',
            '--permission-mode', permissionMode,
        ];
        // "stdio" makes the CLI send a can_use_tool request on stdout and wait
        // for our answer on stdin. Without a handler, deny instead of hanging.
        argv.push(...askUser ? ['--permission-prompt-tool', 'stdio'] : ['--permission-prompts', 'none']);
        if (appendSystemPrompt)
            argv.push('--append-system-prompt', appendSystemPrompt);
        if (model)
            argv.push('--model', model);
        if (effort)
            argv.push('--effort', effort);
        if (resume)
            argv.push('--resume', resume);
        for (const dir of addDirs)
            argv.push('--add-dir', dir);
        if (!persist)
            argv.push('--no-session-persistence');
        if (quick) {
            // Keeps Claude Code's own prompt and context handling (auto-compact),
            // but drops the ~50k tokens of tool, MCP and skill definitions.
            argv.push('--tools', '', '--strict-mcp-config');
            if (!allowCommands)
                argv.push('--disable-slash-commands');
        }

        const launcher = new Gio.SubprocessLauncher({
            flags: Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE |
                Gio.SubprocessFlags.STDERR_PIPE,
        });
        launcher.set_cwd(workingDirectory || GLib.get_home_dir());
        const proc = launcher.spawnv(argv);
        const cancelId = cancellable?.connect(() => proc.force_exit()) ?? 0;

        // Write the message, one write at a time. Closing stdin tells the CLI
        // there is no more, so it stays open while it may still need answers.
        // Writes run alongside the reading below; if one fails the CLI exits
        // and the error surfaces there.
        const stdin = proc.get_stdin_pipe();
        let writes = Promise.resolve();
        const send = object => {
            writes = writes.then(() => writeLine(stdin, JSON.stringify(object), cancellable)).catch(e => {
                if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    console.warn(`Claude Quick Ask: could not write to Claude Code: ${e.message}`);
            });
        };
        const closeStdin = () => {
            writes = writes.then(() => closeStream(stdin));
        };
        send({type: 'user', message: {role: 'user', content}});
        if (!askUser)
            closeStdin();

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

        try {
            let stopReason = null;
            let result = null;
            let wroteText = false;
            let model = '';
            // Replies are streamed, except slash-command output, which only
            // arrives as a whole assistant message.
            const streamed = new Set();
            for (;;) {
                const line = await readLine(lines, cancellable);
                if (line === null)
                    break; // CLI exited
                if (!line.startsWith('{'))
                    continue;

                let msg;
                try {
                    msg = JSON.parse(line);
                } catch {
                    continue; // not one of the CLI's messages
                }
                if (msg.type === 'rate_limit_event') {
                    onRateLimit(msg.rate_limit_info ?? {});
                } else if (msg.type === 'system' && msg.subtype === 'status') {
                    onStatus(msg.status === 'compacting' ? 'Compacting the conversation' : null);
                } else if (msg.type === 'system' && msg.subtype === 'compact_boundary') {
                    const meta = msg.compact_metadata ?? {};
                    onCompact({trigger: meta.trigger ?? 'auto', preTokens: meta.pre_tokens, postTokens: meta.post_tokens});
                } else if (msg.type === 'system' && msg.subtype === 'init') {
                    model = msg.model ?? '';
                    onInit({
                        sessionId: msg.session_id,
                        model: msg.model ?? '',
                        slashCommands: msg.slash_commands ?? [],
                        skills: msg.skills ?? [],
                        terminalCommands: msg.terminal_slash_commands ?? [],
                    });
                } else if (msg.type === 'stream_event' && !msg.parent_tool_use_id) {
                    const event = msg.event;
                    if (event.type === 'message_start') {
                        streamed.add(event.message?.id);
                    } else if (event.type === 'content_block_start' && event.content_block.type === 'text' && wroteText) {
                        onText('\n\n'); // separate text from earlier turns
                    } else if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
                        // Thinking deltas are skipped; only reply text is shown.
                        onText(event.delta.text);
                        wroteText = true;
                    } else if (event.type === 'message_delta') {
                        stopReason = event.delta.stop_reason ?? stopReason;
                    }
                } else if (msg.type === 'assistant' && !msg.parent_tool_use_id) {
                    const unstreamed = !streamed.has(msg.message.id);
                    for (const block of msg.message.content) {
                        if (block.type === 'text' && unstreamed && block.text) {
                            onText(wroteText ? `\n\n${block.text}` : block.text);
                            wroteText = true;
                        } else if (block.type === 'tool_use')
                            onToolUse({id: block.id, name: block.name, detail: describeTool(block)});
                    }
                } else if (msg.type === 'user' && !msg.parent_tool_use_id &&
                           Array.isArray(msg.message?.content)) {
                    for (const block of msg.message.content) {
                        if (block.type === 'tool_result')
                            onToolResult(block.tool_use_id, block.is_error === true);
                    }
                } else if (msg.type === 'control_request' && msg.request?.subtype === 'can_use_tool') {
                    const {tool_name: tool, input = {}} = msg.request;
                    Promise.resolve(onPermission({tool, detail: describePermission(tool, input)}))
                        .catch(() => ({allow: false}))
                        .then(({allow}) => send({
                            type: 'control_response',
                            response: {
                                subtype: 'success',
                                request_id: msg.request_id,
                                response: allow
                                    ? {behavior: 'allow', updatedInput: input}
                                    : {behavior: 'deny', message: 'The user declined this action in the popup.'},
                            },
                        }));
                } else if (msg.type === 'result') {
                    result = msg;
                    closeStdin(); // nothing more to answer
                }
            }

            if (result?.is_error)
                throw new Error(result.result || result.errors?.join('; ') || 'Claude Code reported an error');
            if (!result)
                throw new Error((await stderr).trim().split('\n').pop() || 'Claude Code exited without a reply');
            const denied = [...new Set((result.permission_denials ?? []).map(d => d.tool_name))];
            return {stopReason, denied, usage: usageFromResult(result, model)};
        } finally {
            if (cancelId)
                cancellable.disconnect(cancelId);
            lines.close(null);
            proc.force_exit(); // no-op if it already exited
            if (askUser)
                closeStdin();
            // A process Claude started may still hold stderr open.
            stderrCancellable.cancel();
        }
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

// What the user is asked to approve. Shown in full (up to a limit) because
// the user is deciding on exactly this: a command, a path, or the raw input.
function describePermission(tool, input) {
    const detail = input.command ?? input.file_path ?? input.url ?? input.path ??
        (Object.keys(input).length > 0 ? JSON.stringify(input) : '');
    const text = String(detail);
    return text.length > 800 ? `${text.slice(0, 800)}…` : text;
}

function describeTool({input}) {
    const detail = input?.description ?? input?.command ?? input?.file_path ??
        input?.pattern ?? input?.url ?? '';
    return String(detail).split('\n')[0].slice(0, 200);
}

// GNOME Shell's PATH often lacks ~/.local/bin, where the native installer
// puts the CLI.
export function findClaude() {
    const path = GLib.find_program_in_path('claude') ??
        GLib.build_filenamev([GLib.get_home_dir(), '.local', 'bin', 'claude']);
    if (!GLib.file_test(path, GLib.FileTest.IS_EXECUTABLE))
        throw new Error('Claude Code CLI not found. Install it and run `claude` once to sign in.');
    return path;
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
