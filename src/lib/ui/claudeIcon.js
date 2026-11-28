// The Claude logo for the panel button, taken from the user's own Claude Code
// installation (the VS Code extension ships it). It is Anthropic's artwork,
// so this project doesn't include a copy; without Claude Code for an editor,
// the extension's own sparkle icon is used instead.
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import {fileType} from '../files.js';

// Where VS Code and its forks install extensions, relative to home.
const EDITOR_EXTENSION_DIRS = [
    '.vscode/extensions',
    '.vscode-insiders/extensions',
    '.vscode-oss/extensions',
    '.cursor/extensions',
    '.windsurf/extensions',
];

// The logo files and the state each one shows.
const LOGOS = {
    idle: 'claude-logo.svg',
    pending: 'claude-logo-pending.svg', // with a blue dot: Claude is working
    done: 'claude-logo-done.svg', // with an orange dot: a reply you haven't seen
};

/**
 * Resolves to {idle, pending, done} Gio.Icons from the newest Claude Code
 * editor extension found, or null. `pending` and `done` fall back to `idle`.
 */
export async function findClaudeLogos() {
    const candidates = [];
    for (const dir of EDITOR_EXTENSION_DIRS) {
        const path = GLib.build_filenamev([GLib.get_home_dir(), dir]);
        for (const name of await listDir(path)) {
            const version = name.match(/^anthropic\.claude-code-(\d+(?:\.\d+)*)/)?.[1];
            if (version)
                candidates.push({resources: GLib.build_filenamev([path, name, 'resources']), version});
        }
    }
    candidates.sort((a, b) => compareVersions(b.version, a.version));

    for (const {resources} of candidates) {
        const icons = {};
        for (const [state, file] of Object.entries(LOGOS)) {
            const path = GLib.build_filenamev([resources, file]);
            if (await fileType(path) !== null)
                icons[state] = Gio.FileIcon.new(Gio.File.new_for_path(path));
        }
        if (icons.idle)
            return {idle: icons.idle, pending: icons.pending ?? icons.idle, done: icons.done ?? icons.idle};
    }
    return null;
}

function compareVersions(a, b) {
    const x = a.split('.').map(Number);
    const y = b.split('.').map(Number);
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
        if ((x[i] ?? 0) !== (y[i] ?? 0))
            return (x[i] ?? 0) - (y[i] ?? 0);
    }
    return 0;
}

function listDir(path) {
    return new Promise(resolve => {
        Gio.File.new_for_path(path).enumerate_children_async('standard::name', Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT, null, (dir, res) => {
                let enumerator;
                try {
                    enumerator = dir.enumerate_children_finish(res);
                } catch {
                    resolve([]); // no such folder
                    return;
                }
                const names = [];
                const next = () => enumerator.next_files_async(100, GLib.PRIORITY_DEFAULT, null, (e, r) => {
                    let infos = [];
                    try {
                        infos = e.next_files_finish(r);
                    } catch {}
                    if (infos.length === 0) {
                        enumerator.close_async(GLib.PRIORITY_DEFAULT, null, null);
                        resolve(names);
                        return;
                    }
                    names.push(...infos.map(info => info.get_name()));
                    next();
                });
                next();
            });
    });
}
