// The "/" commands the popup offers, and helpers for the ones it runs itself.
//
// Claude Code in print mode (`claude -p`, which the popup uses) runs many
// commands itself but refuses some interactive ones (/help, /status, /memory,
// /export, /add-dir, …). Those are done by the popup instead, and the few
// that need Claude Code's full-screen interface open it in a terminal.
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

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
    ['reload', 'Reload this extension\'s code after editing it (no logout)', 'local'],
    ['folder', 'Choose the folder Claude works in ("none": chat without a folder)', 'local', true],
    ['vscode', 'Continue this chat in VS Code', 'local'],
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
    ['skills', 'Manage skills', 'local'],
    ['terminal', 'Continue this chat in a terminal', 'local'],
    ['recap', 'Summarise the conversation so far', 'cli'],
    ['goal', 'Give Claude a goal to work towards', 'cli', true],
    ['mcp', 'Manage MCP servers', 'local'],
    ['config', 'Show or change Claude Code settings', 'cli'],
    ['output-style', 'Show or choose the output style', 'cli'],
    ['advisor', 'Turn the advisor model on or off', 'cli', true],
    ['fast', 'Turn fast mode on or off', 'cli'],
    ['autocompact', 'Show the auto-compact window', 'cli'],
    ['cost', 'Show plan usage and limits', 'cli'],
    ['insights', 'Show insights about your usage', 'cli'],
    ['list-agents', 'List other running Claude sessions', 'cli'],
    ['setup', 'Check what the extension needs ("install" installs Claude Code)', 'local', true],
    ['settings', 'Open the popup\'s settings', 'local'],
    ['exit', 'Close the popup', 'local'],
    ['login', 'Sign in to Claude (opens a terminal)', 'terminal'],
    ['logout', 'Sign out (opens a terminal)', 'terminal'],
    ['doctor', 'Check the Claude Code installation (opens a terminal)', 'terminal'],
    ['hooks', 'Manage hooks (opens a terminal)', 'terminal'],
    ['plugin', 'Manage plugins', 'local'],
    ['plugins', 'Manage plugins', 'local'],
    ['statusline', 'Set up the status line (opens a terminal)', 'terminal'],
    ['release-notes', 'See what\'s new in Claude Code (opens a terminal)', 'terminal'],
    ['bug', 'Report a problem with Claude Code (opens a terminal)', 'terminal'],
].map(([name, description, runs, takesArgument = false]) => ({name, description, runs, takesArgument}));

export function findCommand(name) {
    return COMMANDS.find(c => c.name === name) ?? null;
}

const TERMINALS = [
    ['xdg-terminal-exec'],
    ['ptyxis', '--'],
    ['kgx', '--'],
    ['gnome-terminal', '--'],
    ['x-terminal-emulator', '-e'],
];

/** The first terminal app found (the program and the flag before its command), or null. */
export function findTerminal() {
    return TERMINALS.find(([program]) => GLib.find_program_in_path(program)) ?? null;
}

/** Runs `argv` (Claude Code with its arguments, or an installer) in the user's terminal, in `cwd`. */
export function openInTerminal(cwd, argv) {
    // Run through sh so the folder is right whatever the terminal does with its own.
    const inner = ['sh', '-c', 'cd "$1" && shift && exec "$@"', 'sh', cwd, ...argv];
    const terminal = findTerminal();
    if (!terminal)
        throw new Error('No terminal app found');
    Gio.Subprocess.new([...terminal, ...inner], Gio.SubprocessFlags.NONE);
}

// VS Code builds, with the URL scheme each one registers.
const VSCODE_BUILDS = [
    {name: 'VS Code', scheme: 'vscode', programs: ['code', '/snap/bin/code', '/usr/bin/code']},
    {name: 'VS Code Insiders', scheme: 'vscode-insiders',
        programs: ['code-insiders', '/snap/bin/code-insiders', '/usr/bin/code-insiders']},
];
// The Claude Code extension's id, which is the host part of its links.
const CLAUDE_EXTENSION_ID = 'anthropic.claude-code';
// How long to look for the window that VS Code opened for the folder, and how often.
const VSCODE_WINDOW_WAIT_MS = 15000;
const VSCODE_WINDOW_POLL_MS = 1000;
// After the window shows up, time for its extensions to start before the link is sent.
const VSCODE_WINDOW_SETTLE_MS = 1500;
// The CLI that starts VS Code normally exits at once; don't wait for it longer than this.
const VSCODE_CLI_TIMEOUT_MS = 10000;

/** The first VS Code build found: {name, scheme, program}, or null. */
export function findVSCode() {
    for (const build of VSCODE_BUILDS) {
        for (const candidate of build.programs) {
            const program = candidate.startsWith('/')
                ? (GLib.file_test(candidate, GLib.FileTest.IS_EXECUTABLE) ? candidate : null)
                : GLib.find_program_in_path(candidate);
            if (program)
                return {name: build.name, scheme: build.scheme, program};
        }
    }
    return null;
}

/**
 * The link that makes the Claude Code extension open a session (and, if
 * given, put `prompt` in its message box; it is not sent until you press Enter).
 */
export function vscodeUrl(scheme, {sessionId = null, prompt = '', windowId = null} = {}) {
    const query = [];
    if (sessionId)
        query.push(`session=${encodeURIComponent(sessionId)}`);
    if (prompt)
        query.push(`prompt=${encodeURIComponent(prompt)}`);
    // VS Code sends a link to the window that was last active unless told which one
    // (its router reads windowId); the extension ignores the parameter.
    if (windowId !== null)
        query.push(`windowId=${windowId}`);
    return `${scheme}://${CLAUDE_EXTENSION_ID}/open${query.length > 0 ? `?${query.join('&')}` : ''}`;
}

/**
 * The open VS Code window for `folder`, among `windows` ({id, title}, as listed by
 * `code --status`), or null if it can't be told. The title ends with the folder's
 * name; failing that, a window that was not there before (`knownIds`) is the one.
 */
export function pickVSCodeWindow(windows, folder, knownIds = []) {
    const titled = titledVSCodeWindows(windows, folder);
    const fresh = windows.filter(w => !knownIds.includes(w.id));
    if (titled.length === 1)
        return titled[0].id;
    const freshTitled = titled.filter(w => fresh.includes(w));
    if (freshTitled.length === 1)
        return freshTitled[0].id;
    return titled.length === 0 && fresh.length === 1 ? fresh[0].id : null;
}

/** The windows whose title says they have `folder` open (more than one if folders share a name). */
export function titledVSCodeWindows(windows, folder) {
    const name = GLib.path_get_basename(folder);
    const apps = ['Visual Studio Code', 'Visual Studio Code - Insiders'];
    return windows.filter(w => apps.some(app => w.title === `${name} - ${app}` || w.title.endsWith(` - ${name} - ${app}`)));
}

/** The open windows as `code --status` lists them: [{id, title}] (empty if VS Code isn't running). */
export function parseVSCodeWindows(status) {
    return [...status.matchAll(/window \[(\d+)\] \((.*)\)\s*$/gm)].map(m => ({id: Number(m[1]), title: m[2]}));
}

/**
 * Opens a chat in VS Code: its folder (and the extra folders added to the
 * chat) as a window, then its Claude Code session in the extension's panel.
 * The session is found through the folder, so the folder has to be the chat's.
 * Nothing may be writing to the session meanwhile (stop the chat first).
 */
export async function openInVSCode({cwd, extraDirs = [], sessionId = null, prompt = ''}) {
    const code = findVSCode();
    if (!code)
        throw new Error('VS Code was not found. Install it, or add its `code` command to your PATH.');
    // The windows there are now, to tell a new one from the rest (listed before the
    // folder opens, or the new window could be counted as an old one).
    const known = (await listWindows(code.program)).map(w => w.id);
    await runAndWait([code.program, cwd, ...extraDirs]); // opens the window, or focuses the one that has it

    // The link goes to the window for this folder, not to whichever was active last.
    let windowId = null;
    let windows = [];
    for (let waited = 0; windowId === null && waited <= VSCODE_WINDOW_WAIT_MS; waited += VSCODE_WINDOW_POLL_MS) {
        if (waited > 0)
            await sleep(VSCODE_WINDOW_POLL_MS);
        windows = await listWindows(code.program);
        windowId = pickVSCodeWindow(windows, cwd, known);
        // Two windows with this folder's name and neither new: it can't be told which is the
        // chat's. A link sent anyway could open an empty conversation in another project.
        if (windowId === null && titledVSCodeWindows(windows, cwd).length > 1 &&
            titledVSCodeWindows(windows, cwd).every(w => known.includes(w.id)))
            throw new Error(`Several VS Code windows are named "${GLib.path_get_basename(cwd)}", so I can't tell ` +
                'which one is this chat\'s. Its window is open: pick the session in the Claude panel\'s history.');
    }
    if (windowId === null)
        console.warn('Claude Quick Ask: could not tell which VS Code window is the chat\'s; using the active one');
    await sleep(VSCODE_WINDOW_SETTLE_MS);
    await runAndWait([code.program, '--open-url', vscodeUrl(code.scheme, {sessionId, prompt, windowId})]);
}

async function listWindows(program) {
    try {
        return parseVSCodeWindows(await runForOutput([program, '--status']));
    } catch {
        return [];
    }
}

function runForOutput(argv) {
    return new Promise((resolve, reject) => {
        const proc = Gio.Subprocess.new(argv, Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        const timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, VSCODE_CLI_TIMEOUT_MS, () => {
            proc.force_exit();
            return GLib.SOURCE_REMOVE;
        });
        proc.communicate_utf8_async(null, null, (p, res) => {
            GLib.source_remove(timeoutId);
            try {
                resolve(p.communicate_utf8_finish(res)[1] ?? '');
            } catch (e) {
                reject(e);
            }
        });
    });
}

function sleep(ms) {
    return new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    }));
}

// Starts a program and resolves when it has exited, or after a timeout (never rejects on that).
function runAndWait(argv) {
    return new Promise((resolve, reject) => {
        let proc;
        try {
            proc = Gio.Subprocess.new(argv, Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE);
        } catch (e) {
            reject(e);
            return;
        }
        const timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, VSCODE_CLI_TIMEOUT_MS, () => {
            resolve();
            return GLib.SOURCE_REMOVE;
        });
        proc.wait_async(null, () => {
            GLib.source_remove(timeoutId);
            resolve();
        });
    });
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
