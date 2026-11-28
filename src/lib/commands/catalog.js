// The "/" commands the popup offers, and helpers for the ones it runs itself.
//
// Claude Code in print mode (`claude -p`, which the popup uses) runs many
// commands itself but refuses some interactive ones (/help, /status, /memory,
// /export, /add-dir, …). Those are done by the popup instead, and the few
// that need Claude Code's full-screen interface open it in a terminal.
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import {findClaude} from '../claude/client.js';
import {fileType} from '../files.js';

/**
 * [name, description, where it runs, takes an argument]. Most-used first.
 *   local:    handled by the popup
 *   cli:      sent to Claude Code, which runs it
 *   terminal: opens Claude Code in a terminal with this command
 */
export const COMMANDS = [
    ['clear', 'Start a new chat', 'local'],
    ['compact', 'Summarise the conversation to free up context', 'cli'],
    ['context', 'Show what is using the context window', 'cli'],
    ['model', 'Choose the model', 'local', true],
    ['effort', 'Choose the effort level', 'local', true],
    ['mode', 'Choose the permission mode', 'local', true],
    ['resume', 'Show your chats', 'local'],
    ['usage', 'Show plan usage and limits', 'cli'],
    ['init', 'Create a CLAUDE.md describing this folder', 'cli'],
    ['code-review', 'Review the current changes for bugs', 'cli'],
    ['security-review', 'Review the pending changes for security issues', 'cli'],
    ['folder', 'Choose the folder Claude works in', 'local', true],
    ['memory', 'Open your CLAUDE.md memory files', 'local'],
    ['add-dir', 'Let Claude use another folder in this chat', 'local', true],
    ['quick', 'Quick mode on/off: no tools, far fewer tokens', 'local'],
    ['copy', 'Copy Claude\'s last reply', 'local'],
    ['export', 'Copy this chat as Markdown', 'local'],
    ['rename', 'Rename this chat', 'local', true],
    ['status', 'Show model, effort, mode, folders and session', 'local'],
    ['help', 'List all commands', 'local'],
    ['new', 'Start a new chat', 'local'],
    ['stop', 'Stop Claude', 'local'],
    ['permissions', 'Choose the permission mode', 'local', true],
    ['skills', 'List the skills Claude can use', 'local'],
    ['terminal', 'Continue this chat in a terminal', 'local'],
    ['recap', 'Summarise the conversation so far', 'cli'],
    ['goal', 'Give Claude a goal to work towards', 'cli', true],
    ['mcp', 'Show MCP server status', 'cli'],
    ['config', 'Show or change Claude Code settings', 'cli'],
    ['output-style', 'Show or choose the output style', 'cli'],
    ['advisor', 'Turn the advisor model on or off', 'cli', true],
    ['fast', 'Turn fast mode on or off', 'cli'],
    ['autocompact', 'Show the auto-compact window', 'cli'],
    ['cost', 'Show plan usage and limits', 'cli'],
    ['insights', 'Show insights about your usage', 'cli'],
    ['list-agents', 'List other running Claude sessions', 'cli'],
    ['settings', 'Open the popup\'s settings', 'local'],
    ['exit', 'Close the popup', 'local'],
    ['login', 'Sign in to Claude (opens a terminal)', 'terminal'],
    ['logout', 'Sign out (opens a terminal)', 'terminal'],
    ['doctor', 'Check the Claude Code installation (opens a terminal)', 'terminal'],
    ['hooks', 'Manage hooks (opens a terminal)', 'terminal'],
    ['plugin', 'Manage plugins (opens a terminal)', 'terminal'],
    ['statusline', 'Set up the status line (opens a terminal)', 'terminal'],
    ['release-notes', 'See what\'s new in Claude Code (opens a terminal)', 'terminal'],
    ['bug', 'Report a problem with Claude Code (opens a terminal)', 'terminal'],
].map(([name, description, runs, takesArgument = false]) => ({name, description, runs, takesArgument}));

export function findCommand(name) {
    return COMMANDS.find(c => c.name === name) ?? null;
}

/**
 * Opens Claude Code in the user's terminal, in `cwd`, with extra arguments
 * (such as a command, or --resume <session>).
 */
export function openInTerminal(cwd, args) {
    // Run through sh so the folder is right whatever the terminal does with its own.
    const inner = ['sh', '-c', 'cd "$1" && shift && exec "$@"', 'sh', cwd, findClaude(), ...args];
    const terminals = [
        ['xdg-terminal-exec'],
        ['ptyxis', '--'],
        ['kgx', '--'],
        ['gnome-terminal', '--'],
        ['x-terminal-emulator', '-e'],
    ];
    const terminal = terminals.find(([program]) => GLib.find_program_in_path(program));
    if (!terminal)
        throw new Error('No terminal app found');
    Gio.Subprocess.new([...terminal, ...inner], Gio.SubprocessFlags.NONE);
}

/** The CLAUDE.md files Claude Code reads for `cwd` that exist, user file first. */
export async function memoryFiles(cwd) {
    const paths = [
        GLib.build_filenamev([GLib.get_home_dir(), '.claude', 'CLAUDE.md']),
        GLib.build_filenamev([cwd, 'CLAUDE.md']),
        GLib.build_filenamev([cwd, '.claude', 'CLAUDE.md']),
        GLib.build_filenamev([cwd, 'CLAUDE.local.md']),
    ];
    const types = await Promise.all(paths.map(fileType));
    return paths.filter((_, i) => types[i] === Gio.FileType.REGULAR);
}

/** A chat as Markdown, for /export. */
export function chatToMarkdown(chat) {
    const parts = [`# ${chat.title || 'Chat'}`];
    for (const item of chat.items) {
        switch (item.kind) {
        case 'user': {
            const files = (item.attachments ?? []).map(a => ` [${a.name}]`).join('');
            parts.push(`**You:**${files}\n\n${item.text}`);
            break;
        }
        case 'text':
            parts.push(item.text.trim());
            break;
        case 'tool':
            parts.push(`> ${item.name}${item.detail ? `: ${item.detail}` : ''}${item.state === 'error' ? ' (failed)' : ''}`);
            break;
        case 'permission':
            parts.push(`> Asked to use ${item.tool}${item.detail ? `: ${item.detail}` : ''} (${item.state})`);
            break;
        case 'notice':
            parts.push(`_${item.text}_`);
            break;
        }
    }
    return `${parts.join('\n\n')}\n`;
}

/** Resolves a folder typed after /add-dir (absolute, ~/…, or relative to `cwd`) to its path, or null. */
export async function resolveFolder(input, cwd) {
    const path = input.startsWith('/') ? input
        : input === '~' || input.startsWith('~/') ? GLib.build_filenamev([GLib.get_home_dir(), input.slice(2)])
            : GLib.build_filenamev([cwd, input]);
    const canonical = GLib.canonicalize_filename(path, null);
    return await fileType(canonical) === Gio.FileType.DIRECTORY ? canonical : null;
}
