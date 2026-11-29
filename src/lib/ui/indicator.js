// The panel button and its popup: header, chat area, suggestions, the
// message box and its toolbar. Chats themselves live in ../chat/chat.js.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gio from 'gi://Gio';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {ClaudeClient} from '../claude/client.js';
import {PlanUsage} from '../claude/planUsage.js';
import {Chat} from '../chat/chat.js';
import {ChatHistory} from '../chat/history.js';
import {attachmentFromImageBytes, attachmentFromPath, attachmentFromText, pickFiles} from '../chat/attachments.js';
import {PromptRecall, recentPrompts} from '../chat/promptRecall.js';
import {PERMISSION_MODES, effortLabel, modelLabel} from '../choices.js';
import {formatContext, formatTokens, replyPreview} from './format.js';
import {fileType} from '../files.js';
import {COMMANDS, chatToMarkdown, findCommand, memoryFiles, openInTerminal, resolveFolder} from '../commands/catalog.js';
import {COMMAND_VALUES, FileIndex, suggest} from '../commands/completions.js';
import {ChatList} from './chatList.js';
import {FolderList} from './folderList.js';
import {findClaudeLogos} from './claudeIcon.js';
import {PlanUsageView} from './planUsageView.js';
import {SuggestionList} from './suggestionList.js';
import {ChipRow, attachmentChip, chipButton, iconButton, setTooltip} from './widgets.js';

// Added to Claude Code's own system prompt, which it still needs for tool use.
const APPEND_SYSTEM_PROMPT =
    'This request comes from a small desktop chat popup, and only your text replies are shown there. ' +
    'Keep replies short: a few sentences or a brief list. ' +
    'The popup renders only bold, inline code, fenced code blocks and bullet lists; do not use tables or links.';

// Settings behind the per-chat options (a chat's own choice wins over these).
const OPTION_SETTINGS = {model: 'model', effort: 'effort', permissionMode: 'permission-mode'};

// How long the popup waits to leave the screen before the screenshot tool starts.
const SCREENSHOT_DELAY_MS = 350;

// The order the mode button cycles through, with its label.
const MODES = [
    ['auto', 'Auto mode'],
    ['acceptEdits', 'Accept edits'],
    ['plan', 'Plan mode'],
    ['manual', 'Ask first'],
];

export const QuickAskIndicator = GObject.registerClass(
class QuickAskIndicator extends PanelMenu.Button {
    /** `path` is the extension's folder, for its icon. */
    _init({settings, openPreferences, path}) {
        super._init(0.0, 'Claude Quick Ask');
        this._settings = settings;
        this._openPreferences = openPreferences;
        this._client = new ClaudeClient();
        this._logos = null; // Claude logos, once found (see claudeIcon.js)
        this._unseenReply = false; // a chat finished while the popup was closed
        this._planTimerId = 0;
        this._history = new ChatHistory();
        this._chats = [];
        this._active = null;
        this._showingList = false;
        this._attachments = [];
        this._pastedImages = 0;
        this._cliCommands = null;
        this._files = new FileIndex();
        this._suggestRequest = 0;
        this._suggestIdleId = 0;
        this._focusIdleId = 0;
        this._recall = new PromptRecall();
        this._recalling = false; // the box's text is being set by Up/Down
        this._source = null; // notification source, created when first needed
        this._screenshotting = false;
        this._sendPulsing = false;
        this._body_name = 'chat'; // what the body shows: 'chat', 'chats' or 'folders'

        // A "-symbolic" SVG is recoloured to match the panel, like theme icons.
        const iconFile = name => Gio.icon_new_for_string(GLib.build_filenamev([path, 'icons', name]));
        this._fallbackIcon = iconFile('claude-quick-ask-symbolic.svg');
        this._sendIcons = {send: iconFile('send-symbolic.svg'), stop: iconFile('stop-symbolic.svg')};
        this._icon = new St.Icon({
            gicon: this._fallbackIcon,
            style_class: 'system-status-icon',
        });
        this.add_child(this._icon);
        findClaudeLogos().then(logos => {
            if (!this._chats)
                return; // destroyed meanwhile
            this._logos = logos;
            this._refresh();
        }).catch(e => console.warn(`Claude Quick Ask: no Claude logo: ${e.message}`));

        const box = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'qa-box',
            x_expand: true,
        });

        // Header: current chat (click for the chat list), new chat, settings.
        const header = new St.BoxLayout({style_class: 'qa-header'});
        const titleBox = new St.BoxLayout({style_class: 'qa-title-box'});
        this._titleLabel = new St.Label({style_class: 'qa-title', y_align: Clutter.ActorAlign.CENTER});
        this._titleLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._titleArrow = new St.Icon({icon_name: 'pan-down-symbolic', icon_size: 14});
        titleBox.add_child(this._titleLabel);
        titleBox.add_child(this._titleArrow);
        const titleButton = new St.Button({
            style_class: 'qa-title-button', child: titleBox, can_focus: true,
            accessible_name: 'Chats', x_expand: true, x_align: Clutter.ActorAlign.START,
        });
        titleButton.connect('clicked', () => this._showList(!this._showingList));
        setTooltip(titleButton, () => this._showingList
            ? 'Back to the current chat'
            : 'Your chats: click to switch chats, see which are still running, or delete old ones. ' +
              'The last 50 are kept across restarts.');
        header.add_child(titleButton);
        // The chat's working folder; click to choose another.
        this._folderLabel = new St.Label({style_class: 'qa-folder', y_align: Clutter.ActorAlign.CENTER});
        this._folderLabel.clutter_text.ellipsize = Pango.EllipsizeMode.START;
        const folderButton = new St.Button({
            style_class: 'qa-folder-button', child: this._folderLabel, can_focus: true,
            accessible_name: 'Working folder',
        });
        folderButton.connect('clicked', () => this._showFolders(this._body_name !== 'folders'));
        setTooltip(folderButton, () => {
            const where = this._active.empty
                ? 'Click to choose another; it applies to this new chat.'
                : 'This chat keeps the folder it started in; choosing another folder starts a new chat.';
            return `Working folder: ${this._chatCwd()}\nClaude Code runs here: it reads files and runs ` +
                `commands in this folder, and @ suggests files from it. ${where} ` +
                'The folder new chats start in is set in Settings.';
        });
        header.add_child(folderButton);
        header.add_child(iconButton('list-add-symbolic', 'New chat', () => this._onNewChat(), '',
            'New chat: starts a fresh Claude Code session. The current chat stays in the chat list.'));
        header.add_child(iconButton('emblem-system-symbolic', 'Settings', () => {
            this.menu.close();
            this._openPreferences();
        }, '', 'Settings: default model, effort, permission mode, quick mode and working folder'));
        box.add_child(header);

        // Plan usage: the 5-hour session and weekly limits, with reset times.
        this._planUsage = new PlanUsage(this._client, usage => this._planView.update(usage));
        this._planView = new PlanUsageView(() => this._planUsage.refresh());
        box.add_child(this._planView.actor);

        // Body: the active chat's conversation, the chat list, or the folder list.
        this._body = new St.BoxLayout({style_class: 'qa-body', x_expand: true, y_expand: true});
        this._list = new ChatList({
            onSelect: chat => this._switchTo(chat),
            onDelete: chat => this._delete(chat),
            onRename: (chat, title) => this._rename(chat, title),
        });
        this._folders = new FolderList({
            onSelect: path => this._useFolder(path),
            onBrowse: () => this._browseFolder(),
        });
        box.add_child(this._body);

        // "/" and "@" suggestions, shown above the message box.
        this._suggestions = new SuggestionList((item, viaEnter) => this._acceptSuggestion(item, viaEnter));
        box.add_child(this._suggestions.actor);

        // Input, like the VS Code panel: attachment chips, a growing multi-line
        // text area, then a toolbar with attach, mode, model, effort and send.
        const inputBox = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'qa-input'});
        this._chips = new ChipRow();
        this._chips.actor.visible = false;
        inputBox.add_child(this._chips.actor);

        this._entry = new St.Entry({
            hint_text: 'Ask Claude anything…  / for commands, @ for files',
            style_class: 'qa-entry',
            can_focus: true,
            x_expand: true,
        });
        const text = this._entry.clutter_text;
        text.single_line_mode = false;
        text.activatable = false;
        text.line_wrap = true;
        text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        text.connect('key-press-event', (_actor, event) => {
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
                this._ask();
                return Clutter.EVENT_STOP;
            }
            if (ctrl && (key === Clutter.KEY_v || key === Clutter.KEY_V) && this._pasteAttachments())
                return Clutter.EVENT_STOP;
            return Clutter.EVENT_PROPAGATE;
        });
        // The cursor has not always moved yet when text-changed fires.
        text.connect('text-changed', () => {
            this._updateSend();
            if (!this._recalling)
                this._recall.reset();
            if (!this._suggestIdleId) {
                this._suggestIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    this._suggestIdleId = 0;
                    this._updateSuggestions();
                    return GLib.SOURCE_REMOVE;
                });
            }
        });
        // Highlight the whole box while the text area has focus.
        text.connect('key-focus-in', () => inputBox.add_style_pseudo_class('focus'));
        text.connect('key-focus-out', () => inputBox.remove_style_pseudo_class('focus'));

        // The text area grows with its text up to a limit, then scrolls.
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
        inputBox.add_child(this._entryScroll);

        const toolbar = new St.BoxLayout({style_class: 'qa-toolbar'});
        toolbar.add_child(iconButton('mail-attachment-symbolic', 'Attach files', () => this._pickFiles(), '',
            'Attach files or images. Ctrl+V in the message box pastes a screenshot or files copied in Files. ' +
            'Small images are sent with the message; other files are passed by path.'));
        toolbar.add_child(iconButton('camera-photo-symbolic', 'Take a screenshot', () => this._screenshot(), '',
            'Take a screenshot to attach: this popup hides, the GNOME screenshot tool opens, and the ' +
            'picture you capture is added to your message. It is also saved in Pictures/Screenshots, ' +
            'like any GNOME screenshot.'));
        this._modeButton = chipButton('Permission mode', () => this._cycleMode(), () => {
            const mode = this._option('permissionMode');
            const description = PERMISSION_MODES.find(([v]) => v === mode)?.[1] ?? mode;
            return `Permission mode for this chat. ${description}.\nWhen the mode doesn't allow an action by ` +
                'itself, Claude asks you here and waits (outside Quick mode). Click to switch: ' +
                `${MODES.map(([, label]) => label).join(' → ')}. The default for new chats is in Settings.`;
        });
        toolbar.add_child(this._modeButton);
        this._modelButton = chipButton('Model', () => this._openCommand('model'), () =>
            `Model for this chat: ${this._modelButton.label}. Click to choose another (or type /model). ` +
            '"Default model" follows your Claude Code settings. The default for new chats is in Settings.');
        toolbar.add_child(this._modelButton);
        this._effortButton = chipButton('Effort', () => this._openCommand('effort'), () =>
            `${this._effortButton.label}: how much Claude thinks before answering. Higher is more ` +
            'thorough, but slower and uses more of your plan limits. Click to choose (or type /effort). ' +
            'It applies to this chat; the default for new chats is in Settings.');
        toolbar.add_child(this._effortButton);
        // Quick mode: no tools, much smaller requests (see ClaudeClient.ask).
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
        setTooltip(this._contextLabel, () => this._active.context
            ? `Context: ${formatContext(this._active.context)}. This is how much of the model's ` +
              'context window this chat fills. Claude Code compacts the conversation automatically when it ' +
              'is nearly full; /compact does it now, /context shows what it holds.'
            : '');
        toolbar.add_child(this._contextLabel);
        this._sendButton = iconButton('go-up-symbolic', 'Send', () => {
            if (this._active.running)
                this._active.stop();
            else
                this._ask();
        }, 'qa-send', () => this._active.running
            ? 'Stop Claude. The reply so far is kept.'
            : this._canSend()
                ? 'Send (Enter). Shift+Enter starts a new line.'
                : 'Type a message or attach something to send it (Enter). Shift+Enter starts a new line.');
        this._sendButton.child.icon_size = 18;
        toolbar.add_child(this._sendButton);
        inputBox.add_child(toolbar);
        box.add_child(inputBox);

        const item = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false, style_class: 'qa-item'});
        item.add_child(box);
        this.menu.addMenuItem(item);

        this._settingsChangedId = this._settings.connect('changed', () => this._refresh());
        this._switchTo(this._newChat());
        this._loadHistory();

        this.menu.connect('open-state-changed', (_menu, open) => {
            this._onOpenChanged(open);
        });
    }

    _onOpenChanged(open) {
        if (open) {
            this._unseenReply = false;
            this._refresh();
            // Plan usage: fetch if old, then keep the times (and, every 5
            // minutes, the numbers) current while the popup is open.
            if (this._planUsage.stale)
                this._planUsage.refresh();
            this._planView.update(this._planUsage);
            let ticks = 0;
            this._planTimerId ||= GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 60, () => {
                if (++ticks % 5 === 0)
                    this._planUsage.refresh();
                else
                    this._planView.update(this._planUsage);
                return GLib.SOURCE_CONTINUE;
            });
            // Put the cursor in the text box.
            this._focusIdleId ||= GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._focusIdleId = 0;
                this._entry.grab_key_focus();
                return GLib.SOURCE_REMOVE;
            });
        } else {
            if (this._planTimerId) {
                GLib.source_remove(this._planTimerId);
                this._planTimerId = 0;
            }
            this._saveDraft();
        }
    }

    // Keeps what is typed with its chat, on disk too once the chat has messages.
    _saveDraft() {
        const chat = this._active;
        const draft = this._entry.get_text();
        if (!chat || chat.draft === draft)
            return;
        chat.draft = draft;
        if (!chat.empty)
            this._history.save(this._chats, this._cliCommands);
    }

    async _loadHistory() {
        const {chats: records, cliCommands} = await this._history.load();
        if (!this._chats)
            return; // destroyed while loading
        this._cliCommands ??= cliCommands;
        for (const record of records) {
            if (!this._chats.some(c => c.id === record.id))
                this._chats.push(new Chat(record, (chat, save, event) => this._chatChanged(chat, save, event)));
        }
        this._refresh();
    }

    _newChat(cwd = null) {
        const chat = new Chat({cwd}, (c, save, event) => this._chatChanged(c, save, event));
        this._chats.push(chat);
        return chat;
    }

    _onNewChat() {
        if (this._active.empty)
            this._showList(false);
        else
            this._switchTo(this._newChat());
        this._entry.grab_key_focus();
    }

    _switchTo(chat) {
        const previous = this._active;
        if (previous)
            previous.draft = this._entry.get_text();
        // Drop a blank chat when leaving it, so they don't pile up, unless
        // it holds unsent text (the chat list shows it as a draft).
        if (previous && previous !== chat && previous.empty && !previous.running && !previous.draft.trim())
            this._remove(previous);
        this._active = chat;
        this._entry.set_text(chat.draft);
        this._entry.clutter_text.set_cursor_position(-1);
        this._showList(false);
        this._entry.grab_key_focus();
    }

    _delete(chat) {
        const wasActive = chat === this._active;
        this._remove(chat);
        this._history.save(this._chats, this._cliCommands);
        if (wasActive) {
            this._active = null;
            const next = this._chats.filter(c => !c.empty).sort((a, b) => b.updated - a.updated)[0];
            this._switchTo(next ?? this._newChat());
        }
        this._showList(true);
    }

    _remove(chat) {
        this._chats = this._chats.filter(c => c !== chat);
        chat.dispose();
    }

    // Shows the conversation ('chat'), the chat list ('chats') or the folder list ('folders').
    _showBody(which) {
        this._body_name = which;
        this._showingList = which === 'chats';
        this._body.remove_all_children();
        this._body.add_child(which === 'chats' ? this._list.actor
            : which === 'folders' ? this._folders.actor : this._active.view.actor);
        this._refresh();
        if (which === 'chats')
            this._list.focusSearch();
    }

    _showList(show) {
        this._showBody(show ? 'chats' : 'chat');
    }

    async _showFolders(show) {
        if (!show) {
            this._showBody('chat');
            return;
        }
        this._folders.update(await this._recentFolders(), this._chatCwd());
        this._showBody('folders');
    }

    // Folders you have used, most recent first: this chat's, the Settings folder, home, then your chats'.
    async _recentFolders() {
        const candidates = [this._chatCwd(), this._workingDirectory(), GLib.get_home_dir(),
            ...[...this._chats].sort((a, b) => b.updated - a.updated).map(c => c.cwd)];
        const unique = [...new Set(candidates.filter(Boolean))];
        const types = await Promise.all(unique.map(fileType));
        return unique.filter((_, i) => types[i] === Gio.FileType.DIRECTORY);
    }

    // The folder for this chat: while it is blank it just changes; once it has
    // started, Claude's session belongs to its folder, so a new chat is begun.
    _useFolder(path) {
        if (this._active.empty) {
            this._active.cwd = path;
            this._showBody('chat');
        } else {
            this._switchTo(this._newChat(path));
        }
        this._entry.grab_key_focus();
    }

    // The popup holds a pointer grab, so it closes while the chooser is open.
    async _browseFolder() {
        this.menu.close();
        try {
            const [path] = await pickFiles({folder: true});
            if (path)
                this._useFolder(path);
        } catch (e) {
            Main.notifyError('Claude Quick Ask', `Could not choose a folder: ${e.message}`);
        }
        this.menu.open();
    }

    _rename(chat, title) {
        chat.title = title;
        if (!chat.empty)
            this._history.save(this._chats, this._cliCommands);
        this._refresh();
    }

    _ask() {
        const prompt = this._entry.get_text().trim();
        const chat = this._active;
        const attachments = this._attachments;
        this._suggestions.hide();

        // Commands the popup runs itself, or opens in a terminal. Everything
        // else starting with "/" is a Claude Code command or skill, sent as is.
        const [, name, argument = ''] = prompt.match(/^\/(\S+)\s*([\s\S]*)$/) ?? [];
        const command = name ? findCommand(name) : null;
        if (command?.runs === 'local' || command?.runs === 'terminal') {
            this._entry.set_text('');
            try {
                if (command.runs === 'terminal') {
                    this._inTerminal([`/${name}`]);
                } else {
                    this._runCommand(name, argument.trim())?.catch(e =>
                        this._say(`/${name} failed: ${e.message}`));
                }
            } catch (e) {
                this._say(`/${name} failed: ${e.message}`);
            }
            return;
        }

        if ((!prompt && attachments.length === 0) || chat.running)
            return;
        chat.cwd ??= this._workingDirectory();
        this._entry.set_text('');
        chat.draft = '';
        this._setAttachments([]);
        if (this._body_name !== 'chat')
            this._showBody('chat');
        chat.send(prompt, attachments, this._client, {
            model: this._option('model'),
            effort: this._option('effort'),
            permissionMode: this._option('permissionMode'),
            quick: this._settings.get_boolean('quick-mode'),
            onRateLimit: info => this._planUsage.fromRateLimit(info),
            appendSystemPrompt: APPEND_SYSTEM_PROMPT,
        });
    }

    // Commands the popup handles itself (runs: 'local' in commands.js).
    // Returns a promise for the ones that finish asynchronously.
    _runCommand(name, argument) {
        const chat = this._active;
        const cwd = this._chatCwd();
        switch (name) {
        case 'clear':
        case 'new':
            this._onNewChat();
            return;
        case 'resume':
            this._showList(true);
            return;
        case 'settings':
            this.menu.close();
            this._openPreferences();
            return;
        case 'exit':
            this.menu.close();
            return;
        case 'stop':
            chat.stop();
            return;
        case 'quick': {
            const on = argument ? argument === 'on' : !this._settings.get_boolean('quick-mode');
            this._settings.set_boolean('quick-mode', on);
            this._say(on
                ? 'Quick mode is on: messages go without tools, MCP servers and skills, so they use far ' +
                  'fewer tokens. Claude can not read files or run commands; small text files you attach ' +
                  'are sent inline.'
                : 'Quick mode is off: Claude can use its tools again.');
            return;
        }
        case 'terminal':
            this._inTerminal(chat.sessionId ? ['--resume', chat.sessionId] : []);
            return;
        case 'copy':
            if (!chat.lastReply) {
                this._say('There is no reply to copy yet.');
                return;
            }
            St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, chat.lastReply);
            this._say('Copied the last reply.');
            return;
        case 'export':
            if (chat.empty) {
                this._say('This chat is empty.');
                return;
            }
            St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, chatToMarkdown(chat));
            this._say('Copied this chat as Markdown.');
            return;
        case 'rename':
            if (!argument) {
                this._openCommand('rename');
                return;
            }
            chat.title = argument;
            if (!chat.empty)
                this._history.save(this._chats, this._cliCommands);
            this._refresh();
            return;
        case 'folder':
            if (!argument)
                return this._showFolders(true);
            return this._chooseFolder(argument, cwd);
        case 'add-dir':
            if (!argument) {
                this._openCommand('add-dir');
                return;
            }
            return this._addDir(chat, argument, cwd);
        case 'memory':
            return this._openMemory(cwd);
        case 'status': {
            const mode = this._option('permissionMode');
            this._say([
                `Model: ${modelLabel(this._option('model') || chat.model) || 'Claude Code default'}`,
                `Effort: ${effortLabel(this._option('effort'))}`,
                `Permission mode: ${MODES.find(([v]) => v === mode)?.[1] ?? mode}`,
                `Quick mode: ${this._settings.get_boolean('quick-mode') ? 'on (no tools)' : 'off'}`,
                `Folder: ${cwd}`,
                ...chat.extraDirs.map(dir => `Also allowed: ${dir}`),
                `Session: ${chat.sessionId ?? 'starts with the first message'}`,
                `Context: ${formatContext(chat.context) || 'no requests yet'}`,
                `Used in this chat: ${formatTokens(chat.totals.inputTokens)} tokens in ` +
                    `(${formatTokens(chat.totals.cachedTokens)} from cache), ` +
                    `${formatTokens(chat.totals.outputTokens)} out`,
                `At API list prices: $${chat.totals.costUSD.toFixed(4)} ` +
                    '(on a subscription it counts against your plan limits instead)',
            ].join('\n'));
            return;
        }
        case 'help':
            this._say(['Commands (others come from Claude Code and your skills):',
                ...COMMANDS.map(c => `/${c.name}  ${c.description}`)].join('\n'));
            return;
        case 'skills': {
            const skills = this._cliCommands?.skills ?? [];
            this._say(skills.length
                ? `Skills (run with /name):\n${skills.map(s => `/${s}`).join('\n')}`
                : 'Skills are listed after Claude Code has answered once.');
            return;
        }
        }

        // model, effort, mode and permissions take a value: without one, list the choices.
        if (!argument) {
            this._openCommand(name);
            return;
        }
        const stored = argument === 'default' ? '' : argument;
        const known = COMMAND_VALUES[name].some(([v]) => v === stored);
        if (!known && name !== 'model') {
            this._openCommand(name); // not a valid choice: show the list again
            return;
        }
        // Any model ID is allowed, so newer models work before this list knows them.
        this._setOption({mode: 'permissionMode', permissions: 'permissionMode'}[name] ?? name, stored);
    }

    async _chooseFolder(argument, cwd) {
        const dir = await resolveFolder(argument, cwd);
        if (!dir) {
            this._say(`${argument} is not a folder.`);
            return;
        }
        this._useFolder(dir);
        this._say(`Claude works in ${dir}.`);
    }

    // Model, effort and permission mode belong to a chat; Settings gives the defaults.
    _option(key) {
        return this._active.options[key] ?? this._settings.get_string(OPTION_SETTINGS[key]);
    }

    _setOption(key, value) {
        this._active.options[key] = value;
        if (!this._active.empty)
            this._history.save(this._chats, this._cliCommands);
        this._refresh();
    }

    async _addDir(chat, argument, cwd) {
        const dir = await resolveFolder(argument, cwd);
        if (!dir) {
            this._say(`${argument} is not a folder.`);
            return;
        }
        if (!chat.extraDirs.includes(dir))
            chat.extraDirs.push(dir);
        this._say(`Claude can now use ${dir} in this chat.`);
    }

    async _openMemory(cwd) {
        const files = await memoryFiles(cwd);
        if (files.length === 0) {
            this._say('There is no CLAUDE.md for this folder yet. Run /init to create one.');
            return;
        }
        for (const file of files)
            Gio.AppInfo.launch_default_for_uri(GLib.filename_to_uri(file, null), null);
        this.menu.close();
    }

    // Shows a note in the current chat without saving it.
    _say(text) {
        if (this._body_name !== 'chat')
            this._showBody('chat');
        this._active.view.addNotice(text, 'info');
    }

    _inTerminal(args) {
        openInTerminal(this._chatCwd(), args);
        this.menu.close();
    }

    _chatCwd() {
        return this._active.cwd ?? this._workingDirectory();
    }

    /** Puts "/name " in the box, so the suggestions list its choices. */
    _openCommand(name) {
        this._entry.set_text(`/${name} `);
        this._entry.clutter_text.set_cursor_position(-1);
        this._entry.grab_key_focus();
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
        const text = this._entry.get_text();
        const cursor = this._entry.clutter_text.get_cursor_position();
        const before = text.slice(0, cursor < 0 ? text.length : cursor);
        const items = await suggest(before, {
            cwd: this._chatCwd(),
            cliCommands: this._cliCommands ?? {},
            files: this._files,
        });
        if (request === this._suggestRequest && this._chats)
            this._suggestions.show(items);
    }

    _acceptSuggestion(item, viaEnter) {
        const text = this._entry.get_text();
        const cursor = this._entry.clutter_text.get_cursor_position();
        const end = cursor < 0 ? text.length : cursor;
        // A path with spaces can't be an @mention, so attach it instead.
        const attach = item.path?.includes(' ');
        const insert = attach ? '' : item.text;
        this._entry.set_text(text.slice(0, item.start) + insert + text.slice(end));
        this._entry.clutter_text.set_cursor_position(item.start + insert.length);
        this._suggestions.hide();
        if (attach) {
            this._attachPaths([GLib.build_filenamev([this._chatCwd(), item.path])]).catch(e =>
                Main.notifyError('Claude Quick Ask', `Could not attach files: ${e.message}`));
        }
        if (viaEnter && item.submit)
            this._ask();
    }

    // The popup holds a pointer grab, so it closes while the chooser is open.
    async _pickFiles() {
        this.menu.close();
        try {
            await this._attachPaths(await pickFiles());
        } catch (e) {
            Main.notifyError('Claude Quick Ask', `Could not attach files: ${e.message}`);
        }
        this.menu.open();
    }

    async _attachPaths(paths) {
        const added = await Promise.all(paths.map(path => attachmentFromPath(path)));
        this._setAttachments([...this._attachments, ...added]);
    }

    // Ctrl+V: files copied in the file manager or an image (such as a
    // screenshot) become attachments. Returns false to let text paste normally.
    _pasteAttachments() {
        const clipboard = St.Clipboard.get_default();
        const types = clipboard.get_mimetypes(St.ClipboardType.CLIPBOARD);
        if (types.includes('text/uri-list')) {
            clipboard.get_content(St.ClipboardType.CLIPBOARD, 'text/uri-list', (_c, bytes) => {
                const paths = new TextDecoder().decode(bytes.toArray()).split(/\r?\n/)
                    .filter(uri => uri.startsWith('file://'))
                    .map(uri => GLib.filename_from_uri(uri)[0]);
                this._attachPaths(paths).catch(e =>
                    Main.notifyError('Claude Quick Ask', `Could not attach files: ${e.message}`));
            });
            return true;
        }
        const isText = types.some(t => t.startsWith('text/plain') || t === 'UTF8_STRING');
        if (!isText && types.includes('image/png')) {
            clipboard.get_content(St.ClipboardType.CLIPBOARD, 'image/png', async (_c, bytes) => {
                this._pastedImages++;
                try {
                    const attachment = await attachmentFromImageBytes(bytes, `Pasted image ${this._pastedImages}.png`);
                    if (this._chats)
                        this._setAttachments([...this._attachments, attachment]);
                } catch (e) {
                    Main.notifyError('Claude Quick Ask', `Could not attach the image: ${e.message}`);
                }
            });
            return true;
        }
        return false;
    }

    // Up/Down in the message box: earlier messages, like a shell's history. Only
    // when the cursor is on the first (Up) or last (Down) line, so editing a
    // long message with the arrow keys still works. Returns false to leave the key alone.
    _recallPrompt(direction) {
        const text = this._entry.get_text();
        const cursor = this._entry.clutter_text.get_cursor_position();
        const at = cursor < 0 ? text.length : cursor;
        if (text.slice(...direction < 0 ? [0, at] : [at]).includes('\n'))
            return false;
        const shown = this._recall.step(direction, text, recentPrompts(this._chats));
        if (shown === null)
            return false;
        this._recalling = true;
        this._entry.set_text(shown);
        this._entry.clutter_text.set_cursor_position(-1);
        this._recalling = false;
        return true;
    }

    // The screenshot button: hide the popup, let the GNOME screenshot tool run,
    // and attach the picture it saves.
    async _screenshot() {
        if (this._screenshotting)
            return;
        this._screenshotting = true;
        this.menu.close();
        try {
            await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, SCREENSHOT_DELAY_MS, () => {
                resolve();
                return GLib.SOURCE_REMOVE;
            }));
            const file = await new Promise(resolve => {
                const ui = Main.screenshotUI;
                ui.connectObject(
                    'screenshot-taken', (_ui, taken) => {
                        ui.disconnectObject(this);
                        resolve(taken);
                    },
                    'closed', () => {
                        ui.disconnectObject(this);
                        resolve(null); // cancelled (a no-op after a capture)
                    }, this);
                ui.open().catch(() => resolve(null));
            });
            if (file)
                await this._attachPaths([file.get_path()]);
        } catch (e) {
            Main.notifyError('Claude Quick Ask', `Could not take the screenshot: ${e.message}`);
        } finally {
            this._screenshotting = false;
            if (this._chats)
                this.menu.open();
        }
    }

    /**
     * For the "ask about the selection" shortcut: attaches the text selected
     * in the focused app (or, if nothing is selected, the clipboard) to a
     * new chat and opens the popup, ready for the question.
     */
    askAboutSelection() {
        // Both are requested at once and used outside their callbacks: asking
        // for the clipboard from inside the selection's callback crashes the Shell.
        const clipboard = St.Clipboard.get_default();
        let selected = null;
        let copied = null;
        let waiting = 2;
        const arrived = () => {
            if (--waiting > 0)
                return;
            GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                if (selected?.trim())
                    this._attachText(selected, 'Selection');
                else
                    this._attachText(copied, 'Clipboard');
                return GLib.SOURCE_REMOVE;
            });
        };
        clipboard.get_text(St.ClipboardType.PRIMARY, (_c, text) => {
            selected = text;
            arrived();
        });
        clipboard.get_text(St.ClipboardType.CLIPBOARD, (_c, text) => {
            copied = text;
            arrived();
        });
    }

    _attachText(text, label) {
        if (!this._chats)
            return; // destroyed meanwhile
        if (!this._active.empty)
            this._switchTo(this._newChat());
        else
            this._showBody('chat');
        if (text?.trim())
            this._setAttachments([...this._attachments, attachmentFromText(text, label)]);
        else
            this._say('Nothing is selected and the clipboard is empty. Select some text first.');
        this.menu.open();
        this._entry.grab_key_focus();
    }

    // Something to send: text or an attachment.
    _canSend() {
        return this._entry.get_text().trim() !== '' || this._attachments.length > 0;
    }

    // The send button: dimmed with nothing to send, accent when ready, and a
    // pulsing stop button while Claude works.
    _updateSend() {
        const running = this._active.running;
        const button = this._sendButton;
        button.child.gicon = running ? this._sendIcons.stop : this._sendIcons.send;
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

    _setAttachments(attachments) {
        this._attachments = attachments;
        this._updateSend();
        this._chips.set(attachments.map(a => attachmentChip(a, () => {
            this._setAttachments(this._attachments.filter(x => x !== a));
            this._entry.grab_key_focus();
        })));
    }

    _chatChanged(chat, finished, event) {
        if (chat.cliCommands)
            this._cliCommands = chat.cliCommands;
        const unwatched = chat !== this._active || !this.menu.isOpen;
        if (event === 'permission' && unwatched) {
            const {tool, detail} = chat.pendingPermission;
            this._unseenReply = !this.menu.isOpen;
            this._notify(chat, 'Claude needs your answer', `${chat.title}: ${tool}${detail ? ` ${replyPreview(detail, 100)}` : ''}`);
        }
        if (finished) {
            this._history.save(this._chats, this._cliCommands);
            if (unwatched) {
                this._unseenReply = !this.menu.isOpen;
                this._notify(chat, chat.title || 'Claude replied', replyPreview(chat.lastReply) || 'Claude has finished.');
            }
        }
        this._refresh();
    }

    // A desktop notification that opens the popup on `chat` when clicked.
    _notify(chat, title, body) {
        if (!this._source) {
            this._source = new MessageTray.Source({title: 'Claude Quick Ask', icon: this._logos?.idle ?? this._fallbackIcon});
            this._source.connect('destroy', () => {
                this._source = null;
            });
            Main.messageTray.add(this._source);
        }
        const notification = new MessageTray.Notification({source: this._source, title, body});
        notification.connect('activated', () => {
            if (this._chats?.includes(chat))
                this._switchTo(chat);
            this.menu.open();
        });
        this._source.addNotification(notification);
    }

    _cycleMode() {
        const current = MODES.findIndex(([value]) => value === this._option('permissionMode'));
        this._setOption('permissionMode', MODES[(current + 1) % MODES.length][0]);
    }

    _workingDirectory() {
        return this._settings.get_string('working-directory') || GLib.get_home_dir();
    }

    // Brings the header, list, send button, footer and panel icon up to date.
    _refresh() {
        const chat = this._active;
        this._titleLabel.text = chat.title || 'New chat';
        this._titleArrow.icon_name = this._showingList ? 'pan-up-symbolic' : 'pan-down-symbolic';
        if (this._showingList)
            this._list.update(this._chats, chat.id);

        this._updateSend();

        this._updateIcon();

        const mode = this._option('permissionMode');
        this._modeButton.label = MODES.find(([value]) => value === mode)?.[1] ?? mode;
        this._modelButton.label = modelLabel(this._option('model') || chat.model) || 'Default model';
        this._effortButton.label = effortLabel(this._option('effort'));
        // Claude Code compacts on its own near the limit; highlight when it's close.
        this._contextLabel.text = formatContext(chat.context, {short: true});
        const full = chat.context?.window ? chat.context.tokens / chat.context.window : 0;
        if (full >= 0.8)
            this._contextLabel.add_style_class_name('qa-context-high');
        else
            this._contextLabel.remove_style_class_name('qa-context-high');
        this._folderLabel.text = this._chatCwd().replace(GLib.get_home_dir(), '~');
    }

    // The Claude logo with a blue dot while Claude works and an orange dot for
    // a reply you haven't seen; without the logo, the sparkle turns orange.
    _updateIcon() {
        const running = this._chats.some(c => c.running);
        if (this._logos) {
            const state = running ? 'pending' : this._unseenReply ? 'done' : 'idle';
            this._icon.gicon = this._logos[state];
            return;
        }
        this._icon.gicon = this._fallbackIcon;
        if (running)
            this._icon.add_style_class_name('qa-busy');
        else
            this._icon.remove_style_class_name('qa-busy');
    }

    destroy() {
        if (this._planTimerId) {
            GLib.source_remove(this._planTimerId);
            this._planTimerId = 0;
        }
        this._planUsage.destroy();
        if (this._focusIdleId) {
            GLib.source_remove(this._focusIdleId);
            this._focusIdleId = 0;
        }
        if (this._suggestIdleId) {
            GLib.source_remove(this._suggestIdleId);
            this._suggestIdleId = 0;
        }
        this._settings.disconnect(this._settingsChangedId);
        this._saveDraft();
        this._history.save(this._chats, this._cliCommands);
        this._body.remove_all_children();
        for (const chat of this._chats)
            chat.dispose();
        this._chats = null;
        this._list.actor.destroy();
        this._folders.actor.destroy();
        this._source?.destroy();
        this._client = null;
        super.destroy();
    }
});
