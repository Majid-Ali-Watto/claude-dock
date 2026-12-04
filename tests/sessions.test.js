import {itemsFromTranscript, matchTurns, projectDirName, transcriptTitle, turnsFromTranscript} from '../src/lib/claude/sessions.js';
import {equal, ok} from './assert.js';

const line = o => JSON.stringify(o);
const transcript = [
    line({type: 'user', message: {role: 'user', content: [
        {type: 'text', text: '<ide_opened_file>x</ide_opened_file>'}, {type: 'text', text: 'why is it tracked?'}]}}),
    line({type: 'assistant', message: {id: 'm1', usage: {input_tokens: 10, cache_read_input_tokens: 90, output_tokens: 2},
        content: [{type: 'thinking', thinking: ''}, {type: 'text', text: 'Because '}]}}),
    line({type: 'assistant', message: {id: 'm1', usage: {input_tokens: 10, cache_read_input_tokens: 90, output_tokens: 30},
        content: [{type: 'text', text: 'it is source.'},
        {type: 'tool_use', id: 't1', name: 'Bash', input: {command: 'git ls-files'}}]}}),
    line({type: 'user', message: {role: 'user', content: [{type: 'tool_result', tool_use_id: 't1', is_error: true, content: 'x'}]}}),
    line({type: 'user', isSidechain: true, message: {role: 'user', content: 'subagent talk'}}),
    line({type: 'user', origin: {kind: 'peer'}, message: {role: 'user', content: 'hand-back report'}}),
    line({type: 'user', message: {role: 'user', content: 'and again?'}}),
    line({type: 'assistant', message: {content: [{type: 'text', text: 'Yes.'}]}}),
    line({type: 'ai-title', aiTitle: 'Tracked files'}),
    '{"type": "assistant", "mess', // cut off
].join('\n');

export function foldersAreNamedTheWayClaudeCodeDoes() {
    equal(projectDirName('/home/majid/Documents/Learning/claude-dock'), '-home-majid-Documents-Learning-claude-dock', 'path');
    equal(projectDirName('/home/a.b/my_proj'), '-home-a-b-my-proj', 'dots and underscores');
}

export function turnsATranscriptIntoChatItems() {
    const items = itemsFromTranscript(transcript);
    equal(items.map(i => i.kind), ['user', 'text', 'tool', 'end', 'user', 'text', 'end'], 'sequence');
    equal(items[0].text, 'why is it tracked?', 'IDE wrapper text dropped');
    equal(items[1].text, 'Because it is source.', 'streamed pieces joined');
    equal([items[2].name, items[2].detail, items[2].state], ['Bash', 'git ls-files', 'error'], 'tool and its outcome');
    equal(items[3].usage, {inputTokens: 100, cachedTokens: 90, outputTokens: 30, quick: false}, 'the turn\'s token use, counted once per message');
    ok(!items.some(i => i.text === 'subagent talk' || i.text === 'hand-back report'), 'subagents and peers left out');
}

export function titlesPreferTheSessionsOwnName() {
    equal(transcriptTitle(transcript), 'Tracked files', 'ai title');
    equal(transcriptTitle(transcript.replace('ai-title', 'nothing')), 'why is it tracked?', 'first prompt');
    equal(transcriptTitle(''), '', 'empty');
}

export function commandWrappersAreNotPrompts() {
    const wrapped = JSON.stringify({type: 'user', message: {role: 'user', content: '<command-name>/usage</command-name>'}});
    equal(transcriptTitle(wrapped), '', 'a slash-command record names nothing');
    equal(itemsFromTranscript(wrapped), [], 'and is not a message');
}

const withIds = [
    line({type: 'attachment', uuid: 'a0', parentUuid: null}),
    line({type: 'user', uuid: 'u1', parentUuid: 'a0', message: {role: 'user', content: 'first'}}),
    line({type: 'assistant', uuid: 'r1', parentUuid: 'u1', message: {id: 'm1', content: [{type: 'text', text: 'one'}]}}),
    line({type: 'system', uuid: 's1', parentUuid: 'r1'}),
    line({type: 'user', uuid: 'u2', parentUuid: 's1', message: {role: 'user', content: '<command-name>/compact</command-name>'}}),
    line({type: 'user', uuid: 'u3', parentUuid: 's1', message: {role: 'user', content: [
        {type: 'text', text: '<selection>x</selection>'}, {type: 'text', text: 'second'}]}}),
    line({type: 'user', uuid: 'side', isSidechain: true, parentUuid: null, message: {role: 'user', content: 'subagent'}}),
    line({type: 'assistant', uuid: 'r3', parentUuid: 'u3', message: {id: 'm3', content: [{type: 'text', text: 'two'}]}}),
    line({type: 'system', uuid: 's3', parentUuid: 'r3'}),
].join('\n');

export function findsTheEntriesToContinueFrom() {
    const {turns, last} = turnsFromTranscript(withIds);
    equal(turns.map(t => [t.uuid, t.parentUuid]), [['u1', 'a0'], ['u3', 's1']], 'the user\'s messages only, with the entry before each');
    equal(last, 's3', 'the end of the last turn (a subagent\'s entry does not count)');
}

export function matchesChatMessagesToTurns() {
    const {turns} = turnsFromTranscript(withIds);
    // "second" was sent with attached text, so the saved message is longer; a message with no turn is skipped.
    const matched = matchTurns(turns, ['first', '/compact', 'second']);
    equal(matched.map(t => t?.uuid ?? null), ['u1', null, 'u3'], 'in order, skipping what Claude Code did not keep');
    equal(matchTurns(turns, ['second', 'first']).map(t => t?.uuid ?? null), ['u3', null], 'each is looked for after the one before');
    equal(matchTurns(turns, ['nothing like it']), [null], 'no match');
}
