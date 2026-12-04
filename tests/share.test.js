import {shareFileName, shareMarkdown} from '../src/lib/chat/share.js';
import {equal, ok} from './assert.js';

const at = new Date('2026-12-04T18:57:30Z');
const chat = {
    title: 'Fix the build',
    items: [
        {kind: 'user', text: 'why does it fail?', attachments: [{name: 'log.txt'}]},
        {kind: 'text', text: 'Let me look. '},
        {kind: 'tool', name: 'Bash', detail: 'Run the build', state: 'error', body: [{kind: 'code', text: '$ make'}],
            command: 'make', output: 'error: see ```log```', result: [{kind: 'error', text: 'error'}]},
        {kind: 'tool', name: 'Edit', detail: 'a.js', state: 'done', body: [{kind: 'del', text: 'a'}, {kind: 'add', text: 'b'}], result: []},
        {kind: 'permission', tool: 'Write', detail: '/x', state: 'denied'},
        {kind: 'end'},
    ],
};

export function sharesWhatHappenedAndWhere() {
    const text = shareMarkdown(chat, {folder: '/p', model: 'Sonnet', sessionId: 's1', exportedAt: at});
    ok(text.startsWith('# Fix the build\n'), 'title first');
    ok(text.includes('transcript'), 'says what it is');
    ok(text.includes('- Working folder: `/p`') && text.includes('- Model: Sonnet') && text.includes('claude --resume s1'), 'facts');
    ok(text.includes('2026-12-04 18:57 UTC'), 'date');
    ok(text.includes('### User\n\nwhy does it fail?\n\n(Attached: log.txt)'), 'user message');
    ok(text.includes('### Claude\n\nLet me look.'), 'reply');
    ok(text.includes('#### Tool: Bash — Run the build (failed)\n\n```bash\nmake\n```'), 'command');
    ok(text.includes('Output:\n\n````\nerror: see ```log```\n````'), 'output in a fence longer than its backticks');
    ok(text.includes('```diff\n- a\n+ b\n```'), 'edit as a diff');
    ok(text.includes('refused permission to use Write: /x'), 'refusal');
}

export function canLeaveTheToolsOut() {
    const text = shareMarkdown(chat, {tools: false, exportedAt: at});
    ok(!text.includes('Tool:') && !text.includes('Output:') && !text.includes('refused'), 'no tools');
    ok(text.includes('messages only'), 'says so');
    ok(text.includes('### Claude'), 'messages stay');
}

export function keepsTheStartAndEndOfHugeOutput() {
    const big = `START${'x'.repeat(10000)}END`;
    const text = shareMarkdown({title: 't', items: [{kind: 'tool', name: 'Bash', command: 'c', output: big}]}, {exportedAt: at});
    ok(text.includes('START') && text.includes('END') && text.includes('characters left out'), 'head, tail and a note');
    ok(text.length < 5000, 'bounded');
}

export function namesTheFile() {
    equal(shareFileName({title: 'Fix the build!'}, at), 'fix-the-build-20261204-1857.md', 'slug and date');
    equal(shareFileName({title: '???'}, at), 'chat-20261204-1857.md', 'fallback');
}
