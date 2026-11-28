// The scrolling conversation: user messages, Claude's replies (rendered
// Markdown), tool-call rows and status lines, laid out like the Claude Code
// panel in VS Code.
import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {parseMarkdown} from './markdown.js';

const EMPTY_TEXT = 'Ask a question or give Claude a task.\n' +
    'It can read files and run commands such as git, gh and docker in the working folder.';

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

    clear() {
        this._box.destroy_all_children();
        this._tools = new Map();
        this._text = null;
        this._turnText = [];
        this._atBottom = true;

        // Kept as the last child; everything else is inserted above it.
        this._status = new St.Label({style_class: 'qa-status', visible: false});
        this._box.add_child(this._status);

        this._empty = wrappedLabel(EMPTY_TEXT, 'qa-empty');
        this._box.insert_child_below(this._empty, this._status);
    }

    addUser(text) {
        this._atBottom = true;
        const bubble = new St.Bin({style_class: 'qa-user', x_expand: true, child: wrappedLabel(text)});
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
            this._text = {raw: '', actor, types: []};
            this._turnText.push(this._text);
            this._add(actor);
        }
        this._text.raw += chunk;
        this._renderText(this._text);
        this.setStatus(null);
    }

    addTool({id, name, detail}) {
        const row = new St.BoxLayout({style_class: 'qa-tool', x_expand: true});
        const dot = new St.Label({text: '●', style_class: 'qa-tool-dot', y_align: Clutter.ActorAlign.CENTER});
        row.add_child(dot);
        row.add_child(new St.Label({text: name, style_class: 'qa-tool-name', y_align: Clutter.ActorAlign.CENTER}));
        if (detail) {
            const label = new St.Label({
                text: detail, style_class: 'qa-tool-detail', x_expand: true, y_align: Clutter.ActorAlign.CENTER,
            });
            label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            row.add_child(label);
        }
        this._tools.set(id, dot);
        this._add(row);
        this._text = null;
        this.setStatus('Working');
    }

    finishTool(id, isError) {
        const dot = this._tools.get(id);
        if (dot)
            dot.add_style_class_name(isError ? 'qa-tool-error' : 'qa-tool-done');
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

    /** Ends Claude's turn: hides the status and adds a copy button for its reply. */
    endTurn() {
        this.setStatus(null);
        const text = this._turnText.map(t => t.raw.trim()).filter(Boolean).join('\n\n');
        if (text) {
            const copy = new St.Button({
                style_class: 'qa-icon-button qa-copy',
                child: new St.Icon({icon_name: 'edit-copy-symbolic', icon_size: 14}),
                accessible_name: 'Copy reply',
                can_focus: true,
                x_align: Clutter.ActorAlign.START,
            });
            copy.connect('clicked', () => {
                St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, text);
                copy.child.icon_name = 'object-select-symbolic';
            });
            this._add(copy);
        }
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

    // Re-renders a reply while it streams, updating labels in place unless a
    // new block (such as a code fence) has started.
    _renderText(text) {
        const blocks = parseMarkdown(text.raw);
        const kids = text.actor.get_children();
        const sameShape = kids.length === blocks.length &&
            blocks.every((b, i) => text.types[i] === b.type);
        if (!sameShape) {
            text.actor.destroy_all_children();
            text.types = blocks.map(b => b.type);
            for (const b of blocks) {
                const label = wrappedLabel('', b.type === 'code' ? 'qa-code' : 'qa-text');
                text.actor.add_child(label);
            }
        }
        text.actor.get_children().forEach((label, i) => {
            const b = blocks[i];
            if (b.type === 'code')
                label.text = b.text;
            else
                label.clutter_text.set_markup(b.markup);
        });
    }
}

function wrappedLabel(text, styleClass = '') {
    const label = new St.Label({text, style_class: styleClass, x_expand: true});
    label.clutter_text.line_wrap = true;
    label.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
    label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
    return label;
}
