// The message box, like the VS Code panel's: attachment chips, a growing multi-line text area with
// "/" and "@" suggestions above it, and a toolbar with attach, screenshot, mode, model, effort, quick
// mode, the context gauge and send.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {PromptRecall, recentPrompts} from '../../chat/promptRecall.js';
import {MODE_CYCLE, PERMISSION_MODES} from '../../choices.js';
import {FileIndex, suggest} from '../../commands/completions.js';
import {formatContext} from '../format.js';
import {SuggestionList} from '../views/suggestionList.js';
import {blinkCaret, clipboardKeys, contextMenu, tripleClickSelects} from '../widgets/textEditing.js';
import {setTooltip} from '../widgets/tooltip.js';
import {chipButton, iconButton} from '../widgets/widgets.js';
import {AttachmentTray} from './attachmentTray.js';

export class Composer {
    /**
     * `getChat()` is the chat the box writes to and `getCwd()` its folder (for @ suggestions).
     * `onSubmit()` runs on Enter or Send, `onCycleMode()` on the mode chip. `store` gives the
     * messages to recall and Claude Code's commands; `host` and `icons` are as in ChatPanel.
     * The suggestions go above the box: put `suggestionsActor` just before `actor`.
     */
    constructor({settings, store, host, icons, getChat, getCwd, onSubmit, onCycleMode}) {
        this._settings = settings;
        this._store = store;
        this._icons = icons;
        this._getChat = getChat;
        this._getCwd = getCwd;
        this._onSubmit = onSubmit;
        this._mode = '';
        this._files = new FileIndex();
        this._suggestRequest = 0;
        this._suggestIdleId = 0;
        this._recall = new PromptRecall();
        this._recalling = false; // the box's text is being set by Up/Down
        this._sendPulsing = false;
        this._destroyed = false;

        this._suggestions = new SuggestionList((item, viaEnter) => this._acceptSuggestion(item, viaEnter));
        this.suggestionsActor = this._suggestions.actor;

        const inputBox = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'qa-input'});
        this.actor = inputBox;
        this._attachments = new AttachmentTray({
            host,
            onChange: () => this._updateSend(),
            onRemove: () => this.focus(),
        });
        inputBox.add_child(this._attachments.actor);
        inputBox.add_child(this._buildEntry(inputBox));
        inputBox.add_child(this._buildToolbar(onCycleMode));
    }

    /** The text typed. */
    get text() {
        return this._entry.get_text();
    }

    /** Replaces the text, with the cursor at its end. */
    setText(text) {
        this._entry.set_text(text);
        this._entry.clutter_text.set_cursor_position(-1);
    }

    /** The attachments of the message being written. */
    get attachments() {
        return this._attachments.list;
    }

    clearAttachments() {
        this._attachments.clear();
    }

    /** Attaches `text` (a selection or the clipboard) as `label`. */
    attachText(text, label) {
        this._attachments.addText(text, label);
    }

    hideSuggestions() {
        this._suggestions.hide();
    }

    /** Puts the cursor in the box. */
    focus() {
        this._entry.grab_key_focus();
    }

    /** Puts "/name " in the box, so the suggestions list its choices. */
    openCommand(name) {
        this.setText(`/${name} `);
        this.focus();
    }

    /**
     * Brings the toolbar up to date: the permission `mode` and the chips' labels (`modeLabel`, `model`,
     * `effort`), whether Quick shows, the context gauge and Send.
     */
    update({mode, modeLabel, model, effort, quickVisible}) {
        const chat = this._getChat();
        this._mode = mode;
        this._modeButton.label = modeLabel;
        this._modelButton.label = model;
        this._effortButton.label = effort;
        this._quickButton.visible = quickVisible;
        // Claude Code compacts on its own near the limit; highlight when it's close.
        this._contextLabel.text = formatContext(chat.context, {short: true});
        const full = chat.context?.window ? chat.context.tokens / chat.context.window : 0;
        if (full >= 0.8)
            this._contextLabel.add_style_class_name('qa-context-high');
        else
            this._contextLabel.remove_style_class_name('qa-context-high');
        this._updateSend();
    }

    destroy() {
        this._destroyed = true;
        if (this._suggestIdleId)
            GLib.source_remove(this._suggestIdleId);
        this._suggestIdleId = 0;
        this._attachments.destroy();
    }

    // The text area, which grows with its text up to a limit, then scrolls.
    _buildEntry(inputBox) {
        this._entry = new St.Entry({
            hint_text: 'Ask Claude anything…  / for commands, @ for files',
            style_class: 'qa-entry',
            can_focus: true,
            x_expand: true,
        });
        const text = this._entry.clutter_text;
        text.single_line_mode = false;
        blinkCaret(text);
        text.activatable = false;
        text.line_wrap = true;
        text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        text.connect('key-press-event', (_actor, event) => this._onKeyPress(event));
        // After the handler above, so a paste of an image or file is tried first.
        clipboardKeys(text);
        contextMenu(text);
        tripleClickSelects(text);
        // The cursor has not always moved yet when text-changed fires.
        text.connect('text-changed', () => {
            this._updateSend();
            if (!this._recalling)
                this._recall.reset();
            this._suggestIdleId ||= GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._suggestIdleId = 0;
                this._updateSuggestions();
                return GLib.SOURCE_REMOVE;
            });
        });
        // Highlight the whole box while the text area has focus.
        text.connect('key-focus-in', () => inputBox.add_style_pseudo_class('focus'));
        text.connect('key-focus-out', () => inputBox.remove_style_pseudo_class('focus'));

        const entryBox = new St.BoxLayout({x_expand: true});
        entryBox.add_child(this._entry);
        this._entryScroll = new St.ScrollView({
            style_class: 'qa-entry-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            x_expand: true,
        });
        this._entryScroll.set_child(entryBox);
        text.connect('cursor-changed', () => this._keepCursorVisible());
        return this._entryScroll;
    }

    _buildToolbar(onCycleMode) {
        const toolbar = new St.BoxLayout({style_class: 'qa-toolbar'});
        toolbar.add_child(iconButton('mail-attachment-symbolic', 'Attach files', () => this._attachments.pick(), '',
            'Attach files or images. Ctrl+V in the message box pastes a screenshot or files copied in Files. ' +
            'Small images are sent with the message; other files are passed by path.'));
        toolbar.add_child(iconButton('camera-photo-symbolic', 'Take a screenshot', () => this._attachments.screenshot(), '',
            'Take a screenshot to attach: this popup hides, the GNOME screenshot tool opens, and the ' +
            'picture you capture is added to your message. It is also saved in Pictures/Screenshots, ' +
            'like any GNOME screenshot.'));
        this._modeButton = chipButton('Permission mode', onCycleMode, () => {
            const description = PERMISSION_MODES.find(([v]) => v === this._mode)?.[1] ?? this._mode;
            return `Permission mode for this chat. ${description}.\nWhen the mode doesn't allow an action by ` +
                'itself, Claude asks you here and waits (outside Quick mode). Click to switch: ' +
                `${MODE_CYCLE.map(([, label]) => label).join(' → ')}. The default for new chats is in Settings.`;
        });
        toolbar.add_child(this._modeButton);
        this._modelButton = chipButton('Model', () => this.openCommand('model'), () =>
            `Model for this chat: ${this._modelButton.label}. Click to choose another (or type /model). ` +
            '"Default model" follows your Claude Code settings. The default for new chats is in Settings.');
        toolbar.add_child(this._modelButton);
        this._effortButton = chipButton('Effort', () => this.openCommand('effort'), () =>
            `${this._effortButton.label}: how much Claude thinks before answering. Higher is more ` +
            'thorough, but slower and uses more of your plan limits. Click to choose (or type /effort). ' +
            'It applies to this chat; the default for new chats is in Settings.');
        toolbar.add_child(this._effortButton);
        // Quick mode: no tools, much smaller requests (see ClaudeClient.ask). A chat without a folder
        // always runs without tools, and a review needs them, so it is hidden for both (see update).
        this._quickButton = new St.Button({
            label: 'Quick', style_class: 'qa-chip qa-quick', toggle_mode: true, can_focus: true,
            accessible_name: 'Quick mode: answer without tools',
        });
        this._settings.bind('quick-mode', this._quickButton, 'checked', Gio.SettingsBindFlags.DEFAULT);
        setTooltip(this._quickButton, () =>
            `Quick mode (${this._quickButton.checked ? 'on' : 'off'}): answer without Claude Code's tools, ` +
            'MCP servers and skills. Requests are about 15x smaller (~4k instead of ~64k input tokens), so ' +
            'they are faster and use less of your limits, but Claude can\'t read files or run commands. ' +
            'Small text files you attach are sent inline.');
        toolbar.add_child(this._quickButton);
        // How full the current chat's context window is.
        this._contextLabel = new St.Label({
            style_class: 'qa-context', x_expand: true, x_align: Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._contextLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        setTooltip(this._contextLabel, () => {
            const {context} = this._getChat();
            return context
                ? `Context: ${formatContext(context)}. This is how much of the model's ` +
                  'context window this chat fills. Claude Code compacts the conversation automatically when it ' +
                  'is nearly full; /compact does it now, /context shows what it holds.'
                : '';
        });
        toolbar.add_child(this._contextLabel);
        this._sendButton = iconButton('go-up-symbolic', 'Send', () => {
            const chat = this._getChat();
            if (chat.running)
                chat.stop();
            else
                this._onSubmit();
        }, 'qa-send', () => this._getChat().running
            ? 'Stop Claude. The reply so far is kept. Press Enter to queue the message you typed instead: ' +
              'it is sent when Claude has finished.'
            : this._canSend()
                ? 'Send (Enter). Shift+Enter starts a new line.'
                : 'Type a message or attach something to send it (Enter). Shift+Enter starts a new line.');
        this._sendButton.child.icon_size = 18;
        toolbar.add_child(this._sendButton);
        return toolbar;
    }

    _onKeyPress(event) {
        const text = this._entry.clutter_text;
        const key = event.get_key_symbol();
        const state = event.get_state();
        const shift = (state & Clutter.ModifierType.SHIFT_MASK) !== 0;
        const ctrl = (state & Clutter.ModifierType.CONTROL_MASK) !== 0;
        const isEnter = key === Clutter.KEY_Return || key === Clutter.KEY_KP_Enter;
        if (this._suggestions.visible) {
            if (key === Clutter.KEY_Up || key === Clutter.KEY_Down) {
                this._suggestions.move(key === Clutter.KEY_Up ? -1 : 1);
                return Clutter.EVENT_STOP;
            }
            if (key === Clutter.KEY_Tab || (isEnter && !shift)) {
                this._suggestions.accept(isEnter);
                return Clutter.EVENT_STOP;
            }
            if (key === Clutter.KEY_Escape) {
                this._suggestions.hide();
                return Clutter.EVENT_STOP;
            }
        }
        if ((key === Clutter.KEY_Up || key === Clutter.KEY_Down) && !shift && !ctrl &&
            this._recallPrompt(key === Clutter.KEY_Up ? -1 : 1))
            return Clutter.EVENT_STOP;
        if (isEnter && shift) {
            text.delete_selection();
            text.insert_unichar('\n'.charCodeAt(0));
            return Clutter.EVENT_STOP;
        }
        if (isEnter) {
            this._onSubmit();
            return Clutter.EVENT_STOP;
        }
        if (ctrl && (key === Clutter.KEY_v || key === Clutter.KEY_V) && this._attachments.paste())
            return Clutter.EVENT_STOP;
        return Clutter.EVENT_PROPAGATE;
    }

    // Where the cursor is, as an index into the text (Clutter gives -1 at the end).
    _cursor() {
        const cursor = this._entry.clutter_text.get_cursor_position();
        return cursor < 0 ? this.text.length : cursor;
    }

    // Scrolls the text area so the line with the cursor is visible.
    _keepCursorVisible() {
        const text = this._entry.clutter_text;
        const [ok, , y, lineHeight] = text.position_to_coords(text.cursor_position);
        if (!ok)
            return;
        const adj = this._entryScroll.vadjustment;
        const top = y + text.y;
        if (top < adj.value)
            adj.value = top;
        else if (top + lineHeight > adj.value + adj.page_size)
            adj.value = top + lineHeight - adj.page_size;
    }

    async _updateSuggestions() {
        const request = ++this._suggestRequest;
        const items = await suggest(this.text.slice(0, this._cursor()), {
            cwd: this._getCwd(),
            cliCommands: this._store.cliCommands ?? {},
            files: this._files,
        });
        if (request === this._suggestRequest && !this._destroyed)
            this._suggestions.show(items);
    }

    _acceptSuggestion(item, viaEnter) {
        const text = this.text;
        const end = this._cursor();
        // A path with spaces can't be an @mention, so attach it instead.
        const attach = item.path?.includes(' ');
        const insert = attach ? '' : item.text;
        this._entry.set_text(text.slice(0, item.start) + insert + text.slice(end));
        this._entry.clutter_text.set_cursor_position(item.start + insert.length);
        this._suggestions.hide();
        if (attach) {
            this._attachments.addPaths([GLib.build_filenamev([this._getCwd(), item.path])]).catch(e =>
                Main.notifyError('Claude Dock', `Could not attach files: ${e.message}`));
        }
        if (viaEnter && item.submit)
            this._onSubmit();
    }

    // Up/Down in the message box: earlier messages, like a shell's history. Only
    // when the cursor is on the first (Up) or last (Down) line, so editing a
    // long message with the arrow keys still works. Returns false to leave the key alone.
    _recallPrompt(direction) {
        const text = this.text;
        const at = this._cursor();
        if (text.slice(...direction < 0 ? [0, at] : [at]).includes('\n'))
            return false;
        const shown = this._recall.step(direction, text, recentPrompts(this._store.chats));
        if (shown === null)
            return false;
        this._recalling = true;
        this.setText(shown);
        this._recalling = false;
        return true;
    }

    // Something to send: text or an attachment.
    _canSend() {
        return this.text.trim() !== '' || this.attachments.length > 0;
    }

    // The send button: dimmed with nothing to send, accent when ready, and a
    // pulsing stop button while Claude works.
    _updateSend() {
        const running = this._getChat()?.running ?? false;
        const button = this._sendButton;
        button.child.gicon = running ? this._icons.stop : this._icons.send;
        button.accessible_name = running ? 'Stop' : 'Send';
        if (running)
            button.add_style_pseudo_class('running');
        else
            button.remove_style_pseudo_class('running');
        // Faded with nothing to send (St's CSS has no opacity, so it is set here).
        button.opacity = running || this._canSend() ? 255 : 102;
        if (running && !this._sendPulsing) {
            this._sendPulsing = true;
            button.child.ease({
                opacity: 120, duration: 900, mode: Clutter.AnimationMode.EASE_IN_OUT_SINE,
                repeatCount: -1, autoReverse: true,
            });
        } else if (!running && this._sendPulsing) {
            this._sendPulsing = false;
            button.child.remove_all_transitions();
            button.child.opacity = 255;
        }
    }
}
