// MCP servers, plugins and skills: what the Claude Code extension for VS Code
// lets you manage, done here through the CLI's own commands (`claude mcp …`,
// `claude plugin …`) and its skill folders, so changes apply to Claude Code
// everywhere, not only to this popup. Everything is an async subprocess.
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import {runCommand} from '../git.js';
import {parseCommand} from './locate.js';

const LIST_TIMEOUT_MS = 90 * 1000; // `mcp list` and `plugin list --available` do network work
const CHANGE_TIMEOUT_MS = 5 * 60 * 1000; // installing a plugin downloads it
const SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const FRONTMATTER_BYTES = 4096;

/** Runs `claude <args>` and resolves to {ok, stdout, stderr}; never rejects. */
export function runClaude(argv, args, {cwd = null, timeoutMs = CHANGE_TIMEOUT_MS} = {}) {
    return runCommand([...argv, ...args], {cwd, timeoutMs});
}

/** One line of the outcome to show the user: the command's last line of output. */
export function outcome({ok, stdout, stderr}, fallback) {
    const text = (ok ? stdout : stderr || stdout).trim().split('\n').filter(Boolean).at(-1);
    return text ?? fallback;
}

// MCP servers

const MCP_STATUS = [
    [/connected/i, 'connected'],
    [/needs auth/i, 'needs-auth'],
    [/pending/i, 'pending'],
    [/fail|error|unreachable/i, 'failed'],
];

/**
 * Parses `claude mcp list`: "name: target - ✔ Connected" per line. Resolves to
 * [{name, target, status, detail}], where `status` is connected, needs-auth, pending, failed
 * or unknown and `detail` is the text the CLI gave.
 */
export function parseMcpList(text) {
    const servers = [];
    for (const line of text.split('\n')) {
        const match = /^(.+?): (.+) - (\S+ .+|\S+)$/.exec(line.trim());
        if (!match)
            continue;
        const [, name, target, detail] = match;
        servers.push({name, target, detail, status: MCP_STATUS.find(([re]) => re.test(detail))?.[1] ?? 'unknown'});
    }
    return servers;
}

export async function listMcp(argv, cwd) {
    const result = await runClaude(argv, ['mcp', 'list'], {cwd, timeoutMs: LIST_TIMEOUT_MS});
    if (!result.ok)
        throw new Error(outcome(result, 'Could not list the MCP servers'));
    return parseMcpList(result.stdout);
}

/**
 * The arguments for `claude mcp add`: a link adds a remote server (HTTP, or SSE for a /sse link);
 * anything else is a command that starts a local one ("npx -y some-server /path").
 */
export function mcpAddArgs({name, target, scope}) {
    // Not starting with "-": the CLI would read it as an option.
    if (!/^\w[\w.-]*$/.test(name))
        throw new Error('The name starts with a letter or digit and has letters, digits, dots, dashes and underscores.');
    const base = ['mcp', 'add', '--scope', scope];
    if (/^https?:\/\//.test(target))
        return [...base, '--transport', /\/sse\/?$/.test(target) ? 'sse' : 'http', name, target];
    return [...base, name, '--', ...parseCommand(target)];
}

// Plugins

/** Installed plugins: [{id, version, scope, enabled}]. */
export async function listPlugins(argv) {
    const result = await runClaude(argv, ['plugin', 'list', '--json'], {timeoutMs: LIST_TIMEOUT_MS});
    if (!result.ok)
        throw new Error(outcome(result, 'Could not list the plugins'));
    return JSON.parse(result.stdout);
}

/** Plugins the added marketplaces offer: [{pluginId, name, description}] (thousands: search them). */
export async function listAvailablePlugins(argv) {
    const result = await runClaude(argv, ['plugin', 'list', '--available', '--json'], {timeoutMs: LIST_TIMEOUT_MS});
    if (!result.ok)
        throw new Error(outcome(result, 'Could not list the available plugins'));
    return JSON.parse(result.stdout).available ?? [];
}

/** The plugins whose name or description contain every word of `query`, best name matches first. */
export function searchPlugins(plugins, query, limit = 20) {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length === 0)
        return [];
    const score = p => {
        const name = p.name.toLowerCase();
        const text = `${name} ${(p.description ?? '').toLowerCase()}`;
        return words.every(w => text.includes(w)) ? words.filter(w => name.includes(w)).length : -1;
    };
    return plugins.map(p => [p, score(p)]).filter(([, s]) => s >= 0)
        .sort((a, b) => b[1] - a[1]).slice(0, limit).map(([p]) => p);
}

// Skills

/**
 * A skill's name and description from the "---" block at the top of its SKILL.md.
 * Both are optional there (the folder name is the name).
 */
export function parseFrontmatter(text) {
    const block = (/^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? '').split('\n');
    const field = key => {
        const at = block.findIndex(line => line.startsWith(`${key}:`));
        if (at < 0)
            return '';
        const first = block[at].slice(key.length + 1).trim();
        // "description: >" (or "|") continues on the indented lines below it.
        if (/^[>|][+-]?$/.test(first)) {
            const rest = [];
            for (const line of block.slice(at + 1)) {
                if (!/^\s/.test(line) && line !== '')
                    break;
                rest.push(line.trim());
            }
            return rest.filter(Boolean).join(' ');
        }
        return first.replace(/^["']|["']$/g, '');
    };
    return {name: field('name'), description: field('description')};
}

/** The text of a new skill's SKILL.md. */
export function skillTemplate(name, description) {
    // A folded block needs no escaping, so ": ", "#" or quotes in the description stay valid YAML.
    return `---\nname: ${name}\ndescription: >-\n  ${description.replace(/\s*\n\s*/g, ' ').trim()}\n---\n\n` +
        'Describe here what Claude should do when this skill applies.\n';
}

export function skillsDir(scope, cwd) {
    return scope === 'user'
        ? GLib.build_filenamev([GLib.get_home_dir(), '.claude', 'skills'])
        : GLib.build_filenamev([cwd, '.claude', 'skills']);
}

function readStart(path) {
    return new Promise(resolve => {
        Gio.File.new_for_path(path).read_async(GLib.PRIORITY_DEFAULT, null, (file, res) => {
            let stream;
            try {
                stream = file.read_finish(res);
            } catch {
                resolve(null);
                return;
            }
            stream.read_bytes_async(FRONTMATTER_BYTES, GLib.PRIORITY_DEFAULT, null, (source, result) => {
                try {
                    resolve(new TextDecoder().decode(source.read_bytes_finish(result).toArray()));
                } catch {
                    resolve(null);
                }
                source.close_async(GLib.PRIORITY_DEFAULT, null, () => {});
            });
        });
    });
}

function folderNames(dir) {
    return new Promise(resolve => {
        Gio.File.new_for_path(dir).enumerate_children_async('standard::name,standard::type', Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT, null, (folder, res) => {
                try {
                    folder.enumerate_children_finish(res).next_files_async(1000, GLib.PRIORITY_DEFAULT, null, (e, r) => {
                        try {
                            resolve(e.next_files_finish(r).map(i => i.get_name()));
                        } catch {
                            resolve([]);
                        }
                    });
                } catch {
                    resolve([]); // no skills folder
                }
            });
    });
}

/** The skills in `dir` (one folder each, with a SKILL.md): [{name, description, path}]. */
export async function listSkillsIn(dir) {
    const names = await folderNames(dir);
    const skills = await Promise.all(names.map(async folder => {
        const path = GLib.build_filenamev([dir, folder, 'SKILL.md']);
        const text = await readStart(path);
        if (text === null)
            return null;
        const {name, description} = parseFrontmatter(text);
        return {name: name || folder, description, path};
    }));
    return skills.filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));
}

/** Creates `<scope's skills folder>/<name>/SKILL.md` and resolves to its path. Never overwrites a skill. */
export async function createSkill({name, description, scope, cwd}) {
    if (!SKILL_NAME.test(name))
        throw new Error('A skill name has lowercase letters, digits and dashes.');
    const dir = GLib.build_filenamev([skillsDir(scope, cwd), name]);
    const path = GLib.build_filenamev([dir, 'SKILL.md']);
    const made = await runCommand(['mkdir', '-p', dir]);
    if (!made.ok)
        throw new Error(made.stderr || 'Could not create the skill folder');
    await new Promise((resolve, reject) => {
        // make_backup false and no REPLACE_DESTINATION: `create_async` fails if the file exists.
        Gio.File.new_for_path(path).create_async(Gio.FileCreateFlags.NONE, GLib.PRIORITY_DEFAULT, null, (file, res) => {
            let stream;
            try {
                stream = file.create_finish(res);
            } catch (e) {
                reject(e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS) ? new Error(`The skill ${name} already exists.`) : e);
                return;
            }
            stream.write_bytes_async(new GLib.Bytes(new TextEncoder().encode(skillTemplate(name, description))),
                GLib.PRIORITY_DEFAULT, null, (s, r) => {
                    try {
                        s.write_bytes_finish(r);
                        s.close_async(GLib.PRIORITY_DEFAULT, null, (c, cr) => {
                            try {
                                c.close_finish(cr);
                                resolve();
                            } catch (e) {
                                reject(e);
                            }
                        });
                    } catch (e) {
                        reject(e);
                    }
                });
        });
    });
    return path;
}
