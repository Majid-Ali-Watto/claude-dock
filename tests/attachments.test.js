import {attachmentFromText, buildMessage} from '../src/lib/chat/attachments.js';
import {equal} from './assert.js';

export function imagesInlineFilesByPath() {
    const {content, addDirs} = buildMessage('compare these', [
        {kind: 'image', name: 'a.png', mediaType: 'image/png', data: 'AAAA'},
        {kind: 'file', name: 'b.txt', path: '/x/y/b.txt', isDirectory: false},
        {kind: 'file', name: 'docs', path: '/x/docs', isDirectory: true},
    ]);
    equal(content.map(b => b.type), ['image', 'text'], 'blocks');
    equal(content[1].text, 'compare these\n\nAttached files (read them as needed):\n- /x/y/b.txt\n- /x/docs/', 'text');
    equal(addDirs, ['/x/y', '/x/docs'], 'folders Claude may read');
}

export function attachmentsWithoutText() {
    const {content} = buildMessage('', [{kind: 'image', name: 'a.png', mediaType: 'image/png', data: 'AAAA'}]);
    equal(content.map(b => b.type), ['image'], 'image only');
}

export function quickModeInlinesTextFiles() {
    const {content} = buildMessage('summarise', [
        {kind: 'file', name: 'a.txt', path: '/x/a.txt', isDirectory: false, text: 'hello'},
        {kind: 'file', name: 'b.bin', path: '/x/b.bin', isDirectory: false},
    ], {quick: true});
    equal(content.map(b => b.type), ['text', 'text'], 'blocks');
    equal(content[0].text, '<file path="/x/a.txt">\nhello\n</file>', 'inline file');
    equal(content[1].text.split('\n').slice(2).join('\n'),
        'Attached files not included (binary, too large or folders; no tools to read them in quick mode):\n- /x/b.bin',
        'note for files that could not be inlined');
}

export function selectedTextIsSentInline() {
    const selection = attachmentFromText('line 1\nline 2', 'Selection');
    equal(selection.name, 'Selection: 2 lines', 'chip name');
    const {content, addDirs} = buildMessage('explain', [selection]);
    equal(content.map(b => b.text), ['<selection>\nline 1\nline 2\n</selection>', 'explain'], 'text first, then the question');
    equal(addDirs, [], 'no folders needed');
    equal(attachmentFromText('word', 'Clipboard').name, 'Clipboard: 4 characters', 'single line');
    equal(attachmentFromText('x'.repeat(60000), 'Clipboard').text.endsWith('characters]'), true, 'long text is cut');
}
