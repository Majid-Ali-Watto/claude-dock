import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gio from 'gi://Gio';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {ClaudeClient} from './claudeClient.js';

// Added to Claude Code's own system prompt, which it still needs for tool use.
const APPEND_SYSTEM_PROMPT =
    'This request comes from a small desktop popup, and only your text replies are shown there. ' +
    'Keep the final reply short: a few sentences or a brief list. ' +
    'Write plain text without Markdown headings or tables, since the popup does not render Markdown.';

const QuickAskIndicator = GObject.registerClass(
class QuickAskIndicator extends PanelMenu.Button {
    _init(settings, openPreferences) {
        super._init(0.0, 'Claude Quick Ask');
        this._settings = settings;
        this._openPreferences = openPreferences;
        this._client = new ClaudeClient();
        this._cancellable = null;
        this._focusIdleId = 0;

        this.add_child(new St.Icon({
            icon_name: 'dialog-question-symbolic',
            style_class: 'system-status-icon',
        }));

        const box = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'quick-ask-box',
            x_expand: true,
        });

        this._entry = new St.Entry({
            hint_text: 'Ask Claude or give it a task… (Enter to send)',
            can_focus: true,
            x_expand: true,
        });
        this._entry.clutter_text.connect('activate', () => this._ask());
        box.add_child(this._entry);

        this._status = new St.Label({style_class: 'quick-ask-status', visible: false});
        box.add_child(this._status);

        this._answer = new St.Label({x_expand: true});
        this._answer.clutter_text.line_wrap = true;
        this._answer.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        this._answer.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        const answerBox = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL});
        answerBox.add_child(this._answer);
        const scroll = new St.ScrollView({
            style_class: 'quick-ask-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            x_expand: true,
        });
        scroll.set_child(answerBox);
        box.add_child(scroll);

        const buttons = new St.BoxLayout({style_class: 'quick-ask-buttons'});
        const copyButton = new St.Button({label: 'Copy answer', style_class: 'button', can_focus: true});
        copyButton.connect('clicked', () => {
            St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, this._answer.text);
        });
        const settingsButton = new St.Button({label: 'Settings', style_class: 'button', can_focus: true});
        settingsButton.connect('clicked', () => {
            this.menu.close();
            this._openPreferences();
        });
        this._stopButton = new St.Button({label: 'Stop', style_class: 'button', can_focus: true, visible: false});
        this._stopButton.connect('clicked', () => this._cancellable?.cancel());
        buttons.add_child(copyButton);
        buttons.add_child(this._stopButton);
        buttons.add_child(settingsButton);
        box.add_child(buttons);

        const item = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        item.add_child(box);
        this.menu.addMenuItem(item);

        // Put the cursor in the text box whenever the popup opens.
        this.menu.connect('open-state-changed', (_menu, open) => {
            if (!open || this._focusIdleId)
                return;
            this._focusIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._focusIdleId = 0;
                this._entry.grab_key_focus();
                return GLib.SOURCE_REMOVE;
            });
        });
    }

    async _ask() {
        const question = this._entry.get_text().trim();
        if (!question)
            return;

        // A new question replaces any answer still streaming.
        this._cancellable?.cancel();
        const cancellable = new Gio.Cancellable();
        this._cancellable = cancellable;

        this._answer.text = '';
        this._setStatus('Thinking…');
        this._stopButton.visible = true;

        try {
            const {stopReason, denied} = await this._client.ask({
                model: this._settings.get_string('model'),
                effort: this._settings.get_string('effort'),
                permissionMode: this._settings.get_string('permission-mode'),
                workingDirectory: this._settings.get_string('working-directory'),
                appendSystemPrompt: APPEND_SYSTEM_PROMPT,
                prompt: question,
                cancellable,
                onText: text => {
                    if (this._status.visible)
                        this._setStatus('');
                    this._answer.text += text;
                },
                onActivity: text => this._setStatus(`${text}…`),
            });

            if (denied.length > 0)
                this._setStatus(`Blocked by the permission mode: ${denied.join(', ')}. Change it in Settings if needed.`);
            else if (stopReason === 'refusal')
                this._setStatus('Claude declined to answer this.');
            else if (stopReason === 'max_tokens')
                this._setStatus('The answer was cut off at the length limit.');
            else
                this._setStatus('');
        } catch (e) {
            if (e instanceof GLib.Error && e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
                if (this._cancellable === cancellable)
                    this._setStatus('Stopped.');
                return;
            }
            console.error(`Claude Quick Ask: ${e.message}`);
            this._setStatus(`Error: ${e.message}`);
        } finally {
            if (this._cancellable === cancellable) {
                this._cancellable = null;
                this._stopButton.visible = false;
            }
        }
    }

    _setStatus(text) {
        this._status.text = text;
        this._status.visible = text !== '';
    }

    destroy() {
        this._cancellable?.cancel();
        this._cancellable = null;
        if (this._focusIdleId) {
            GLib.source_remove(this._focusIdleId);
            this._focusIdleId = 0;
        }
        this._client.destroy();
        this._client = null;
        super.destroy();
    }
});

export default class ClaudeQuickAskExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._indicator = new QuickAskIndicator(this._settings, () => this.openPreferences());
        Main.panel.addToStatusArea(this.uuid, this._indicator);

        Main.wm.addKeybinding('toggle-shortcut', this._settings,
            Meta.KeyBindingFlags.NONE,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW,
            () => this._indicator.menu.toggle());
    }

    disable() {
        Main.wm.removeKeybinding('toggle-shortcut');
        this._indicator?.destroy();
        this._indicator = null;
        this._settings = null;
    }
}
