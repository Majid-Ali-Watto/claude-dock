import {describeTool, resultBody, todosOf, toolBody} from '../src/lib/claude/tools.js';
import {equal, ok} from './assert.js';

export function summarisesACall() {
    equal(describeTool({input: {command: 'git status\nmore'}}), 'git status', 'first line of the command');
    equal(describeTool({input: {description: 'List files', command: 'ls'}}), 'List files', 'description first');
}

export function showsEditsAsChangedLines() {
    const body = toolBody('Edit', {old_string: 'a\nb', new_string: 'c'});
    equal(body.map(l => `${l.kind}:${l.text}`), ['del:a', 'del:b', 'add:c'], 'removed then added');
    equal(toolBody('Bash', {command: 'ls -la'}).at(-1), {kind: 'code', text: '$ ls -la'}, 'a command');
    equal(toolBody('Read', {file_path: '/x'}), [], 'nothing more to say');
}

export function keepsBodiesShort() {
    const body = toolBody('Write', {content: Array.from({length: 40}, (_, i) => `line ${i}`).join('\n')});
    equal(body.length, 9, 'eight lines and a note');
    ok(body.at(-1).text.includes('32 more'), body.at(-1).text);
    equal(toolBody('Write', {content: 'x'.repeat(500)})[0].text.length, 161, 'long lines are cut');
}

export function readsTodos() {
    equal(todosOf('TodoWrite', {todos: [{content: 'Do it', status: 'completed'}]}), [{text: 'Do it', status: 'completed'}], 'todos');
    equal(todosOf('Bash', {}), null, 'other tools');
}

export function showsOutputOnlyWhenItHelps() {
    equal(resultBody('Bash', false, 'ok\ndone').map(l => l.text), ['ok', 'done'], 'command output');
    equal(resultBody('Edit', false, 'File updated successfully'), [], 'edit success is quiet');
    equal(resultBody('Edit', true, 'string not found')[0].kind, 'error', 'failures are shown');
    equal(resultBody('Bash', false, [{type: 'text', text: 'blocks'}])[0].text, 'blocks', 'content blocks');
}
