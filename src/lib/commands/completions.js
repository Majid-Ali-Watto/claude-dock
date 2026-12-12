// What to suggest for "/" commands and "@" files in the message box (the
// list itself is ../ui/suggestionList.js), and @mention resolution.
//
// A suggestion is {label, detail, start, text, submit}: accepting it replaces
// the input from `start` up to the cursor with `text`, and sends the message
// when `submit` is set and it was accepted with Enter.
import GLib from 'gi://GLib';

import {EFFORTS, MODELS, PERMISSION_MODES} from '../choices.js';
import {COMMANDS} from './catalog.js';
import {realPath} from '../files.js';
import {runCommand} from '../git.js';

const MAX_SHOWN = 8;
const FILE_INDEX_TTL_MS = 60 * 1000;
const FILE_INDEX_TIMEOUT_MS = 10 * 1000;
const MAX_INDEXED_FILES = 20000;

// Values for the commands that take one. 'default' stands for the empty value.
export const COMMAND_VALUES = {
    model: MODELS,
    effort: EFFORTS,
    mode: PERMISSION_MODES,
    permissions: PERMISSION_MODES,
    advisor: [
        ['fable', 'Fable advises'],
        ['opus', 'Opus advises'],
        ['sonnet', 'Sonnet advises'],
        ['off', 'No advisor'],
    ],
};

/**
 * Suggestions for the text before the cursor. `cliCommands` is
 * {slashCommands, skills} as last reported by Claude Code.
 */
export async function suggest(before, {cwd, cliCommands, files}) {
    const command = before.match(/^\/(\S*)$/);
    if (command)
        return commandSuggestions(command[1].toLowerCase(), cliCommands);

    const arg = before.match(/^\/(\S+)\s+(\S*)$/);
    if (arg && arg[1] in COMMAND_VALUES) {
        const query = arg[2].toLowerCase();
        return COMMAND_VALUES[arg[1]]
            .map(([value, label]) => ({value: value || 'default', label}))
            .filter(v => v.value.toLowerCase().includes(query) || v.label.toLowerCase().includes(query))
            .slice(0, MAX_SHOWN * 3)
            .map(v => ({
                label: v.value, detail: v.label, start: before.length - arg[2].length, text: v.value, submit: true,
            }));
    }

    const mention = before.match(/(?:^|\s)@(\S*)$/);
    if (mention) {
        const query = mention[1];
        const start = before.length - query.length - 1;
        const paths = rankPaths(await files.list(cwd), query.toLowerCase());
        return paths.map(path => ({
            label: path,
            detail: path.endsWith('/') ? 'folder' : '',
            start,
            text: `@${path}${path.endsWith('/') ? '' : ' '}`,
            submit: false,
            path,
        }));
    }
    return [];
}

// The popup's catalog (most-used first), then any other commands and skills
// Claude Code reported. Commands only its terminal interface has are left out
// unless the catalog opens them in a terminal.
function commandSuggestions(query, {slashCommands = [], skills = [], terminalCommands = []}) {
    const known = new Set(COMMANDS.map(c => c.name));
    const terminalOnly = new Set(terminalCommands);
    const skillSet = new Set(skills);
    const all = [
        ...COMMANDS,
        ...slashCommands
            .filter(name => !known.has(name) && !terminalOnly.has(name) && !name.startsWith('_'))
            .map(name => ({name, description: skillSet.has(name) ? 'Skill' : 'Claude Code command'})),
    ];
    const matches = all.filter(c => c.name.toLowerCase().includes(query));
    // Stable sort: names starting with the query first, catalog order otherwise.
    matches.sort((a, b) => Number(!a.name.startsWith(query)) - Number(!b.name.startsWith(query)));
    return matches.map(c => ({
        label: `/${c.name}`,
        detail: c.description,
        start: 0,
        text: `/${c.name} `,
        // Commands that need an argument wait for it instead of sending.
        submit: !c.takesArgument,
    }));
}

// Files whose name starts with the query first, then names containing it,
// then paths containing it; shorter paths first within each group.
function rankPaths(paths, query) {
    const scored = [];
    for (const path of paths) {
        const lower = path.toLowerCase();
        if (query && !lower.includes(query))
            continue;
        const name = lower.replace(/\/$/, '').split('/').pop();
        const score = !query ? 0 : name.startsWith(query) ? 0 : name.includes(query) ? 1 : 2;
        scored.push([score, path]);
    }
    scored.sort((a, b) => a[0] - b[0] || a[1].length - b[1].length || a[1].localeCompare(b[1]));
    return scored.slice(0, MAX_SHOWN * 3).map(([, path]) => path);
}

/** Lists files and folders under a folder (relative paths, folders end in "/"), cached for a minute. */
export class FileIndex {
    constructor() {
        this._cache = new Map();
    }

    // Each keystroke after "@" asks again: while a listing runs, they all wait for that one.
    list(cwd) {
        const cached = this._cache.get(cwd);
        if (cached && Date.now() - cached.time < FILE_INDEX_TTL_MS)
            return cached.paths;
        const paths = (async () => await gitFiles(cwd) ?? await findFiles(cwd))();
        this._cache.set(cwd, {time: Date.now(), paths});
        // A listing that started long ago (a slow disk) is not kept for a minute after it ends.
        paths.then(() => this._cache.set(cwd, {time: Date.now(), paths}));
        return paths;
    }
}

// In a git repository: tracked and untracked-but-not-ignored files, plus their folders.
async function gitFiles(cwd) {
    // A repository's config can name an fsmonitor command that git would run.
    const out = await run(['git', '-C', cwd, '-c', 'core.fsmonitor=false',
        'ls-files', '--cached', '--others', '--exclude-standard']);
    if (out === null)
        return null;
    const files = out.split('\n').filter(Boolean).slice(0, MAX_INDEXED_FILES);
    const folders = new Set();
    for (const file of files) {
        const parts = file.split('/');
        for (let i = 1; i < parts.length; i++)
            folders.add(`${parts.slice(0, i).join('/')}/`);
    }
    return [...folders, ...files];
}

// Elsewhere (such as the home folder): a shallow search that skips hidden
// folders and node_modules.
async function findFiles(cwd) {
    const out = await run(['find', cwd, '-mindepth', '1', '-maxdepth', '3',
        '(', '-name', '.*', '-o', '-name', 'node_modules', ')', '-prune', '-o', '-printf', '%y %P\\n']);
    if (out === null)
        return [];
    return out.split('\n').filter(Boolean).slice(0, MAX_INDEXED_FILES)
        .map(line => line[0] === 'd' ? `${line.slice(2)}/` : line.slice(2));
}

// Resolves to stdout, or null if the command failed or took too long (a stalled mount).
async function run(argv) {
    const {ok, stdout} = await runCommand(argv, {timeoutMs: FILE_INDEX_TIMEOUT_MS});
    return ok ? stdout : null;
}

/**
 * Resolves to the @mentions in a message that name existing files or folders
 * inside `cwd`; trailing punctuation is ignored. Mentions only reach into the
 * working folder, because a mention grants Claude access to its folder and
 * pasted text can contain stray @paths. Other files are attached explicitly.
 */
export async function mentionedPaths(text, cwd) {
    const root = GLib.canonicalize_filename(cwd, null).replace(/\/+$/, '');
    const isIn = (path, folder) => path === folder || path.startsWith(`${folder}/`);
    // A link inside the folder can point out of it (to ~/.ssh, say), so the target must be inside too.
    let realRoot;
    const inside = async path => {
        if (!isIn(path, root))
            return false;
        realRoot ??= await realPath(root);
        const target = await realPath(path);
        return realRoot !== null && target !== null && isIn(target, realRoot);
    };
    const paths = new Set();
    for (const [, token] of text.matchAll(/(?:^|\s)@(\S+)/g)) {
        for (const candidate of new Set([token, token.replace(/[.,;:!?)\]]+$/, '')])) {
            const expanded = candidate.startsWith('~/')
                ? GLib.build_filenamev([GLib.get_home_dir(), candidate.slice(2)]) : candidate;
            const path = GLib.canonicalize_filename(expanded, root);
            // eslint-disable-next-line no-await-in-loop
            if (await inside(path)) {
                paths.add(path);
                break;
            }
        }
    }
    return [...paths];
}
