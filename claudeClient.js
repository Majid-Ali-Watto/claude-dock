// Runs a request through the Claude Code CLI in headless mode (`claude -p`).
// The CLI signs in with the same login as Claude Code in the terminal and in
// VS Code (~/.claude/.credentials.json), refreshes that token itself, and
// loads the same user settings, so the default model and effort match too.
// It runs as a full Claude Code agent: it can use tools (git, gh, docker, …)
// within the permission mode it is given.
//
// With --output-format stream-json the CLI prints one JSON object per line;
// --include-partial-messages adds the raw API stream events, which carry the
// reply text as it arrives.
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

export class ClaudeClient {
    /**
     * Runs one request. `resume` is the session ID of an earlier request to
     * continue that conversation, or null for a new one.
     * Callbacks:
     *   onInit({sessionId, model}) once the CLI has started the session,
     *   onText(chunk) for each piece of reply text,
     *   onToolUse({id, name, detail}) when Claude starts using a tool,
     *   onToolResult(id, isError) when that tool finishes.
     * Empty `model` or `effort` leaves the choice to Claude Code's settings.
     * Resolves to {stopReason, denied}, where `denied` lists the tools the
     * permission mode blocked. Rejects on launch, CLI or API errors.
     * Cancelling `cancellable` stops the CLI and rejects with
     * Gio.IOErrorEnum.CANCELLED.
     */
    async ask({model, effort, permissionMode, workingDirectory, appendSystemPrompt, resume,
        prompt, onInit, onText, onToolUse, onToolResult, cancellable = null}) {
        const argv = [
            findClaude(), '-p', prompt,
            '--output-format', 'stream-json',
            '--verbose', // required by stream-json in print mode
            '--include-partial-messages',
            '--permission-mode', permissionMode,
            // Nobody can answer a prompt from the popup: deny instead of hanging.
            '--permission-prompts', 'none',
            '--append-system-prompt', appendSystemPrompt,
        ];
        if (model)
            argv.push('--model', model);
        if (effort)
            argv.push('--effort', effort);
        if (resume)
            argv.push('--resume', resume);

        const launcher = new Gio.SubprocessLauncher({
            flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
        });
        launcher.set_cwd(workingDirectory || GLib.get_home_dir());
        const proc = launcher.spawnv(argv);
        const cancelId = cancellable?.connect(() => proc.force_exit()) ?? 0;

        const lines = new Gio.DataInputStream({
            base_stream: proc.get_stdout_pipe(),
            close_base_stream: true,
        });

        try {
            let stopReason = null;
            let result = null;
            let wroteText = false;
            for (;;) {
                const line = await readLine(lines, cancellable);
                if (line === null)
                    break; // CLI exited
                if (!line.startsWith('{'))
                    continue;

                const msg = JSON.parse(line);
                if (msg.type === 'system' && msg.subtype === 'init') {
                    onInit({sessionId: msg.session_id, model: msg.model ?? ''});
                } else if (msg.type === 'stream_event' && msg.parent_tool_use_id === null) {
                    const event = msg.event;
                    if (event.type === 'content_block_start' && event.content_block.type === 'text' && wroteText) {
                        onText('\n\n'); // separate text from earlier turns
                    } else if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
                        // Thinking deltas are skipped; only reply text is shown.
                        onText(event.delta.text);
                        wroteText = true;
                    } else if (event.type === 'message_delta') {
                        stopReason = event.delta.stop_reason ?? stopReason;
                    }
                } else if (msg.type === 'assistant' && msg.parent_tool_use_id === null) {
                    for (const block of msg.message.content) {
                        if (block.type === 'tool_use')
                            onToolUse({id: block.id, name: block.name, detail: describeTool(block)});
                    }
                } else if (msg.type === 'user' && msg.parent_tool_use_id === null &&
                           Array.isArray(msg.message?.content)) {
                    for (const block of msg.message.content) {
                        if (block.type === 'tool_result')
                            onToolResult(block.tool_use_id, block.is_error === true);
                    }
                } else if (msg.type === 'result') {
                    result = msg;
                }
            }

            if (result?.is_error)
                throw new Error(result.result || result.errors?.join('; ') || 'Claude Code reported an error');
            if (!result) {
                const stderr = await readAll(
                    new Gio.DataInputStream({base_stream: proc.get_stderr_pipe()}), cancellable);
                throw new Error(stderr.trim().split('\n').pop() || 'Claude Code exited without a reply');
            }
            const denied = [...new Set((result.permission_denials ?? []).map(d => d.tool_name))];
            return {stopReason, denied};
        } finally {
            if (cancelId)
                cancellable.disconnect(cancelId);
            lines.close(null);
            proc.force_exit(); // no-op if it already exited
        }
    }
}

function describeTool({input}) {
    const detail = input?.description ?? input?.command ?? input?.file_path ??
        input?.pattern ?? input?.url ?? '';
    return String(detail).split('\n')[0].slice(0, 200);
}

// GNOME Shell's PATH often lacks ~/.local/bin, where the native installer
// puts the CLI.
function findClaude() {
    const path = GLib.find_program_in_path('claude') ??
        GLib.build_filenamev([GLib.get_home_dir(), '.local', 'bin', 'claude']);
    if (!GLib.file_test(path, GLib.FileTest.IS_EXECUTABLE))
        throw new Error('Claude Code CLI not found. Install it and run `claude` once to sign in.');
    return path;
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

async function readAll(stream, cancellable) {
    const out = [];
    let line;
    while ((line = await readLine(stream, cancellable)) !== null)
        out.push(line);
    return out.join('\n');
}
