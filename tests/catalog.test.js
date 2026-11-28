import GLib from 'gi://GLib';

import {COMMANDS, chatToMarkdown, findCommand, resolveFolder} from '../src/lib/commands/catalog.js';
import {equal, ok} from './assert.js';

export function catalogIsWellFormed() {
    const names = COMMANDS.map(c => c.name);
    equal(names.length, new Set(names).size, 'no duplicate names');
    ok(COMMANDS.every(c => ['local', 'cli', 'terminal'].includes(c.runs)), 'known runs values');
    equal(findCommand('add-dir').takesArgument, true, 'add-dir takes an argument');
}

export function exportsChatAsMarkdown() {
    const chat = {
        title: 'Test',
        items: [
            {kind: 'user', text: 'hi', attachments: [{name: 'a.png'}]},
            {kind: 'tool', name: 'Bash', detail: 'ls', state: 'error'},
            {kind: 'permission', tool: 'Write', detail: '/tmp/x', state: 'denied'},
            {kind: 'text', text: 'hello '},
            {kind: 'end'},
        ],
    };
    equal(chatToMarkdown(chat),
        '# Test\n\n**You:** [a.png]\n\nhi\n\n> Bash: ls (failed)\n\n> Asked to use Write: /tmp/x (denied)\n\nhello\n', 'markdown');
}

export async function resolvesFolders() {
    equal(await resolveFolder('~', '/'), GLib.get_home_dir(), 'home');
    equal(await resolveFolder('tmp', '/'), '/tmp', 'relative');
    equal(await resolveFolder('definitely-missing', '/'), null, 'missing');
}
