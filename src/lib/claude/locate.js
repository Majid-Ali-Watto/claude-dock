// Finding the Claude Code CLI. GNOME Shell starts with the session's PATH,
// not the one a terminal gets from ~/.bashrc, so a CLI installed with npm,
// nvm, Homebrew, Volta, … is often invisible to it. Looked up in this order:
//   1. the "Claude command" in Settings (a program, or a wrapper such as
//      `distrobox enter dev -- claude`), used as given;
//   2. the Shell's PATH;
//   3. the places installers put it;
//   4. the user's own shell (`$SHELL -ilc 'command -v claude'`), which knows
//      the PATH a terminal has.
// All of it resolves to an argv array, so a wrapper command works everywhere
// the CLI is started.
import GLib from 'gi://GLib';

import {runCommand} from '../git.js';

const PROBE_TIMEOUT_MS = 8000;

/** Where installers put `claude` (folders under `home`, and `env`'s npm, pnpm, Volta and Bun folders). */
export function knownLocations(home, env = {}) {
    const dirs = [
        `${home}/.local/bin`, // the native installer
        `${home}/.claude/local`, // the older local installer
        `${home}/.npm-global/bin`,
        `${home}/.local/share/pnpm`,
        `${home}/.bun/bin`,
        `${home}/.volta/bin`,
        `${home}/.yarn/bin`,
        `${home}/.local/share/mise/shims`,
        `${home}/.asdf/shims`,
        `${home}/.nix-profile/bin`,
        `${home}/.linuxbrew/bin`,
    ];
    if (env.NPM_CONFIG_PREFIX)
        dirs.push(`${env.NPM_CONFIG_PREFIX}/bin`);
    if (env.PNPM_HOME)
        dirs.push(env.PNPM_HOME);
    if (env.VOLTA_HOME)
        dirs.push(`${env.VOLTA_HOME}/bin`);
    if (env.BUN_INSTALL)
        dirs.push(`${env.BUN_INSTALL}/bin`);
    dirs.push('/usr/local/bin', '/usr/bin', '/home/linuxbrew/.linuxbrew/bin', '/snap/bin');
    return dirs.map(dir => `${dir}/claude`);
}

/** The words of a command line ("distrobox enter dev -- claude"), or throws if it can't be split. */
export function parseCommand(text) {
    const [ok, argv] = GLib.shell_parse_argv(text);
    if (!ok || argv.length === 0)
        throw new Error(`Cannot read the Claude command "${text}"`);
    return argv;
}

/** The path `command -v claude` printed in a shell's output, which may carry greetings and warnings. */
export function pathFromProbe(output) {
    const lines = output.split('\n').map(line => line.trim()).filter(line => line.startsWith('/'));
    return lines.at(-1) ?? null;
}

const isExecutable = path => GLib.file_test(path, GLib.FileTest.IS_EXECUTABLE) &&
    !GLib.file_test(path, GLib.FileTest.IS_DIR);

// Resolves a program name or path to an executable path, or null.
function resolveProgram(program) {
    if (program.includes('/'))
        return isExecutable(program) ? program : null;
    return GLib.find_program_in_path(program);
}

async function askLoginShell() {
    const shell = GLib.getenv('SHELL');
    if (!shell || !isExecutable(shell))
        return null;
    // Interactive too: nvm and similar tools are set up in files that only an interactive shell reads.
    const {stdout} = await runCommand([shell, '-i', '-l', '-c', 'command -v claude'], {timeoutMs: PROBE_TIMEOUT_MS});
    const path = pathFromProbe(stdout);
    return path && isExecutable(path) ? path : null;
}

/**
 * The command that starts Claude Code, as an argv array. `setting` is the
 * user's "Claude command" (empty = look for it). Rejects with a message that
 * says what to do when there is none.
 */
export async function findClaude(setting = '') {
    if (setting.trim()) {
        const argv = parseCommand(setting.trim());
        const program = resolveProgram(argv[0]);
        if (!program)
            throw new Error(`The Claude command in Settings ("${setting.trim()}") was not found. ` +
                'Fix it there, or clear it to look for Claude Code automatically.');
        return [program, ...argv.slice(1)];
    }
    const found = GLib.find_program_in_path('claude') ??
        knownLocations(GLib.get_home_dir(), Object.fromEntries(
            ['NPM_CONFIG_PREFIX', 'PNPM_HOME', 'VOLTA_HOME', 'BUN_INSTALL'].map(name => [name, GLib.getenv(name)])))
            .find(isExecutable) ??
        await askLoginShell();
    if (!found) {
        const error = new Error('Claude Code CLI not found. Type /setup to install it, or set where it is in Settings.');
        error.notFound = true;
        throw error;
    }
    return [found];
}
