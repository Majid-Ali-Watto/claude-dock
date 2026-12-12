import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import {mentionedPaths, suggest} from '../src/lib/commands/completions.js';
import {equal, ok} from './assert.js';

const files = {list: async () => ['src/', 'src/chat.js', 'src/chatList.js', 'README.md', 'my notes.txt']};
const cliCommands = {slashCommands: ['compact', 'color', 'caveman'], skills: ['caveman'], terminalCommands: ['color']};
const labels = items => items.map(i => i.label);

export async function slashListsCatalogFirst() {
    const items = await suggest('/', {cwd: '/', cliCommands, files});
    equal(labels(items).slice(0, 3), ['/clear', '/compact', '/context'], 'first commands');
    ok(labels(items).includes('/caveman'), 'skills included');
    ok(!labels(items).includes('/color'), 'terminal-only commands hidden');
}

export async function commandsWithArgumentsWait() {
    const [model] = await suggest('/mod', {cwd: '/', cliCommands, files});
    equal([model.label, model.submit], ['/model', false], '/model waits for a value');
}

export async function commandValues() {
    equal(labels(await suggest('/effort hi', {cwd: '/', cliCommands, files})), ['high', 'xhigh'], 'effort values');
    equal(labels(await suggest('/permissions pl', {cwd: '/', cliCommands, files})), ['plan'], 'permission values');
}

export async function fileMentions() {
    const items = await suggest('look at @chat', {cwd: '/', cliCommands, files});
    equal(labels(items), ['src/chat.js', 'src/chatList.js'], 'matches');
    equal([items[0].start, items[0].text], [8, '@src/chat.js '], 'replacement');
    const [folder] = await suggest('@sr', {cwd: '/', cliCommands, files});
    equal(folder.text, '@src/', 'folders keep the cursor inside');
}

// A temporary folder for a test, removed when the test ends (see removeTempFolder).
function tempFolder() {
    return GLib.dir_make_tmp('qa-test-XXXXXX');
}

function removeTempFolder(dir) {
    GLib.spawn_sync(null, ['rm', '-rf', '--', dir], null, GLib.SpawnFlags.SEARCH_PATH, null);
}

export async function mentionedPathsResolveExistingFiles() {
    const dir = tempFolder();
    try {
        GLib.file_set_contents(`${dir}/a.txt`, 'x');
        equal(await mentionedPaths('read @a.txt, then @missing.txt', dir), [`${dir}/a.txt`], 'paths');
        equal(await mentionedPaths(`see @${dir}/a.txt`, dir), [`${dir}/a.txt`], 'absolute path inside');
    } finally {
        removeTempFolder(dir);
    }
}

export async function mentionedPathsStayInsideTheFolder() {
    const dir = tempFolder();
    try {
        GLib.mkdir_with_parents(`${dir}/work`, 0o700);
        GLib.file_set_contents(`${dir}/secret.txt`, 'x');
        equal(await mentionedPaths('@../secret.txt @/etc/hostname @~/', `${dir}/work`), [], 'outside paths ignored');
        // Links inside the folder that lead out of it, to a file or through a folder.
        Gio.File.new_for_path(`${dir}/work/notes.txt`).make_symbolic_link(`${dir}/secret.txt`, null);
        Gio.File.new_for_path(`${dir}/work/up`).make_symbolic_link(dir, null);
        GLib.file_set_contents(`${dir}/work/own.txt`, 'x');
        Gio.File.new_for_path(`${dir}/work/alias.txt`).make_symbolic_link(`${dir}/work/own.txt`, null);
        equal(await mentionedPaths('@notes.txt @up/secret.txt @alias.txt', `${dir}/work`), [`${dir}/work/alias.txt`],
            'links out of the folder ignored, links within it kept');
    } finally {
        removeTempFolder(dir);
    }
}
