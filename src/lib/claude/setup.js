// What the extension needs on this computer, checked and explained for /setup
// and for the first time the popup opens. Claude Code is required (and can be
// installed from a terminal); the rest only switches features off when missing.
import GLib from 'gi://GLib';

import {runCommand} from '../git.js';

// Anthropic's installer, then a choice of how to sign in. It runs in a terminal the user can see,
// and only when they ask (/setup install or the button). PATH is extended because a new install
// is in ~/.local/bin, which this terminal may not have yet.
export const INSTALL_ARGV = ['sh', '-c', [
    'curl -fsSL https://claude.ai/install.sh | bash; status=$?; echo',
    'if [ $status -eq 0 ]; then',
    '  export PATH="$HOME/.local/bin:$PATH"',
    '  echo "Sign in to Claude Code:"',
    '  echo "  1) Claude account (opens your browser)"',
    '  echo "  2) Anthropic Console (API billing)"',
    '  echo "  3) SSO"',
    '  echo "  4) Later (API key or cloud provider: see /setup in the popup)"',
    '  printf "Choose [1]: "; read -r choice',
    '  case "${choice:-1}" in',
    '    2) claude auth login --console ;;',
    '    3) claude auth login --sso ;;',
    '    4) ;;',
    '    *) claude auth login --claudeai ;;',
    '  esac',
    'else echo "Install failed."; fi',
    'echo; printf "Press Enter to close. "; read -r _; exit $status',
].join('\n')];

/** The ways to sign in: `claude auth login` with these arguments, in a terminal. */
export const AUTH_METHODS = [
    {id: 'claudeai', label: 'Sign in with your Claude account', args: ['auth', 'login', '--claudeai'],
        tooltip: 'Opens your browser: Claude Pro, Max, Team or Enterprise.'},
    {id: 'console', label: 'Sign in with the Anthropic Console', args: ['auth', 'login', '--console'],
        tooltip: 'Opens your browser: pay per use through an Anthropic Console account.'},
    {id: 'sso', label: 'Sign in with your company login (SSO)', args: ['auth', 'login', '--sso'],
        tooltip: 'Opens your browser: your organisation\'s single sign-on.'},
];

/** What to do instead of signing in with a browser: an API key or a cloud provider. */
export const API_KEY_HELP = 'To use an API key or a cloud provider, put it in the "env" section of ' +
    '~/.claude/settings.json (Claude Code reads it for every request, this popup included):\n' +
    '  API key: {"env": {"ANTHROPIC_API_KEY": "sk-ant-…"}}\n' +
    '  Amazon Bedrock: {"env": {"CLAUDE_CODE_USE_BEDROCK": "1", "AWS_REGION": "us-east-1"}} with your AWS credentials\n' +
    '  Google Vertex AI: {"env": {"CLAUDE_CODE_USE_VERTEX": "1", "CLOUD_ML_REGION": "us-east5", "ANTHROPIC_VERTEX_PROJECT_ID": "…"}}\n' +
    'Then choose Check again.';

/** Programs besides Claude Code, and what stops working without each. */
const OPTIONAL = [
    ['git', 'the review bar and branch list'],
    ['gh', 'PR reviews (comments, approval, copying a pasted link\'s repository)'],
];

/**
 * Runs the checks. `argv` is the Claude command (see locate.js), or null if
 * it was not found. Resolves to {argv, version, signedIn, missing}, where
 * `signedIn` is true, false, or null when Claude Code can't say, and
 * `missing` lists the optional programs that are not installed.
 */
export async function checkSetup(argv, {hasVSCode, hasTerminal}) {
    const missing = OPTIONAL.filter(([program]) => !GLib.find_program_in_path(program))
        .map(([program, needed]) => ({program, needed}));
    if (!hasVSCode)
        missing.push({program: 'VS Code', needed: 'continuing a chat in VS Code'});
    if (!hasTerminal)
        missing.push({program: 'a terminal app', needed: '/login, /doctor and installing Claude Code from here'});
    if (!argv)
        return {argv, version: null, signedIn: null, missing};
    const [version, auth] = await Promise.all([
        runCommand([...argv, '--version']),
        runCommand([...argv, 'auth', 'status']),
    ]);
    return {
        argv,
        version: version.ok ? version.stdout.trim() : null,
        signedIn: signedIn(auth),
        missing,
    };
}

/** True or false from `claude auth status`'s JSON, or null if it is not understood (an older CLI). */
export function signedIn({stdout}) {
    try {
        const {loggedIn} = JSON.parse(stdout);
        return typeof loggedIn === 'boolean' ? loggedIn : null;
    } catch {
        return null;
    }
}

/** The text of the /setup report: one line per thing, then what to do next. `problem` explains a command that was set but not found. */
export function describeSetup({argv, version, signedIn: isSignedIn, missing}, problem = null) {
    const lines = [];
    if (!argv) {
        lines.push(problem ?? 'Claude Code isn\'t installed yet. It\'s the program this popup talks to.');
        lines.push('The button below installs it for you in a terminal (Anthropic\'s installer) and then helps you ' +
            'sign in. Installed it some other way? Set its command in Settings (Claude command).');
    } else if (!version) {
        lines.push(`Claude Code is at ${argv.join(' ')}, but it didn't start. Check the Claude command in Settings.`);
    } else {
        lines.push(`Claude Code ${version.replace(/\s*\(Claude Code\)/, '')} is installed.`);
        if (isSignedIn === false)
            lines.push('You\'re not signed in yet. Choose how you\'d like to sign in; it only takes a minute.');
        else if (isSignedIn)
            lines.push('You\'re signed in.');
    }
    for (const {program, needed} of missing)
        lines.push(`Optional: ${program} isn't installed, so ${needed} won't work.`);
    if (argv && version && isSignedIn !== false && missing.length === 0)
        lines.push('Everything is set up.');
    return lines.join('\n');
}

/** True if the report found something the user has to fix before chatting. */
export function needsAttention({argv, version, signedIn: isSignedIn}) {
    return !argv || !version || isSignedIn === false;
}
