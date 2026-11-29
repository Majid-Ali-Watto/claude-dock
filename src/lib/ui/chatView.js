// The scrolling conversation: user messages, Claude's replies (rendered
// Markdown), tool-call rows and status lines, laid out like the Claude Code
// panel in VS Code.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {formatTurnUsage} from './format.js';
import {highlightMentions, parseMarkdown} from './markdown.js';
import {ChipRow, attachmentChip, chipButton, laterAdd, laterRemove, setTooltip, wrappedLabel} from './widgets.js';

const TOOL_STATES = {
    running: 'Grey dot: still running.',
    done: 'Green dot: finished.',
    error: 'Red dot: failed or was blocked.',
};

export class ChatView {
    constructor() {
        this._box = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'qa-transcript',
            x_expand: true,
        });
        this.actor = new St.ScrollView({
            style_class: 'qa-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            x_expand: true,
            y_expand: true,
        });
        this.actor.set_child(this._box);

        // Replies are re-rendered at most once per frame while they stream.
        this._dirty = new Set();
        this._laterId = 0;
        this.actor.connect('destroy', () => {
            if (this._laterId)
                laterRemove(this._laterId);
            this._laterId = 0;
        });

        // Follow new content while the view is scrolled to the bottom.
        const adj = this.actor.vadjustment;
        this._atBottom = true;
        adj.connect('notify::value', () => {
            this._atBottom = adj.value >= adj.upper - adj.page_size - 24;
        });
        adj.connect('notify::upper', () => {
            if (this._atBottom)
                adj.value = adj.upper - adj.page_size;
        });

        this.clear();
    }

    /**
     * What a blank chat shows until the first message: {title, text, tip, starters: [{label, prompt}]}.
     * Chats of different kinds start differently. `onStarter(prompt)` is called when a starter is clicked.
     */
    setWelcome(welcome, onStarter) {
        const key = JSON.stringify(welcome);
        this._welcome = welcome;
        this._onStarter = onStarter;
        if (this._empty && this._welcomeKey !== key)
            this._fillWelcome();
        this._welcomeKey = key;
    }

    _fillWelcome() {
        this._empty.destroy_all_children();
        const {title, text, tip, starters = []} = this._welcome;
        this._empty.add_child(wrappedLabel(title, 'qa-welcome-title'));
        this._empty.add_child(wrappedLabel(text, 'qa-welcome-text'));
        if (starters.length > 0) {
            const row = new St.BoxLayout({style_class: 'qa-starters', x_align: Clutter.ActorAlign.CENTER});
            for (const {label, prompt} of starters) {
                const chip = chipButton(label, () => this._onStarter?.(prompt),
                    'Puts this in the message box. Edit it if you like, then press Enter to send.');
                chip.label = label;
                row.add_child(chip);
            }
            this._empty.add_child(row);
        }
        if (tip)
            this._empty.add_child(wrappedLabel(tip, 'qa-welcome-tip'));
    }

    clear() {
        this._box.destroy_all_children();
        this._dirty.clear();
        this._tools = new Map();
        this._permissions = new Map();
        this._text = null;
        this._turnText = [];
        this._atBottom = true;

        // Kept as the last child; everything else is inserted above it.
        this._status = new St.Label({style_class: 'qa-status', visible: false});
        this._box.add_child(this._status);

        this._empty = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'qa-welcome', x_expand: true});
        if (this._welcome)
            this._fillWelcome();
        this._box.insert_child_below(this._empty, this._status);
    }

    addUser(text, attachments = []) {
        this._atBottom = true;
        const content = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL, style_class: 'qa-user-content', x_expand: true,
        });
        if (attachments.length > 0) {
            const chips = new ChipRow();
            chips.set(attachments.map(a => attachmentChip(a)));
            content.add_child(chips.actor);
        }
        if (text) {
            // @file mentions are shown as tags.
            const label = wrappedLabel('');
            label.clutter_text.set_markup(highlightMentions(text));
            content.add_child(label);
        }
        const bubble = new St.Bin({style_class: 'qa-user', x_expand: true, child: content});
        this._add(bubble);
        this._text = null;
    }

    appendText(chunk) {
        if (!this._text) {
            if (!chunk.trim())
                return;
            const actor = new St.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL,
                style_class: 'qa-assistant',
                x_expand: true,
            });
            this._text = {raw: '', actor, types: [], shown: [], labels: []};
            this._turnText.push(this._text);
            this._add(actor);
        }
        this._text.raw += chunk;
        this._dirty.add(this._text);
        this._laterId ||= laterAdd(() => {
            this._laterId = 0;
            for (const text of this._dirty)
                this._renderText(text);
            this._dirty.clear();
            return GLib.SOURCE_REMOVE;
        });
        this.setStatus(null);
    }

    // Claude Code panel style: one line per tool call (dot, name, summary); when there is more to see
    // (the command, the lines an edit changes, the output) a click on the line opens it.
    addTool({id, name, detail, body = [], todos = null, result = []}) {
        const box = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'qa-tool-box', x_expand: true});
        const row = new St.BoxLayout({style_class: 'qa-tool', x_expand: true});
        const chevron = new St.Icon({icon_name: 'pan-end-symbolic', icon_size: 12, style_class: 'qa-tool-chevron',
            y_align: Clutter.ActorAlign.CENTER});
        const dot = new St.Label({text: '●', style_class: 'qa-tool-dot', y_align: Clutter.ActorAlign.CENTER});
        row.add_child(chevron);
        row.add_child(dot);
        row.add_child(new St.Label({text: name, style_class: 'qa-tool-name', y_align: Clutter.ActorAlign.CENTER}));
        if (detail) {
            const label = new St.Label({
                text: detail, style_class: 'qa-tool-detail', x_expand: true, y_align: Clutter.ActorAlign.CENTER,
            });
            label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            row.add_child(label);
        }
        const header = new St.Button({child: row, style_class: 'qa-tool-header', x_expand: true, can_focus: true});
        setTooltip(header, () => {
            const state = dot.has_style_class_name('qa-tool-error') ? 'error'
                : dot.has_style_class_name('qa-tool-done') ? 'done' : 'running';
            const call = detail ? `${name}: ${detail}` : name;
            const more = tool.lines.length > 0 ? (tool.details.visible ? 'Click to hide the details.' : 'Click to see the details.') : '';
            return `${call}\nA tool Claude Code used. ${TOOL_STATES[state]} ${more}`.trim();
        });
        box.add_child(header);

        const details = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'qa-tool-body', x_expand: true});
        details.hide();
        box.add_child(details);
        const tool = {dot, details, chevron, body, lines: []};
        header.connect('clicked', () => {
            if (tool.lines.length === 0)
                return;
            details.visible = !details.visible;
            chevron.icon_name = details.visible ? 'pan-down-symbolic' : 'pan-end-symbolic';
        });
        this._tools.set(id, tool);
        this._fillTool(tool, result);

        if (todos) {
            const list = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'qa-todos', x_expand: true});
            for (const {text, status} of todos) {
                const mark = {completed: '☑', in_progress: '▶'}[status] ?? '☐';
                list.add_child(wrappedLabel(`${mark}  ${text}`, `qa-todo qa-todo-${status}`));
            }
            box.add_child(list);
        }
        this._add(box);
        this._text = null;
        this.setStatus('Working');
    }

    // The tool's details: its own lines, then its output.
    _fillTool(tool, result) {
        tool.lines = [...tool.body, ...result];
        tool.details.destroy_all_children();
        for (const line of tool.lines)
            tool.details.add_child(codeLine(line));
        // Only something that can be opened shows the arrow.
        tool.chevron.opacity = tool.lines.length > 0 ? 255 : 0;
    }

    /**
     * Asks whether Claude may use a tool. With `onDecide(allow)` the row has
     * Allow and Deny buttons; without it (an answered or expired request) it
     * only shows the outcome.
     */
    addPermission({id, tool, detail, body = [], state}, onDecide) {
        const box = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL, style_class: 'qa-permission', x_expand: true,
        });
        const title = wrappedLabel('', 'qa-permission-title');
        box.add_child(title);
        // An edit shows the lines it changes; anything else shows what Claude wants to run or open.
        if (body.some(line => line.kind === 'add' || line.kind === 'del')) {
            if (detail)
                box.add_child(wrappedLabel(detail, 'qa-permission-file'));
            const changes = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'qa-tool-body', x_expand: true});
            for (const line of body)
                changes.add_child(codeLine(line));
            box.add_child(changes);
        } else if (detail) {
            box.add_child(wrappedLabel(detail, 'qa-permission-detail'));
        }
        const buttons = new St.BoxLayout({style_class: 'qa-permission-buttons'});
        if (onDecide) {
            const allow = chipButton('Allow', () => onDecide(true),
                `Let Claude use ${tool} this once, exactly as shown above. It will ask again next time.`);
            allow.label = 'Allow';
            allow.add_style_class_name('qa-allow');
            const deny = chipButton('Deny', () => onDecide(false),
                'Refuse. Claude is told you said no and carries on without it.');
            deny.label = 'Deny';
            buttons.add_child(allow);
            buttons.add_child(deny);
            box.add_child(buttons);
        }
        setTooltip(box, `Claude Code asks before ${tool} because the permission mode doesn't allow it by ` +
            'itself. Change the mode with the chip in the toolbar.');
        this._permissions.set(id, {box, title, buttons, tool});
        this._showPermission(id, state);
        this._add(box);
        this._text = null;
    }

    /**
     * A note with a button for each of `actions` ({label, tooltip, run}), such as the ways to
     * sign in. Not part of the saved conversation. `run` may return a promise; a failure shows below.
     */
    addActions(text, actions) {
        const box = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'qa-card qa-card-attention', x_expand: true});
        box.add_child(wrappedLabel(text, 'qa-card-title'));
        const buttons = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'qa-actions'});
        // Short labels sit side by side, three to a row; long ones, one to a row.
        const perRow = actions.every(a => a.label.length <= 22) ? 3 : 1;
        let row = null;
        actions.forEach(({label, tooltip, run}, index) => {
            const button = chipButton(label, () => {
                Promise.resolve().then(run).catch(e => this.addNotice(`${label} failed: ${e.message}`, 'error'));
            }, tooltip);
            button.label = label;
            if (index % perRow === 0) {
                row = new St.BoxLayout({style_class: 'qa-actions-row'});
                buttons.add_child(row);
            }
            row.add_child(button);
        });
        box.add_child(buttons);
        this._add(box);
        this._text = null;
    }

    resolvePermission(id, state) {
        this._showPermission(id, state);
    }

    _showPermission(id, state) {
        const row = this._permissions.get(id);
        if (!row)
            return;
        row.title.text = {
            pending: `Claude wants to use ${row.tool}`,
            allowed: `Allowed: ${row.tool}`,
            denied: `Denied: ${row.tool}`,
            expired: `${row.tool}: no answer was given`,
        }[state] ?? row.tool;
        if (state !== 'pending')
            row.buttons.destroy();
    }

    /** Marks a tool call as finished (or failed) and adds its output to the details. */
    finishTool(id, isError, output = []) {
        const tool = this._tools.get(id);
        if (!tool)
            return;
        tool.dot.add_style_class_name(isError ? 'qa-tool-error' : 'qa-tool-done');
        this._fillTool(tool, output);
    }

    /** Shows a pulsing status line at the bottom, or hides it with null. */
    setStatus(text) {
        if (text === null) {
            if (this._status.visible) {
                this._status.remove_all_transitions();
                this._status.opacity = 255;
                this._status.visible = false;
            }
            return;
        }
        this._status.text = `${text}…`;
        if (this._status.visible)
            return;
        this._status.visible = true;
        this._status.ease({
            opacity: 90,
            duration: 900,
            mode: Clutter.AnimationMode.EASE_IN_OUT_SINE,
            repeatCount: -1,
            autoReverse: true,
        });
    }

    /** kind: 'info' or 'error' */
    addNotice(text, kind) {
        this._add(wrappedLabel(text, `qa-notice qa-notice-${kind}`));
        this._text = null;
    }

    /**
     * Ends Claude's turn: hides the status and adds a row with a copy button
     * for its reply and the request's token usage (see usageFromResult).
     */
    endTurn(usage = null) {
        this.setStatus(null);
        const text = this._turnText.map(t => t.raw.trim()).filter(Boolean).join('\n\n');
        const row = new St.BoxLayout({style_class: 'qa-turn-footer'});
        if (text) {
            const copy = new St.Button({
                style_class: 'qa-icon-button qa-copy',
                child: new St.Icon({icon_name: 'edit-copy-symbolic', icon_size: 14}),
                accessible_name: 'Copy reply',
                can_focus: true,
            });
            setTooltip(copy, 'Copy this reply (as Markdown)');
            copy.connect('clicked', () => {
                St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, text);
                copy.child.icon_name = 'object-select-symbolic';
            });
            row.add_child(copy);
        }
        if (usage?.inputTokens) {
            const label = new St.Label({
                text: formatTurnUsage(usage), style_class: 'qa-usage', y_align: Clutter.ActorAlign.CENTER,
            });
            setTooltip(label, 'Tokens for this request: input sent to the model (and how much came from the ' +
                'prompt cache, which is cheaper and faster) and output it wrote. /status shows the chat\'s totals.');
            row.add_child(label);
        }
        if (row.get_n_children() > 0)
            this._add(row);
        else
            row.destroy();
        this._turnText = [];
        this._text = null;
    }

    _add(actor) {
        if (this._empty) {
            this._empty.destroy();
            this._empty = null;
        }
        this._box.insert_child_below(actor, this._status);
    }

    // Re-renders a reply while it streams, updating only the labels whose
    // content changed, unless a new block (such as a code fence) has started.
    _renderText(text) {
        const blocks = parseMarkdown(text.raw);
        const kids = text.actor.get_children();
        const sameShape = kids.length === blocks.length &&
            blocks.every((b, i) => text.types[i] === b.type);
        if (!sameShape) {
            text.actor.destroy_all_children();
            text.types = blocks.map(b => b.type);
            text.shown = [];
            text.labels = blocks.map(b => {
                if (b.type !== 'code') {
                    const label = wrappedLabel('', 'qa-text');
                    text.actor.add_child(label);
                    return label;
                }
                // Code (and tables) get a button that copies exactly what is shown.
                const label = wrappedLabel('', 'qa-code');
                const block = new St.BoxLayout({style_class: 'qa-code-block', x_expand: true});
                block.add_child(label);
                const copy = new St.Button({
                    style_class: 'qa-icon-button qa-copy',
                    child: new St.Icon({icon_name: 'edit-copy-symbolic', icon_size: 12}),
                    accessible_name: 'Copy code',
                    y_align: Clutter.ActorAlign.START,
                    can_focus: true,
                });
                setTooltip(copy, 'Copy this block');
                copy.connect('clicked', () => {
                    St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, label.text);
                    copy.child.icon_name = 'object-select-symbolic';
                });
                block.add_child(copy);
                text.actor.add_child(block);
                return label;
            });
        }
        text.labels.forEach((label, i) => {
            const b = blocks[i];
            const content = b.type === 'code' ? b.text : b.markup;
            if (text.shown[i] === content)
                return;
            text.shown[i] = content;
            if (b.type === 'code')
                label.text = content;
            else
                label.clutter_text.set_markup(content);
        });
    }
}

// One line of a tool's details: a command, a removed or added line, or output.
function codeLine({kind, text}) {
    const mark = {add: '+ ', del: '- '}[kind] ?? '';
    const label = wrappedLabel(`${mark}${text}`, `qa-code-line qa-line-${kind}`);
    return label;
}
