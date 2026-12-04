import {commandOf, describeTool, outputOf, rememberOf, resultBody, todosOf, toolBody} from '../src/lib/claude/tools.js';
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

export function keepsTheWholeCommandAndOutputForCopying() {
    const long = Array.from({length: 30}, (_, i) => `line ${i}`).join('\n');
    equal(commandOf('Bash', {command: long}), long, 'a long command is not clipped');
    equal(commandOf('Read', {file_path: '/x'}), '', 'only Bash has a command');
    equal(outputOf('Bash', false, long), long, 'the whole output');
    equal(outputOf('Edit', false, 'File updated successfully'), '', 'quiet output stays empty');
    equal(toolBody('Bash', {description: 'List files', command: 'ls'}), [{kind: 'code', text: '$ ls'}], 'no description in the body');
}

export function remembersOnlyAllowRules() {
    const rule = {type: 'addRules', rules: [{toolName: 'Bash', ruleContent: 'touch probe.txt'}], behavior: 'allow', destination: 'localSettings'};
    const remember = rememberOf([rule, {type: 'setMode', mode: 'acceptEdits', destination: 'session'},
        {type: 'addDirectories', directories: ['/x'], destination: 'session'}]);
    equal(remember.rules, [rule], 'a mode change or extra folder is never saved');
    equal(remember.label, 'Bash(touch probe.txt)', 'names the rule');
    ok(remember.where.includes('settings.local.json'), remember.where);
    equal(rememberOf([{type: 'addRules', rules: [{toolName: 'Edit'}], behavior: 'deny'}]), null, 'a deny rule is not offered');
    equal(rememberOf(undefined), null, 'no suggestions');
    equal(rememberOf([{type: 'addRules', rules: [{toolName: 'Edit'}], behavior: 'allow', destination: 'session'}]).label, 'Edit', 'a whole tool');
}
