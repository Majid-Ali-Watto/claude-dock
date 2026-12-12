// How a tool call is shown in the chat, the way the Claude Code panel in VS Code
// shows it: a one-line summary, and when opened the command, the lines an edit
// changes, or the output. Bodies are kept short because they are saved with the chat.

const MAX_LINES = 8;
const MAX_LINE = 160;
// What the copy buttons and the scrolling view keep of a command or its output: more than the clipped lines.
const MAX_FULL = 20000;

/** The first line of what the tool is doing, for the row itself. */
export function describeTool({input}) {
    const detail = input?.description ?? input?.command ?? input?.file_path ??
        input?.pattern ?? input?.url ?? '';
    return String(detail).split('\n')[0].slice(0, 200);
}

/**
 * What the user is asked to approve. Shown whole (up to the same generous limit as the copy buttons): they
 * decide on exactly this, so a long command must not hide its tail behind a cut.
 */
export function describePermission(tool, input) {
    const detail = input.command ?? input.file_path ?? input.url ?? input.path ??
        (Object.keys(input).length > 0 ? JSON.stringify(input) : '');
    const text = String(detail);
    return text.length > MAX_FULL ? `${text.slice(0, MAX_FULL)}…` : text;
}

const RULE_FILES = {
    localSettings: 'this folder\'s .claude/settings.local.json (not shared)',
    projectSettings: 'this folder\'s .claude/settings.json',
    userSettings: 'your Claude Code settings',
};

/**
 * What "always allow" would save, from the `permission_suggestions` of a can_use_tool request:
 * {rules, label, where}, or null when Claude Code offers no rule for this action. `rules` are sent
 * back as `updatedPermissions`, so Claude Code writes the rule itself; only allow-rules are taken, never
 * a mode change or an extra folder.
 */
export function rememberOf(suggestions) {
    const rules = (Array.isArray(suggestions) ? suggestions : [])
        .filter(s => s?.type === 'addRules' && s.behavior === 'allow' && Array.isArray(s.rules) && s.rules.length > 0);
    if (rules.length === 0)
        return null;
    // All of it, never cut: the user agrees to exactly these rules.
    const label = rules.flatMap(s => s.rules).map(r => (r.ruleContent ? `${r.toolName}(${r.ruleContent})` : r.toolName)).join(', ');
    const where = [...new Set(rules.map(s => RULE_FILES[s.destination] ?? 'Claude Code\'s settings'))].join(' and ');
    return {rules, label, where};
}

// `text` as at most MAX_LINES lines of at most MAX_LINE characters, each as {kind, text}.
function lines(kind, text) {
    const all = String(text ?? '').replace(/\n$/, '').split('\n');
    const shown = all.slice(0, MAX_LINES).map(line => ({kind, text: line.length > MAX_LINE ? `${line.slice(0, MAX_LINE)}…` : line}));
    if (all.length > MAX_LINES)
        shown.push({kind: 'more', text: `… ${all.length - MAX_LINES} more lines`});
    return shown;
}

/**
 * The lines to show when a tool call is opened: [{kind, text}], where kind is `code` (a command),
 * `add` or `del` (a change), `text`, or `more`. Empty when the row already says it all.
 */
export function toolBody(name, input = {}) {
    switch (name) {
    case 'Bash':
        // The description is already the row's summary; the opened body is just the command.
        return lines('code', `$ ${input.command ?? ''}`);
    case 'Edit':
        return [...lines('del', input.old_string), ...lines('add', input.new_string)];
    case 'MultiEdit': {
        const edits = input.edits ?? [];
        const shown = edits.slice(0, 3).flatMap(edit => [...lines('del', edit.old_string), ...lines('add', edit.new_string)]);
        if (edits.length > 3)
            shown.push({kind: 'more', text: `… ${edits.length - 3} more edits`});
        return shown;
    }
    case 'Write':
        return lines('add', input.content);
    case 'WebFetch':
        return input.prompt ? lines('text', input.prompt) : [];
    default:
        return [];
    }
}

/**
 * A Bash call's whole command, for the copy button and the scrolling view: the lines of `toolBody` are
 * clipped to fit the saved history, so a long command copied from them would be cut short.
 */
export function commandOf(name, input = {}) {
    return name === 'Bash' ? String(input.command ?? '').slice(0, MAX_FULL) : '';
}

/** The to-do list of a TodoWrite call as [{text, status}], or null for any other tool. */
export function todosOf(name, input = {}) {
    if (name !== 'TodoWrite' || !Array.isArray(input.todos))
        return null;
    return input.todos.map(todo => ({text: todo.content ?? '', status: todo.status ?? 'pending'}));
}

/** A tool_result block's content as plain text. */
export function resultText(content) {
    if (typeof content === 'string')
        return content;
    return (content ?? []).filter(block => block.type === 'text').map(block => block.text).join('\n');
}

/** The same output as one text, for copying and the scrolling view; '' when there is nothing worth showing. */
export function outputOf(name, isError, content) {
    return resultBody(name, isError, content).length > 0 ? resultText(content).trim().slice(0, MAX_FULL) : '';
}

/**
 * The output worth showing after a tool call, as lines: a command's output and any error. Reading a
 * file or editing one reports nothing a person needs to see.
 */
export function resultBody(name, isError, content) {
    const quiet = ['Read', 'Edit', 'MultiEdit', 'Write', 'TodoWrite', 'NotebookEdit'];
    const text = resultText(content).trim();
    if (!text || (quiet.includes(name) && !isError))
        return [];
    return lines(isError ? 'error' : 'text', text);
}
