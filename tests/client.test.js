import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import {ClaudeClient, ReplyParser, requestArguments} from '../src/lib/claude/client.js';
import {windowsFromRateLimit} from '../src/lib/claude/planUsage.js';
import {equal, ok} from './assert.js';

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

// The CLI's real output, recorded from `claude -p` (stream-json, quick mode; private fields removed). A CLI
// update that renames what the popup reads fails here, not in the popup. Re-record when the CLI changes.
function recorded(name) {
    const path = GLib.build_filenamev([GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]), 'fixtures', name]);
    const [, bytes] = GLib.file_get_contents(path);
    return new TextDecoder().decode(bytes).split('\n').filter(Boolean).map(line => JSON.parse(line));
}

export function readsARecordedReply() {
    const {p, seen} = parser();
    for (const msg of recorded('quick-reply.jsonl'))
        p.handle(msg);
    const init = seen.find(([k]) => k === 'init')[1];
    ok(/^[0-9a-f-]{36}$/.test(init.sessionId), 'session id from init');
    ok(init.model.startsWith('claude-'), 'model from init');
    equal(seen.filter(([k]) => k === 'text').map(([, t]) => t).join(''), 'pong', 'streamed once, not repeated');
    const [, limits] = seen.find(([k]) => k === 'limit');
    equal(windowsFromRateLimit(limits).map(w => w.id), ['session', 'week'], 'usage windows');
    const {stopReason, usage} = p.outcome();
    equal(stopReason, 'end_turn', 'stop reason');
    equal(usage.inputTokens, 2 + 649 + 4256, 'input with cache');
    equal([usage.cachedTokens, usage.outputTokens, usage.contextWindow], [649, 4, 1000000], 'cache, output, window');
}

export function readsACompaction() {
    const {p, seen} = parser();
    p.handle({type: 'system', subtype: 'status', status: 'compacting'});
    p.handle({type: 'system', subtype: 'compact_boundary', compact_metadata: {trigger: 'manual', pre_tokens: 90000, post_tokens: 8000}});
    p.handle({type: 'system', subtype: 'status', status: null});
    equal(seen, [['status', 'Compacting the conversation'], ['compact', {trigger: 'manual', preTokens: 90000, postTokens: 8000}],
        ['status', null]], 'status and boundary');
}

export async function remembersAnAllowRule() {
    const sent = [];
    const {p} = parser(object => sent.push(object));
    p._on.onPermission = () => ({allow: true, always: true});
    p.handle({type: 'control_request', request_id: 'r2', request: {subtype: 'can_use_tool', tool_name: 'Bash',
        input: {command: 'npm test'}, permission_suggestions: [{type: 'addRules', behavior: 'allow',
            rules: [{toolName: 'Bash', ruleContent: 'npm test:*'}], destination: 'localSettings'}]}});
    await new Promise(resolve => setTimeout(resolve, 0));
    equal(sent[0].response.response.updatedPermissions?.[0]?.rules, [{toolName: 'Bash', ruleContent: 'npm test:*'}],
        'Claude Code saves the rule');
}

export function argumentsForAFallbackModel() {
    const args = requestArguments({permissionMode: 'manual', model: 'opus', fallbackModel: 'sonnet'});
    equal(args[args.indexOf('--fallback-model') + 1], 'sonnet', 'fallback');
    equal(requestArguments({permissionMode: 'manual', model: 'opus', fallbackModel: 'opus'}).includes('--fallback-model'),
        false, 'not the same model');
}

// Stop must not wait out the kill timer when the CLI writes a lot after Ctrl+C (a full stdout pipe blocked it).
export async function stopDoesNotWaitForWhatTheCliLeftRunning() {
    const client = new ClaudeClient(null);
    // The CLI exits on Ctrl+C, but a process it started keeps its output open.
    client._command = {setting: '', argv: ['sh', '-c',
        `trap 'exit 0' INT; sleep 6 & echo '{"type":"system","subtype":"init","session_id":"0f0e0d0c-0b0a-4909-8807-060504030201"}'; wait`]};
    const cancellable = new Gio.Cancellable();
    const started = GLib.get_monotonic_time();
    await client.ask({content: [{type: 'text', text: 'hi'}], permissionMode: 'manual', workingDirectory: '/tmp',
        cancellable, onInit: () => cancellable.cancel()}).catch(() => {});
    const seconds = (GLib.get_monotonic_time() - started) / 1e6;
    ok(seconds < 3, `stopping waits for the CLI only (took ${seconds.toFixed(1)} s)`);
}

export async function stopDoesNotStallOnOutput() {
    const client = new ClaudeClient(null);
    const junk = '{"type":"stream_event","pad":"' + 'x'.repeat(64) + '"}';
    // Ignores Ctrl+C, then writes about 250 KB (more than a pipe holds) before it exits.
    client._command = {setting: '', argv: ['sh', '-c',
        `trap '' INT; echo '{"type":"system","subtype":"init","session_id":"0f0e0d0c-0b0a-4909-8807-060504030201"}'; ` +
        `i=0; while [ $i -lt 4000 ]; do echo '${junk}'; i=$((i+1)); done; exit 0`]};
    const cancellable = new Gio.Cancellable();
    const started = GLib.get_monotonic_time();
    let outcome = 'resolved';
    try {
        await client.ask({content: [{type: 'text', text: 'hi'}], permissionMode: 'manual', workingDirectory: '/tmp',
            cancellable, onInit: () => cancellable.cancel()});
    } catch (e) {
        outcome = e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED) ? 'cancelled' : e.message;
    }
    const seconds = (GLib.get_monotonic_time() - started) / 1e6;
    equal(outcome, 'cancelled', 'stopping rejects as cancelled');
    ok(seconds < 3, `the CLI exits on its own after Ctrl+C (took ${seconds.toFixed(1)} s, the kill timer is 4 s)`);
}
