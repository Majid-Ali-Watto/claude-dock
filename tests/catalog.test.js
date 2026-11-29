import GLib from 'gi://GLib';

import {COMMANDS, chatToMarkdown, findCommand, parseVSCodeWindows, pickVSCodeWindow, resolveFolder, titledVSCodeWindows, vscodeUrl} from '../src/lib/commands/catalog.js';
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

export function vscodeLinksOpenTheSessionWithAnOptionalPrompt() {
    equal(vscodeUrl('vscode', {sessionId: 'abc-123'}), 'vscode://anthropic.claude-code/open?session=abc-123', 'session only');
    equal(vscodeUrl('vscode-insiders', {sessionId: 's', prompt: 'Continue & fix "it"?'}),
        'vscode-insiders://anthropic.claude-code/open?session=s&prompt=Continue%20%26%20fix%20%22it%22%3F', 'prompt is encoded');
    equal(vscodeUrl('vscode', {prompt: 'hi'}), 'vscode://anthropic.claude-code/open?prompt=hi', 'new conversation with a prompt');
    equal(vscodeUrl('vscode'), 'vscode://anthropic.claude-code/open', 'bare');
}

export function vscodeLinkCanTargetAWindow() {
    equal(vscodeUrl('vscode', {sessionId: 's', windowId: 2}), 'vscode://anthropic.claude-code/open?session=s&windowId=2', 'window id');
}

const STATUS = `CPU %\tMem MB\t   PID\tProcess
    0\t220373321114\t207676\twindow [1] (catalog.js - claude-quick-ask - Visual Studio Code)
    4\t94445709049\t207932\t     window
    0\t125927612065\t227102\twindow [2] (Welcome - e2e2 - Visual Studio Code)
|  Window (Welcome - e2e2 - Visual Studio Code)
`;

export function vscodeWindowsAreFoundByFolderName() {
    const windows = parseVSCodeWindows(STATUS);
    equal(windows.map(w => w.id), [1, 2], 'two windows, child processes ignored');
    equal(pickVSCodeWindow(windows, '/x/claude-quick-ask'), 1, 'by title');
    equal(pickVSCodeWindow(windows, '/tmp/e2e2'), 2, 'by title, folder name only');
    equal(pickVSCodeWindow(windows, '/tmp/other'), null, 'unknown folder, nothing new');
    equal(pickVSCodeWindow(windows, '/tmp/other', [1]), 2, 'unknown folder, one new window');
    const twins = [{id: 3, title: 'a.js - app - Visual Studio Code'}, {id: 4, title: 'app - Visual Studio Code'}];
    equal(pickVSCodeWindow(twins, '/p/app'), null, 'same name twice, cannot tell');
    equal(pickVSCodeWindow(twins, '/p/app', [3]), 4, 'same name twice, one is new');
    equal(parseVSCodeWindows('Error: not running'), [], 'not running');
}

export function sameNamedFoldersAreBothListed() {
    const twins = [{id: 3, title: 'a.js - app - Visual Studio Code'}, {id: 4, title: 'app - Visual Studio Code - Insiders'}];
    equal(titledVSCodeWindows(twins, '/p/app').map(w => w.id), [3, 4], 'both match by name');
    equal(titledVSCodeWindows(twins, '/p/other'), [], 'none for another folder');
}
