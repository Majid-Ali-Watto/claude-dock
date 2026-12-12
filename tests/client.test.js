import {ReplyParser, requestArguments} from '../src/lib/claude/client.js';
import {equal} from './assert.js';

const SESSION = '0f0e0d0c-0b0a-4909-8807-060504030201';
const ENTRY = '11111111-2222-4333-8444-555555555555';

function flags(args) {
    return args.filter(a => a.startsWith('--'));
}

export function argumentsForAPlainRequest() {
    const args = requestArguments({permissionMode: 'manual', askUser: true});
    equal(args.slice(0, 1), ['-p'], 'print mode');
    equal(args.includes('stdio'), true, 'approvals over stdio');
    equal(flags(args).includes('--model'), false, 'empty model leaves it to Claude Code');
    equal(flags(args).includes('--tools'), false, 'tools kept');
}

export function argumentsForAForkFromAMessage() {
    const args = requestArguments({permissionMode: 'auto', resume: SESSION, fork: true, resumeAt: ENTRY});
    equal(args.slice(args.indexOf('--resume'), args.indexOf('--resume') + 2), ['--resume', SESSION], 'resume');
    equal(flags(args).includes('--fork-session'), true, 'fork');
    equal(args[args.indexOf('--resume-session-at') + 1], ENTRY, 'resume at');
    equal(args.includes('--permission-prompts'), true, 'denies without a handler');
}

export function argumentsRefuseABadEntryId() {
    let threw = false;
    try {
        requestArguments({permissionMode: 'auto', resume: SESSION, fork: true, resumeAt: '--evil'});
    } catch {
        threw = true;
    }
    equal(threw, true, 'not a uuid');
}

export function argumentsForQuickMode() {
    const args = requestArguments({permissionMode: 'manual', quick: true, allowCommands: false, persist: false});
    equal(args.slice(args.indexOf('--tools'), args.indexOf('--tools') + 2), ['--tools', ''], 'no tools');
    equal(['--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence'].every(f => args.includes(f)),
        true, 'no MCP, commands or session');
}

function parser(respond = () => {}) {
    const seen = [];
    const record = name => (...args) => seen.push([name, ...args]);
    const p = new ReplyParser({
        onInit: record('init'), onText: record('text'), onToolUse: record('tool'), onToolResult: record('result'),
        onStatus: record('status'), onCompact: record('compact'), onRateLimit: record('limit'),
        onPermission: () => ({allow: true, always: false}),
    }, respond);
    return {p, seen};
}

export function parsesAStreamedReply() {
    const {p, seen} = parser();
    p.handle({type: 'system', subtype: 'init', session_id: SESSION, model: 'claude-opus-5-5'});
    p.handle({type: 'stream_event', event: {type: 'message_start', message: {id: 'm1'}}});
    p.handle({type: 'stream_event', event: {type: 'content_block_delta', delta: {type: 'text_delta', text: 'Hi'}}});
    p.handle({type: 'stream_event', event: {type: 'message_delta', delta: {stop_reason: 'end_turn'}}});
    // The whole message repeats the streamed text: not shown twice.
    p.handle({type: 'assistant', message: {id: 'm1', content: [{type: 'text', text: 'Hi'}]}});
    // A subagent's text is not the reply.
    p.handle({type: 'stream_event', parent_tool_use_id: 't9',
        event: {type: 'content_block_delta', delta: {type: 'text_delta', text: 'inner'}}});
    p.handle({type: 'result', usage: {}, modelUsage: {}});
    equal(seen.filter(([k]) => k === 'text'), [['text', 'Hi']], 'text once, main thread only');
    equal(seen[0][1].sessionId, SESSION, 'session');
    const {stopReason, denied} = p.outcome();
    equal([stopReason, denied], ['end_turn', []], 'outcome');
}

export function parsesUnstreamedCommandOutput() {
    const {p, seen} = parser();
    p.handle({type: 'assistant', message: {id: 'm2', content: [{type: 'text', text: 'Compacted.'}]}});
    equal(seen, [['text', 'Compacted.']], 'slash-command output');
}

export function reportsAnErrorResult() {
    const {p} = parser();
    p.handle({type: 'result', is_error: true, result: 'Invalid API key'});
    let message = '';
    try {
        p.outcome();
    } catch (e) {
        message = e.message;
    }
    equal(message, 'Invalid API key', 'error');
}

export async function answersAPermissionRequest() {
    const sent = [];
    const {p} = parser(object => sent.push(object));
    p.handle({type: 'control_request', request_id: 'r1',
        request: {subtype: 'can_use_tool', tool_name: 'Bash', input: {command: 'ls'}}});
    await new Promise(resolve => setTimeout(resolve, 0));
    equal(sent.length, 1, 'one answer');
    equal(sent[0].response.request_id, 'r1', 'request id');
    equal(sent[0].response.response.behavior, 'allow', 'allowed');
    equal(sent[0].response.response.updatedInput, {command: 'ls'}, 'input passed back');
}
