// Choices offered in Settings and by the popup's /model, /effort and /mode
// commands, shared by prefs.js and extension.js.
// [value passed to `claude --model`, label]. An empty value lets Claude Code
// decide from ~/.claude/settings.json, like the terminal and VS Code do.
// Aliases always follow the newest model of that family.
export const MODELS = [
    ['', 'Claude Code default'],

    ['fable', 'Fable (latest)'],
    ['opus', 'Opus (latest)'],
    ['sonnet', 'Sonnet (latest)'],
    ['haiku', 'Haiku (latest)'],

    ['claude-fable-5-2', 'Fable 5.2'],
    ['claude-fable-5-1', 'Fable 5.1'],
    ['claude-fable-5', 'Fable 5'],
    ['claude-opus-5-5', 'Opus 5.5'],
    ['claude-opus-5', 'Opus 5'],
    ['claude-opus-4-8', 'Opus 4.8'],
    ['claude-opus-4-7', 'Opus 4.7'],
    ['claude-opus-4-6', 'Opus 4.6'],
    ['claude-sonnet-5-5', 'Sonnet 5.5'],
    ['claude-sonnet-5', 'Sonnet 5'],
    ['claude-sonnet-4-6', 'Sonnet 4.6'],
    ['claude-haiku-5-5', 'Haiku 5.5'],
    ['claude-haiku-4-5', 'Haiku 4.5'],
];

// For the fallback model: the same models, where "none" replaces Claude Code's default.
export const FALLBACK_MODELS = [['', 'None: wait for the chosen model'], ...MODELS.slice(1)];

/** A readable name for a model value or ID; unknown IDs are shown as they are. */
export function modelLabel(id) {
    return MODELS.find(([value]) => value && value === id)?.[1] ?? id;
}

// [stored value, label]. An empty value means "let Claude Code decide".
export const EFFORTS = [
    ['', 'Claude Code default'],
    ['low', 'Low'],
    ['medium', 'Medium'],
    ['high', 'High'],
    ['xhigh', 'Extra high'],
    ['max', 'Max'],
];

export const PERMISSION_MODES = [
    ['auto', 'Auto: a safety check approves or blocks each action'],
    ['acceptEdits', 'Accept edits: edits go ahead, anything else asks you first'],
    ['manual', 'Ask first: read-only, anything that changes something asks you first'],
    ['plan', 'Plan: read and plan only'],
];

/** A short label for the effort setting, shown next to the model. */
export function effortLabel(value) {
    if (!value)
        return 'Default effort';
    return `${EFFORTS.find(([v]) => v === value)?.[1] ?? value} effort`;
}

// The order the popup's mode button cycles through, with its short label.
export const MODE_CYCLE = [
    ['auto', 'Auto mode'],
    ['acceptEdits', 'Accept edits'],
    ['plan', 'Plan mode'],
    ['manual', 'Ask first'],
];

/** The short label of a permission mode (unknown ones as they are). */
export function modeLabel(value) {
    return MODE_CYCLE.find(([v]) => v === value)?.[1] ?? value;
}

/** The permission mode after `value` on the mode button. */
export function nextMode(value) {
    const current = MODE_CYCLE.findIndex(([v]) => v === value);
    return MODE_CYCLE[(current + 1) % MODE_CYCLE.length][0];
}
