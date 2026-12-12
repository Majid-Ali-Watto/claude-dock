// The scrolling conversation: user messages, Claude's replies (rendered
// Markdown), tool-call rows and status lines, laid out like the Claude Code
// panel in VS Code.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {formatTurnUsage} from '../format.js';
import {highlightMentions, parseMarkdown} from '../markdown.js';
import {setTooltip} from '../widgets/tooltip.js';
import {attachmentChip, chipButton, ChipRow, copyIconButton, iconButton, laterAdd, laterRemove, setEnabled, wrappedLabel} from '../widgets/widgets.js';

// A command or output longer than this scrolls inside its block (see `codeBlock`).
const SCROLL_LINES = 8;
const SCROLL_CHARS = 600;
// Each render parses the whole reply again, so a long one is re-rendered at most every RENDER_SLOW_MS.
const LONG_REPLY_CHARS = 20000;
const RENDER_SLOW_MS = 100;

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
            // Scrolls with the wheel and touch as usual, without drawing a bar.
            vscrollbar_policy: St.PolicyType.EXTERNAL,
            x_expand: true,
            y_expand: true,
        });
        this.actor.set_child(this._box);

        // Replies are re-rendered at most once per frame while they stream (less often when long).
        this._dirty = new Set();
        this._laterId = 0;
        this._renderTimeoutId = 0;
        this.actor.connect('destroy', () => {
            if (this._laterId)
                laterRemove(this._laterId);
            if (this._renderTimeoutId)
                GLib.source_remove(this._renderTimeoutId);
            this._laterId = this._renderTimeoutId = 0;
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

    /** At the top of a long chat: `hidden` earlier items are not built; `onShow` builds the whole chat. */
    addEarlier(hidden, onShow) {
        const row = new St.BoxLayout({x_align: Clutter.ActorAlign.CENTER, style_class: 'qa-actions-row'});
        const button = chipButton('Show earlier messages', onShow, `This is a long chat: the ${hidden} earliest ` +
            'entries (messages, tool calls, notes) are not shown, so it opens quickly. Show them all.');
        button.label = 'Show earlier messages';
        row.add_child(button);
        this._box.insert_child_at_index(row, 0);
    }

    clear() {
        this._box.destroy_all_children();
        this._dirty.clear();
        this._tools = new Map();
        this._permissions = new Map();
        this._text = null;
        this._turnText = [];
        this._atBottom = true;
        this._lineOpen = false; // the timeline's line is running down the left (see `_add`)

        // Kept as the last children; everything else is inserted above them.
        this._queued = wrappedLabel('', 'qa-queued');
        this._queued.visible = false;
        this._box.add_child(this._queued);
        this._status = new St.Label({style_class: 'qa-status', visible: false});
        this._box.add_child(this._status);

        this._empty = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'qa-welcome', x_expand: true});
        if (this._welcome)
            this._fillWelcome();
        this._box.insert_child_below(this._empty, this._queued);
    }

    /** `actions` ({fork, rewind}) adds a Fork and a Rewind button to the message; they brighten on hover. */
    addUser(text, attachments = [], actions = null) {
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
        if (actions) {
            // Beside the text, so they add no height to the message.
            const row = new St.BoxLayout({x_expand: true});
            content.x_expand = true;
            bubble.child = row;
            row.add_child(content);
            const buttons = new St.BoxLayout({style_class: 'qa-user-actions', y_align: Clutter.ActorAlign.START});
            buttons.add_child(iconButton('edit-copy-symbolic', 'Fork from here', actions.fork, 'qa-user-action',
                'Fork: a new chat with the conversation up to this message and Claude\'s answer to it, to try ' +
                'another direction. This chat and your files stay as they are.'));
            buttons.add_child(iconButton('edit-undo-symbolic', 'Rewind to here', actions.rewind, 'qa-user-action',
                'Rewind: go back to before this message. It and everything after it leave this chat, and the ' +
                'message goes back in the box to change and send again. Claude Code keeps the longer conversation ' +
                'as a session of its own (under "From Claude Code" in the chat list). Your files stay as they are.'));
            buttons.add_child(iconButton('document-revert-symbolic', 'Fork and rewind to here', actions.forkRewind, 'qa-user-action',
                'Fork and rewind: a new chat like Fork, and your files go back to how they were after Claude ' +
                'answered this message (Claude Code restores what it changed with its edit tools). Asks first. ' +
                'This chat stays as it is.'));
            for (const button of buttons.get_children())
                button.child.icon_size = 13;
            row.add_child(buttons);
            // Dim until the pointer is over the message, so they don't compete with it.
            buttons.opacity = 90;
            bubble.reactive = true;
            bubble.track_hover = true;
            bubble.connect('notify::hover', () => {
                buttons.opacity = bubble.hover ? 255 : 90;
            });
        }
        this._add(bubble, {kind: 'user'});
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
            this._add(actor, {dot: new St.Label({text: '●', style_class: 'qa-tool-dot qa-text-dot'})});
        }
        this._text.raw += chunk;
        this._dirty.add(this._text);
        this._scheduleRender(this._text.raw.length > LONG_REPLY_CHARS);
        this.setStatus(null);
    }

    _scheduleRender(slow) {
        if (this._laterId || this._renderTimeoutId)
            return;
        const render = () => {
            this._laterId = this._renderTimeoutId = 0;
            for (const text of this._dirty)
                this._renderText(text);
            this._dirty.clear();
            return GLib.SOURCE_REMOVE;
        };
        if (slow)
            this._renderTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, RENDER_SLOW_MS, render);
        else
            this._laterId = laterAdd(render);
    }

    // Claude Code panel style: one line per tool call (dot, name, summary); when there is more to see
    // (the command, the lines an edit changes, the output) a click on the line opens it.
    addTool({id, name, detail, body = [], command = '', todos = null, result = [], output = ''}) {
        const box = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'qa-tool-box', x_expand: true});
        const row = new St.BoxLayout({style_class: 'qa-tool', x_expand: true});
        const chevron = new St.Icon({icon_name: 'pan-end-symbolic', icon_size: 12, style_class: 'qa-tool-chevron',
            y_align: Clutter.ActorAlign.CENTER});
        const dot = new St.Label({text: '●', style_class: 'qa-tool-dot', y_align: Clutter.ActorAlign.CENTER});
        row.add_child(chevron);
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

        const details = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'qa-tool-sections', x_expand: true});
        details.hide();
        box.add_child(details);
        const tool = {dot, details, chevron, body, command, lines: []};
        header.connect('clicked', () => {
            if (tool.lines.length === 0)
                return;
            this._showDetails(tool, !details.visible);
        });
        this._tools.set(id, tool);
        this._fillTool(tool, result, output);
        // A Bash call shows its command and output right away, as the Claude Code panel does; the row still hides them.
        if (command)
            this._showDetails(tool, true);

        if (todos) {
            const list = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'qa-todos', x_expand: true});
            for (const {text, status} of todos) {
                const mark = {completed: '☑', in_progress: '▶'}[status] ?? '☐';
                list.add_child(wrappedLabel(`${mark}  ${text}`, `qa-todo qa-todo-${status}`));
            }
            box.add_child(list);
        }
        this._add(box, {dot});
        this._text = null;
        this.setStatus('Working');
    }

    _showDetails(tool, visible) {
        if (visible && tool.stale)
            this._buildDetails(tool);
        tool.details.visible = visible;
        tool.chevron.icon_name = visible ? 'pan-down-symbolic' : 'pan-end-symbolic';
    }

    // Records the tool's output. The details are built when they are first shown: a long chat has many
    // tools, most never opened, and each would otherwise be built twice (when called and when finished).
    _fillTool(tool, result, output = '') {
        Object.assign(tool, {lines: [...tool.body, ...result], result, output, stale: true});
        if (tool.details.visible)
            this._buildDetails(tool);
        // Only something that can be opened shows the arrow.
        tool.chevron.opacity = tool.lines.length > 0 ? 255 : 0;
    }

    // The tool's details: its own lines (the command, the change), then its output, each on its own
    // background with a line between them. A long command or output scrolls instead of growing.
    _buildDetails(tool) {
        const {result, output} = tool;
        tool.stale = false;
        tool.details.destroy_all_children();
        const sections = [];
        if (tool.body.length > 0) {
            // A Bash command is shown whole (the saved lines are clipped); other bodies are their lines.
            sections.push(tool.command
                ? ['qa-tool-command', [sectionLabel('IN'), ...codeBlock(wrappedLabel(tool.command, 'qa-code-line qa-line-code'), tool.command,
                    'Copy this command, ready to paste into a terminal.', 'Copy command')], true]
                : ['qa-tool-command', tool.body.map(codeLine)]);
        }
        if (result.length > 0) {
            const text = output || result.map(line => line.text).join('\n');
            const kind = result.some(line => line.kind === 'error') ? 'error' : 'text';
            sections.push(['qa-tool-output', [sectionLabel('OUT'), ...codeBlock(wrappedLabel(text, `qa-code-line qa-line-${kind}`), text,
                'Copy this output.', 'Copy output')], true]);
        }
        sections.forEach(([styleClass, children, horizontal], index) => {
            const section = new St.BoxLayout({
                orientation: horizontal ? Clutter.Orientation.HORIZONTAL : Clutter.Orientation.VERTICAL,
                x_expand: true,
                style_class: `qa-tool-section ${styleClass}${sections.length === 1 ? ' qa-tool-solo' : ''}`,
            });
            children.forEach(child => section.add_child(child));
            tool.details.add_child(section);
        });
    }

    /**
     * Asks whether Claude may use a tool. With `onDecide(allow)` the row has
     * Allow and Deny buttons; without it (an answered or expired request) it
     * only shows the outcome.
     */
    addPermission({id, tool, detail, body = [], state, always = null, saved = false}, onDecide) {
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
            // All of it, scrolling when long, with its copy button.
            const row = new St.BoxLayout({x_expand: true});
            const [copyTip, copyName] = tool === 'Bash'
                ? ['Copies this command to the clipboard, ready to paste into a terminal.', 'Copy command']
                : ['Copies this to the clipboard.', 'Copy'];
            codeBlock(wrappedLabel(detail, 'qa-permission-detail'), detail, copyTip, copyName)
                .forEach(actor => row.add_child(actor));
            box.add_child(row);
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
            if (always) {
                const remember = chipButton('Always allow', () => onDecide(true, true),
                    `Allow this and don't ask again for ${always.label}. Claude Code saves the rule in ${always.where}; ` +
                    'remove it there to be asked again.');
                remember.label = 'Always allow';
                buttons.add_child(remember);
            }
            buttons.add_child(deny);
            box.add_child(buttons);
        }
        // What "Always allow" saves is on the card, not only in its tooltip: a rule can be broad. It goes with
        // the buttons once the request is answered.
        const decision = onDecide && always
            ? wrappedLabel(`Always allow saves: ${always.label} (in ${always.where})`, 'qa-permission-file') : null;
        if (decision)
            box.add_child(decision);
        setTooltip(box, `Claude Code asks before ${tool} because the permission mode doesn't allow it by ` +
            'itself. Change the mode with the chip in the toolbar.');
        this._permissions.set(id, {box, title, buttons, decision, tool});
        this._showPermission(id, state, saved);
        this._add(box);
        this._text = null;
    }

    /**
     * A note with a button for each of `actions` ({label, tooltip, run}), such as the ways to
     * sign in. Not part of the saved conversation. `run` may return a promise; a failure shows below.
     * Returns the note's actor, so the caller can remove it once it has been answered.
     */
    addActions(text, actions) {
        const box = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'qa-card qa-card-attention', x_expand: true});
        box.add_child(wrappedLabel(text, 'qa-card-title'));
        const buttons = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'qa-actions'});
        // Short labels sit side by side, three to a row; long ones, one to a row.
        const perRow = actions.every(a => a.label.length <= 22) ? 3 : 1;
        let row = null;
        const all = [];
        // One action at a time: the card's buttons are off while one runs (no second terminal, no repeated send).
        const enable = on => all.forEach(b => setEnabled(b, on));
        actions.forEach(({label, tooltip, run}, index) => {
            const button = chipButton(label, () => {
                enable(false);
                Promise.resolve().then(run)
                    .catch(e => this.addNotice(`${label} failed: ${e.message}`, 'error'))
                    .finally(() => enable(true));
            }, tooltip);
            all.push(button);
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
        return box;
    }

    resolvePermission(id, state, saved = false) {
        this._showPermission(id, state, saved);
    }

    _showPermission(id, state, saved = false) {
        const row = this._permissions.get(id);
        if (!row)
            return;
        row.title.text = {
            pending: `Claude wants to use ${row.tool}`,
            allowed: saved ? `Always allowed: ${row.tool}` : `Allowed: ${row.tool}`,
            denied: `Denied: ${row.tool}`,
            expired: `${row.tool}: no answer was given`,
        }[state] ?? row.tool;
        if (state !== 'pending') {
            row.buttons?.destroy();
            row.decision?.destroy();
            row.buttons = row.decision = null;
        }
    }

    /** Marks a tool call as finished (or failed) and adds its output to the details. */
    finishTool(id, isError, output = [], text = '') {
        const tool = this._tools.get(id);
        if (!tool)
            return;
        tool.dot.add_style_class_name(isError ? 'qa-tool-error' : 'qa-tool-done');
        this._fillTool(tool, output, text);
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

    /** Shows the messages waiting for Claude to finish (see Chat.enqueue), or nothing for an empty list. */
    setQueued(prompts) {
        this._queued.visible = prompts.length > 0;
        if (prompts.length === 0)
            return;
        const first = prompts[0].split('\n')[0].slice(0, 80);
        this._queued.text = `Queued, sent when Claude is done: “${first}”${prompts.length > 1 ? ` and ${prompts.length - 1} more` : ''}. Stop clears the queue.`;
        this._atBottom = true;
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
            const copy = copyIconButton(text, 'Copy this reply (as Markdown)', {size: 14, accessibleName: 'Copy reply'});
            copy.y_align = Clutter.ActorAlign.FILL;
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
            this._add(row, {kind: 'end'});
        else
            row.destroy();
        this._lineOpen = false;
        this._turnText = [];
        this._text = null;
    }

    // Adds an item to the transcript as a row with the timeline in its left margin: a thin line down
    // the turn, with a dot beside the items that have one (Claude's text, each tool call). `kind` is
    // 'user' (full width, starts a new turn), 'end' (the turn's footer: the line stops above it) or
    // an ordinary item, which the line runs past.
    _add(actor, {dot = null, kind = 'item'} = {}) {
        if (this._empty) {
            this._empty.destroy();
            this._empty = null;
        }
        // The gap below an item belongs to the item's own box, so the timeline's line runs through it.
        const body = new St.BoxLayout({style_class: 'qa-row-body', x_expand: true});
        actor.x_expand = true;
        body.add_child(actor);
        const row = new St.BoxLayout({x_expand: true});
        if (kind === 'user') {
            this._lineOpen = false;
        } else {
            row.add_child(this._gutter(dot, kind === 'end'));
        }
        row.add_child(body);
        this._box.insert_child_below(row, this._queued);
    }

    _gutter(dot, ends) {
        const gutter = new St.Widget({style_class: 'qa-gutter', layout_manager: new Clutter.BinLayout(), x_expand: false, y_expand: true});
        const line = !ends && (this._lineOpen || dot);
        if (line) {
            // The turn's first line starts at its first dot.
            gutter.add_child(new St.Widget({
                style_class: this._lineOpen ? 'qa-line' : 'qa-line qa-line-first',
                x_align: Clutter.ActorAlign.CENTER, x_expand: true, y_expand: true, y_align: Clutter.ActorAlign.FILL,
            }));
        }
        if (dot) {
            dot.set({x_align: Clutter.ActorAlign.CENTER, x_expand: true, y_align: Clutter.ActorAlign.START, y_expand: true});
            dot.add_style_class_name('qa-gutter-dot');
            gutter.add_child(dot);
            this._lineOpen = true;
        }
        return gutter;
    }

    // Re-renders a reply while it streams: blocks that keep their place and kind keep their actors (only
    // labels whose content changed are set again); from the first block that differs on, they are built anew.
    // A long reply with many blocks would otherwise rebuild all of them each time a new one starts.
    _renderText(text) {
        const blocks = parseMarkdown(text.raw);
        const kids = text.actor.get_children();
        let keep = 0;
        while (keep < kids.length && keep < blocks.length && text.types[keep] === blocks[keep].type)
            keep++;
        if (keep < kids.length || keep < blocks.length) {
            kids.slice(keep).forEach(kid => kid.destroy());
            text.types = blocks.map(b => b.type);
            text.shown.length = Math.min(text.shown.length, keep);
            text.labels = [...text.labels.slice(0, keep), ...blocks.slice(keep).map(b => {
                if (b.type === 'list') {
                    const list = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'qa-list-block', x_expand: true});
                    text.actor.add_child(list);
                    return list;
                }
                if (b.type !== 'code') {
                    const label = wrappedLabel('', 'qa-text');
                    text.actor.add_child(label);
                    return label;
                }
                // Code (and tables) get a button that copies exactly what is shown.
                const label = wrappedLabel('', 'qa-code');
                const block = new St.BoxLayout({style_class: 'qa-code-block', x_expand: true});
                block.add_child(label);
                block.add_child(copyIconButton(() => label.text, 'Copy this block', {accessibleName: 'Copy code'}));
                text.actor.add_child(block);
                return label;
            })];
        }
        text.labels.forEach((label, i) => {
            const b = blocks[i];
            const content = b.type === 'code' ? b.text : b.type === 'list' ? JSON.stringify(b.items) : b.markup;
            if (text.shown[i] === content)
                return;
            text.shown[i] = content;
            if (b.type === 'list')
                fillList(label, b.items);
            else if (b.type === 'code')
                label.text = content;
            else
                label.clutter_text.set_markup(content);
        });
    }
}

// A list: each item is a marker beside its text, so the lines of a long item start where its text
// starts (nothing under the marker), and nested items are indented.
function fillList(list, items) {
    list.destroy_all_children();
    for (const {depth, marker, markup} of items) {
        const row = new St.BoxLayout({style_class: 'qa-list-item', x_expand: true, style: `margin-left: ${depth * 18}px;`});
        row.add_child(new St.Label({text: marker, style_class: 'qa-list-marker', y_align: Clutter.ActorAlign.START}));
        const label = wrappedLabel('', 'qa-text');
        label.clutter_text.set_markup(markup);
        row.add_child(label);
        list.add_child(row);
    }
}

// A command's or output's text beside its copy button. Long text scrolls inside a block that is
// never shorter or taller than the CSS says; the scrollbar is drawn over the text, so it takes no room.
function codeBlock(label, text, copyTip, copyName) {
    const copy = copyIconButton(text, copyTip, {accessibleName: copyName});
    if (text.split('\n').length <= SCROLL_LINES && text.length <= SCROLL_CHARS)
        return [label, copy];
    const scroll = new St.ScrollView({
        style_class: 'qa-tool-scroll',
        hscrollbar_policy: St.PolicyType.NEVER,
        vscrollbar_policy: St.PolicyType.AUTOMATIC,
        overlay_scrollbars: true,
        x_expand: true,
    });
    // A ScrollView holds a scrollable container, not a bare label.
    const holder = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true});
    holder.add_child(label);
    scroll.set_child(holder);
    return [scroll, copy];
}

// "IN" or "OUT" at the start of a command's or output's section, as in the Claude Code panel.
function sectionLabel(text) {
    return new St.Label({text, style_class: 'qa-tool-label', y_align: Clutter.ActorAlign.START});
}

// One line of a tool's details: a command, a removed or added line, or output.
function codeLine({kind, text}) {
    const mark = {add: '+ ', del: '- '}[kind] ?? '';
    const label = wrappedLabel(`${mark}${text}`, `qa-code-line qa-line-${kind}`);
    return label;
}
