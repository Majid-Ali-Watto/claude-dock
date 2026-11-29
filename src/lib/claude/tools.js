// How a tool call is shown in the chat, the way the Claude Code panel in VS Code
// shows it: a one-line summary, and when opened the command, the lines an edit
// changes, or the output. Bodies are kept short because they are saved with the chat.

const MAX_LINES = 8;
const MAX_LINE = 160;

/** The first line of what the tool is doing, for the row itself. */
export function describeTool({input}) {
    const detail = input?.description ?? input?.command ?? input?.file_path ??
        input?.pattern ?? input?.url ?? '';
    return String(detail).split('\n')[0].slice(0, 200);
}

/** What the user is asked to approve, as one line. Shown up to a limit because they decide on exactly this. */
export function describePermission(tool, input) {
    const detail = input.command ?? input.file_path ?? input.url ?? input.path ??
        (Object.keys(input).length > 0 ? JSON.stringify(input) : '');
    const text = String(detail);
    return text.length > 800 ? `${text.slice(0, 800)}…` : text;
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
        return [...input.description ? lines('text', input.description) : [], ...lines('code', `$ ${input.command ?? ''}`)];
    case 'Edit':
        return [...lines('del', input.old_string), ...lines('add', input.new_string)];
    case 'MultiEdit':
        return (input.edits ?? []).slice(0, 3).flatMap(edit => [...lines('del', edit.old_string), ...lines('add', edit.new_string)]);
    case 'Write':
        return lines('add', input.content);
    case 'WebFetch':
        return input.prompt ? lines('text', input.prompt) : [];
    default:
        return [];
    }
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
