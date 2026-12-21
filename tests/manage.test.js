import {agentTemplate, mcpAddArgs, parseFrontmatter, parseHooks, parseMcpList, parseRunning, searchPlugins, skillTemplate} from '../src/lib/claude/manage.js';
import {equal, ok} from './assert.js';

export function parsesMcpList() {
    const list = parseMcpList('Checking MCP server health…\n\n' +
        'claude.ai Claude Docs: https://api.anthropic.com/v1/pages/mcp - ✔ Connected\n' +
        'claude.ai Postman: https://mcp.postman.com/minimal - ! Needs authentication\n' +
        'files: npx -y @modelcontextprotocol/server-filesystem /tmp - ✘ Failed to connect\n');
    equal(list.map(s => [s.name, s.status]), [['claude.ai Claude Docs', 'connected'], ['claude.ai Postman', 'needs-auth'],
        ['files', 'failed']], 'names and statuses');
    equal(list[2].target, 'npx -y @modelcontextprotocol/server-filesystem /tmp', 'target');
}

export function buildsMcpAddArguments() {
    equal(mcpAddArgs({name: 'sentry', target: 'https://mcp.sentry.dev/mcp', scope: 'user'}),
        ['mcp', 'add', '--scope', 'user', '--transport', 'http', 'sentry', 'https://mcp.sentry.dev/mcp'], 'http');
    equal(mcpAddArgs({name: 'x', target: 'https://h/sse', scope: 'user'}).includes('sse'), true, 'sse');
    equal(mcpAddArgs({name: 'fs', target: 'npx -y server "/my dir"', scope: 'project'}),
        ['mcp', 'add', '--scope', 'project', 'fs', '--', 'npx', '-y', 'server', '/my dir'], 'stdio');
    let failed = false;
    try {
        mcpAddArgs({name: '--evil', target: 'x', scope: 'user'});
    } catch {
        failed = true;
    }
    ok(failed, 'a name that looks like an option is refused');
}

export function searchesPlugins() {
    const plugins = [
        {name: 'github', description: 'Work with GitHub issues'},
        {name: 'docs', description: 'Search GitHub docs and more'},
        {name: 'other', description: 'Unrelated'},
    ];
    equal(searchPlugins(plugins, 'github').map(p => p.name), ['github', 'docs'], 'name matches first');
    equal(searchPlugins(plugins, 'github docs').map(p => p.name), ['docs'], 'every word must match');
    equal(searchPlugins(plugins, ''), [], 'nothing without a query');
}

export function readsSkillFrontmatter() {
    const text = skillTemplate('commit-helper', 'Writes commit messages');
    equal(parseFrontmatter(text), {name: 'commit-helper', description: 'Writes commit messages'}, 'round trip');
    equal(parseFrontmatter(skillTemplate('x', 'Use when: tests fail # ci "now"')).description,
        'Use when: tests fail # ci "now"', 'YAML-special characters survive');
    equal(parseFrontmatter('no block'), {name: '', description: ''}, 'none');
    equal(parseFrontmatter('---\ndescription: "Quoted: yes"\n---\n').description, 'Quoted: yes', 'quotes dropped');
}

export function readsFoldedDescriptions() {
    const text = '---\nname: babysit\ndescription: >\n  Watch a pull request\n  until it is ready.\nallowed-tools: x\n---\nbody';
    equal(parseFrontmatter(text), {name: 'babysit', description: 'Watch a pull request until it is ready.'}, 'folded');
}

export function writesAnAgentThatParsesBack() {
    const text = agentTemplate('test-runner', 'after changes: run "tests"\nand report');
    equal(parseFrontmatter(text), {name: 'test-runner', description: 'after changes: run "tests" and report'}, 'round trip');
}

export function readsHooks() {
    const settings = JSON.stringify({hooks: {
        PreToolUse: [{matcher: 'Bash', hooks: [{type: 'command', command: 'check.sh'}]}],
        Stop: [{hooks: [{type: 'command', command: 'notify-send done'}, {type: 'http', url: 'https://h/x'}]}],
        Bad: 'not a list',
    }});
    equal(parseHooks(settings, 'Yours').map(h => [h.event, h.matcher, h.type, h.command]), [
        ['PreToolUse', 'Bash', 'command', 'check.sh'], ['Stop', '', 'command', 'notify-send done'], ['Stop', '', 'http', 'https://h/x'],
    ], 'every hook, whatever its type');
    equal(parseHooks('{broken', 'x'), [], 'unreadable');
    equal(parseHooks('{"model": "opus"}', 'x'), [], 'no hooks');
}

export function readsRunningSessions() {
    const list = parseRunning(JSON.stringify([{pid: 1, cwd: '/p', kind: 'background', startedAt: 5, sessionId: 's', name: 'n',
        status: 'busy'}, {pid: 2}]));
    equal(list, [{sessionId: 's', name: 'n', cwd: '/p', kind: 'background', status: 'busy', startedAt: 5}], 'parsed, junk left out');
    equal(parseRunning('Usage: …'), [], 'not JSON');
}
