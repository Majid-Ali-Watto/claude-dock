// The popup's contents: header, plan usage, the conversation (or the chat,
// folder, branch or "New chat" list), the review bar, the message box and its
// toolbar. Chats live in the shared ChatStore.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {CHAT_ONLY_DIR} from '../chat/chat.js';
import {attachmentFromImageBytes, attachmentFromPath, attachmentFromText, pickFiles} from '../chat/attachments.js';
import {PromptRecall, recentPrompts} from '../chat/promptRecall.js';
import {PERMISSION_MODES, effortLabel, modelLabel} from '../choices.js';
import {formatContext, formatTokens} from './format.js';
import {fileType, writeText} from '../files.js';
import {branchChoices, isRepository, listBranches, repoStatus, reviewPrompt, sourceChoices} from '../git.js';
import {fetchNeeded, findPr, parsePrLink, prepareBranches, prepareLink, projectReviewer, removeCopy} from '../review.js';
import {shareFileName, shareMarkdown} from '../chat/share.js';
import {COMMANDS, findCommand, findTerminal, findVSCode, memoryFiles, openInTerminal, openInVSCode, resolveFolder} from '../commands/catalog.js';
import {API_KEY_HELP, AUTH_METHODS, INSTALL_ARGV, checkSetup, describeSetup, needsAttention} from '../claude/setup.js';
import {listSessions, loadSession, sessionUpdated} from '../claude/sessions.js';
import {ManageView} from './manageView.js';
import {COMMAND_VALUES, FileIndex, suggest} from '../commands/completions.js';
import {BranchList} from './branchList.js';
import {ChatList} from './chatList.js';
import {FolderList} from './folderList.js';
import {PlanUsageView} from './planUsageView.js';
import {NewChatList} from './newChatList.js';
import {ReviewBar} from './reviewBar.js';
import {SuggestionList} from './suggestionList.js';
import {ChipRow, attachmentChip, blinkCaret, chipButton, clipboardKeys, contextMenu, iconButton, menuUnder, setTooltip, tripleClickSelects} from './widgets.js';

// Settings behind the per-chat options (a chat's own choice wins over these).
const OPTION_SETTINGS = {model: 'model', effort: 'effort', permissionMode: 'permission-mode'};

// Put in VS Code's message box when a chat that was working is moved there (you press Enter to send).
const CONTINUE_PROMPT = 'This chat was moved to VS Code while you were working. Continue the task you were on.';

// How long the popup waits to leave the screen before the screenshot tool starts.
const SCREENSHOT_DELAY_MS = 350;
// A session file that changed this little after the chat last wrote it is the chat's own doing.
const SYNC_TOLERANCE_MS = 2000;

// The order the mode button cycles through, with its label.
const MODES = [
    ['auto', 'Auto mode'],
    ['acceptEdits', 'Accept edits'],
    ['plan', 'Plan mode'],
    ['manual', 'Ask first'],
];

export class ChatPanel {
    /**
     * The panel shows every chat. `host` is what it sits in: release() lets go of the keyboard
     * and pointer (for a dialog), reclaim() takes them back, hide() gets out of the way for a
     * screenshot, close() closes it, and `isActive` tells whether it is on screen.
     * `icons` are {send, stop, vscode, review}.
     */
    constructor({store, settings, client, planUsage, host, icons, openPreferences, reload}) {
        this._store = store;
        this._settings = settings;
        this._client = client;
        this._planUsage = planUsage;
        this._host = host;
        this._icons = icons;
        this._openPreferences = openPreferences;
        this._reload = reload;
        this._planTimerId = 0;
        this._active = null;
        this._showingList = false;
        this._attachments = [];
        this._pastedImages = 0;
        this._files = new FileIndex();
        this._suggestRequest = 0;
        this._suggestIdleId = 0;
        this._focusIdleId = 0;
        this._recall = new PromptRecall();
        this._recalling = false; // the box's text is being set by Up/Down
        this._screenshotting = false;
        this._sendPulsing = false;
        this._opening = false; // a chat is being moved to VS Code
        this._destroyed = false;
        this._sessionsToken = 0;
        this._body_name = 'chat'; // what the body shows: 'chat', 'chats', 'folders', 'branches' or 'new'
        this._folderMode = 'folder'; // what a pick in the folder list does: 'folder' or 'repo' (a review)
        // The repository of the review chat in view, its branch choices, the Source (branch with the changes;
        // null = the checked-out one) and Target (`base`: the branch they go into), the branches origin had at
        // the last Fetch, status and a running operation.
        this._reviewState = {path: undefined, repo: null, status: null, branches: [], choices: [], source: null, base: null,
            remoteHeads: [], busy: null, message: null, request: 0};

        const box = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'qa-box',
            x_expand: true,
        });
        this.actor = box;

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
            if (this._active.noFolder) {
                return 'No folder: a plain conversation. Claude has no tools here (it cannot read files or run ' +
                    'commands), so it costs far fewer tokens. Click to pick a folder for a new chat instead.';
            }
            const where = this._active.empty
                ? 'Click to choose another; it applies to this new chat.'
                : 'This chat keeps the folder it started in; choosing another folder starts a new chat.';
            return `Working folder: ${this._chatCwd()}\nClaude Code runs here: it reads files and runs ` +
                `commands in this folder, and @ suggests files from it. ${where} ` +
                'The folder new chats start in is set in Settings.';
        });
        header.add_child(folderButton);
        this._shareButton = iconButton('send-to-symbolic', 'Share chat', () => this._shareMenu(this._active, this._shareButton), '',
            'Share this chat: copy it as Markdown for another person or any AI (Claude, ChatGPT, …), with ' +
            'what Claude ran and its output, or only the messages, or save it as a file.');
        header.add_child(this._shareButton);
        const vscodeButton = iconButton('text-x-generic-symbolic', 'Open in VS Code', () => this._openInVSCode(), '',
            'Continue this chat in VS Code: its folder opens there and this session resumes in the Claude panel, ' +
            'with the whole conversation. If Claude is still working it is interrupted first (nothing is lost), ' +
            'and a "Continue" message is filled in for you to send with Enter.');
        vscodeButton.child.gicon = icons.vscode;
        header.add_child(vscodeButton);
        // "+": where the next chat goes (the same folder, another folder, or a repository to review).
        this._newButton = iconButton('list-add-symbolic', 'New chat', () => this._toggleNewMenu(), '',
            'New chat or review: start a new chat in this folder, in another folder, or review a repository\'s ' +
            'branch. Each is a chat of its own, in the chat list.');
        header.add_child(this._newButton);
        header.add_child(iconButton('application-x-addon-symbolic', 'MCP servers, plugins and skills',
            () => this._showManage(this._body_name !== 'manage' ? 'mcp' : null), '',
            'MCP servers, plugins and skills: add, remove and sign in to the tools Claude can use. ' +
            'The changes apply to Claude Code everywhere (terminal and VS Code too).'));
        header.add_child(iconButton('emblem-system-symbolic', 'Settings', () => {
            this._host.release();
            this._openPreferences();
        }, '', 'Settings: default model, effort, permission mode, quick mode and working folder'));
        box.add_child(header);

        // Plan usage: the 5-hour session and weekly limits, with reset times.
        this._planView = new PlanUsageView(() => this._planUsage.refresh());
        box.add_child(this._planView.actor);

        // Body: the active chat's conversation, the chat list, or the folder list.
        this._body = new St.BoxLayout({style_class: 'qa-body', x_expand: true, y_expand: true});
        this._list = new ChatList({
            onSelect: chat => this._switchTo(chat),
            onSelectSession: session => this._openSession(session),
            onDelete: chat => this._delete(chat),
            onRename: (chat, title) => this._rename(chat, title),
            onOpenInVSCode: chat => this._openInVSCode(chat),
            onShare: (chat, button) => this._shareMenu(chat, button),
            onFork: chat => this._fork(chat),
            onPin: chat => this._pin(chat),
            vscodeIcon: icons.vscode,
        });
        this._manage = new ManageView({
            getArgv: () => this._client.command(),
            getCwd: () => this._chatCwd(),
            getSkillNames: () => this._store.cliCommands?.skills ?? [],
            openTerminal: args => this._inTerminal(args),
            openFile: path => {
                Gio.AppInfo.launch_default_for_uri(GLib.filename_to_uri(path, null), null);
                this._host.release();
            },
        });
        this._folders = new FolderList({
            onSelect: path => this._pickFolder(path),
            onBrowse: () => this._browseFolder(),
            onNoFolder: () => this._useNoFolder(),
            onForget: path => this._forgetFolder(path),
            onOpenInVSCode: path => this._openFolderInVSCode(path),
            icons,
        });
        this._newMenu = new NewChatList({
            onSameFolder: () => this._onNewChat(),
            onOtherFolder: () => this._showFolders(true),
            onReview: () => this._showFolders(true, 'repo'),
            onRememberedReview: path => this._selectRepo(path),
            reviewIcon: icons.review,
        });
        this._branches = new BranchList({onPick: (choice, purpose) => this._pickBranch(choice, purpose)});
        this._reviewBar = new ReviewBar({
            onRepo: () => this._showFolders(this._body_name !== 'folders', 'repo'),
            onSource: () => this._showBranches('source'),
            onTarget: () => this._showBranches('target'),
            onFetch: () => this._reviewRun('Fetching…', async () => {
                const {kept, heads} = await fetchNeeded(this._reviewState.repo);
                this._reviewState.remoteHeads = heads;
                return `Fetched. ${heads.length} branches on origin are in Source; ${kept} are downloaded.`;
            }),
            onReview: () => this._startReview(),
        });
        box.add_child(this._reviewBar.actor);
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
        blinkCaret(text);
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
        // After the handler above, so a paste of an image or file is tried first.
        clipboardKeys(text);
        contextMenu(text);
        tripleClickSelects(text);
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
        // A chat without a folder always runs without tools, and a review needs them.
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
            ? 'Stop Claude. The reply so far is kept. Press Enter to queue the message you typed instead: ' +
              'it is sent when Claude has finished.'
            : this._canSend()
                ? 'Send (Enter). Shift+Enter starts a new line.'
                : 'Type a message or attach something to send it (Enter). Shift+Enter starts a new line.');
        this._sendButton.child.icon_size = 18;
        toolbar.add_child(this._sendButton);
        inputBox.add_child(toolbar);
        box.add_child(inputBox);

        this._settingsChangedId = this._settings.connect('changed', () => this._refresh());
        this._unsubscribe = this._store.subscribe((chat, finished, event, item) => {
            // The request failed because Claude Code isn't signed in: offer the ways to sign in.
            if (event === 'auth' && chat === this._active)
                this._checkSetup();
            // A message's Fork or Rewind button (see Chat.branchAt).
            if (event === 'fork')
                this._fork(chat, item);
            else if (event === 'rewind')
                this._rewind(chat, item);
            else if (event === 'fork-rewind')
                this._forkAndRewind(chat, item);
            this._refresh();
        });
        // A window picks up where its folder's (or repository's) last chat left off.
        this._switchTo(this._newChat());
    }

    /** The popup opened or the window appeared: refresh, keep plan usage current, and focus the box. */
    onShown() {
        if (this._destroyed)
            return;
        this._refresh();
        this._syncFromSession(this._active); // it may have been continued in VS Code meanwhile
        // Once per session, say so up front if Claude Code is missing or signed out.
        if (!this._setupChecked) {
            this._setupChecked = true;
            this._checkSetup({onlyProblems: true});
        }
        // Plan usage: fetch if old, then keep the times (and, every 5
        // minutes, the numbers) current while it is on screen.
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
        this._focusIdleId ||= GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._focusIdleId = 0;
            this._entry.grab_key_focus();
            return GLib.SOURCE_REMOVE;
        });
    }

    onHidden() {
        if (this._destroyed)
            return; // the popup closing because it is being destroyed
        if (this._planTimerId) {
            GLib.source_remove(this._planTimerId);
            this._planTimerId = 0;
        }
        this._saveDraft();
    }

    /** Puts the cursor in the message box. */
    focus() {
        this._entry.grab_key_focus();
    }

    /** True if `chat` is the one open here and this panel is on screen. */
    isShowing(chat) {
        return this._active === chat && this._host.isActive;
    }

    updatePlan(usage) {
        if (!this._destroyed)
            this._planView.update(usage);
    }

    /** Opens `chat` in the popup. */
    showChat(chat) {
        this._switchTo(chat);
    }

    /** Starts a new chat with the current folder in the box's place, ready for a question. */
    startChat() {
        this._onNewChat();
    }

    // Keeps what is typed with its chat, on disk too once the chat has messages.
    _saveDraft() {
        const chat = this._active;
        const draft = this._entry.get_text();
        if (!chat || chat.draft === draft)
            return;
        chat.draft = draft;
        if (!chat.empty)
            this._store.save();
    }

    // A chat with these fields (cwd, noFolder, review). The store keeps it once it has something in it.
    _newChat(fields = {}) {
        if (fields.cwd)
            this._store.rememberFolder(fields.cwd);
        return this._store.create(fields);
    }

    // Removes a folder from the folder list and shows the list again.
    _forgetFolder(path) {
        this._store.forgetFolder(path);
        this._showFolders(true, this._folderMode);
    }

    // "New chat" in the same folder, repository or no-folder mode as the chat in view.
    _onNewChat() {
        if (this._active.empty) {
            this._showBody('chat');
        } else {
            const {cwd, noFolder, review} = this._active;
            this._switchTo(this._newChat({cwd, noFolder, review}));
        }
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
        this._syncFromSession(chat);
    }

    _delete(chat) {
        const wasActive = chat === this._active;
        this._remove(chat);
        this._store.save();
        if (wasActive) {
            this._active = null;
            const next = this._listed().filter(c => !c.empty).sort((a, b) => b.updated - a.updated)[0];
            this._switchTo(next ?? this._newChat());
        }
        this._showList(true);
    }

    _remove(chat) {
        this._store.remove(chat);
    }

    _listed() {
        return this._store.chats;
    }

    // Shows the conversation ('chat'), the chat list ('chats'), the folder list ('folders'), the branch
    // list ('branches'), the "New chat" menu ('new') or MCP servers, plugins and skills ('manage').
    _showBody(which) {
        this._body_name = which;
        this._showingList = which === 'chats';
        const views = {
            chat: () => this._active.view.actor,
            chats: () => this._list.actor,
            folders: () => this._folders.actor,
            branches: () => this._branches.actor,
            new: () => this._newMenu.actor,
            manage: () => this._manage.actor,
        };
        if (which === 'new')
            this._newMenu.update(this._sameFolderRow(), this._store.reviewRepo);
        this._body.remove_all_children();
        this._body.add_child(views[which]());
        this._refresh();
        if (which === 'chats') {
            this._list.focusSearch();
            this._loadSessions();
        }
        if (which === 'branches')
            this._branches.focusSearch();
    }

    // The first row of the "New chat" menu: where the same kind of chat would go.
    _sameFolderRow() {
        const chat = this._active;
        if (chat.noFolder)
            return {title: 'New chat without a folder', detail: '', tooltip: 'A plain conversation with no tools.'};
        if (chat.review)
            return {title: 'New chat in this repository', detail: chat.cwd.replace(GLib.get_home_dir(), '~'),
                tooltip: 'Another chat in the repository of this review (its own session).'};
        return {title: 'New chat in this folder', detail: this._chatCwd().replace(GLib.get_home_dir(), '~'),
            tooltip: 'Another chat in the folder this chat works in (its own session).'};
    }

    /** MCP servers, plugins and skills; `tab` null goes back to the chat. */
    _showManage(tab) {
        if (!tab) {
            this._showBody('chat');
            return;
        }
        this._showBody('manage');
        this._manage.show(tab);
    }

    _toggleNewMenu() {
        this._showBody(this._body_name === 'new' ? 'chat' : 'new');
    }

    _showList(show) {
        this._showBody(show ? 'chats' : 'chat');
    }

    /** The folder list: for a new chat's folder ('folder'), or for a repository to review ('repo'). */
    async _showFolders(show, mode = 'folder') {
        if (!show) {
            this._showBody('chat');
            return;
        }
        this._folderMode = mode;
        const repos = mode === 'repo';
        const current = repos ? this._store.reviewRepo : this._chatCwd();
        this._folders.update(await this._recentFolders(repos), current, {
            noFolder: !repos && this._active.noFolder,
            repos,
        });
        this._showBody('folders');
    }

    // The folder list: the folders the user picked (see ChatStore.folders), most recent first.
    // A repository choice offers only git repositories.
    async _recentFolders(repos) {
        // Only the folders the user picked: a folder in use is listed while it stays picked, so
        // removing it from the list really removes it.
        const unique = this._store.folders.filter(p => p !== CHAT_ONLY_DIR);
        const types = await Promise.all(unique.map(fileType));
        const folders = unique.filter((_, i) => types[i] === Gio.FileType.DIRECTORY);
        if (!repos)
            return folders;
        const git = await Promise.all(folders.map(f => fileType(GLib.build_filenamev([f, '.git']))));
        return folders.filter((_, i) => git[i] !== null);
    }

    // A folder chosen in the folder list or the file chooser: for a new chat, or a new review.
    _pickFolder(path) {
        if (this._folderMode === 'repo')
            this._selectRepo(path);
        else
            this._useFolder(path);
    }

    // The folder for this chat: while it is blank it just changes; once it has
    // started, Claude's session belongs to its folder, so a new chat is begun.
    _useFolder(path) {
        this._store.rememberFolder(path);
        // A project with PR reviews opens its latest review, the PR view, rather than a plain chat.
        const review = this._store.chats
            .filter(c => c.review && c.cwd === path && !c.empty)
            .sort((a, b) => b.updated - a.updated)[0];
        if (review) {
            this._switchTo(review);
            this._entry.grab_key_focus();
            return;
        }
        if (this._active.empty) {
            Object.assign(this._active, {noFolder: false, review: false, cwd: path});
            this._showBody('chat');
        } else {
            this._switchTo(this._newChat({cwd: path}));
        }
        this._entry.grab_key_focus();
    }

    // A plain conversation without a folder or tools (see Chat.noFolder).
    _useNoFolder() {
        if (this._active.empty) {
            Object.assign(this._active, {noFolder: true, review: false, cwd: null});
            this._showBody('chat');
        } else {
            this._switchTo(this._newChat({noFolder: true}));
        }
        this._entry.grab_key_focus();
    }

    // The popup holds a pointer grab, so it closes while the chooser is open.
    async _browseFolder() {
        this._host.release();
        try {
            const [path] = await pickFiles({folder: true});
            if (path)
                this._pickFolder(path);
        } catch (e) {
            Main.notifyError('Claude Dock', `Could not choose a folder: ${e.message}`);
        }
        this._host.reclaim();
    }

    _pin(chat) {
        chat.pinned = !chat.pinned;
        this._store.save();
        this._store.touch();
    }

    // A new chat that starts as a copy of `chat`, or only of the conversation up to the user message `item` and
    // Claude's answer to it: Claude Code forks the session when the copy gets its first message.
    async _fork(chat, item = null) {
        await chat.ensureLoaded();
        if (this._destroyed)
            return;
        if (!chat.sessionId || !chat.cwd || !chat.sessionKnown) {
            this._say('Nothing to fork yet: this chat has no conversation saved by Claude Code. Send a message first.');
            return;
        }
        if (chat.running) {
            this._say('Claude is still working in this chat. Wait for it to finish (or stop it), then fork it.');
            return;
        }
        let resumeAt = null;
        let end = chat.items.length;
        if (item) {
            try {
                resumeAt = (await chat.turnPoints(item)).after;
            } catch (e) {
                this._say(`Can't fork from this message: ${e.message}.`);
                return;
            }
            const next = chat.items.findIndex((i, n) => n > chat.items.indexOf(item) && i.kind === 'user');
            if (next >= 0)
                end = next;
        }
        if (this._destroyed)
            return;
        const copy = this._newChat({
            sessionId: chat.sessionId, cwd: chat.cwd, title: `Fork of ${chat.title || 'chat'}`.slice(0, 80),
            items: chat.items.slice(0, end).map(i => ({...i})), extraDirs: [...chat.extraDirs], options: {...chat.options},
            noFolder: chat.noFolder, context: end === chat.items.length && chat.context ? {...chat.context} : null,
            syncedAt: chat.syncedAt, lean: true, fork: true, resumeAt,
        });
        this._store.save();
        this._switchTo(copy);
    }

    // Fork from the user message `item`, and put the files back as that message's turn left them (Claude Code
    // restores them from its checkpoints). Asks first: it overwrites files, and the fork is made only if that worked.
    async _forkAndRewind(chat, item) {
        await chat.ensureLoaded();
        if (this._destroyed)
            return;
        if (chat.running) {
            this._say('Claude is still working in this chat. Wait for it to finish (or stop it), then fork and rewind.');
            return;
        }
        let points;
        try {
            points = await chat.turnPoints(item);
        } catch (e) {
            this._say(`Can't fork and rewind from this message: ${e.message}.`);
            return;
        }
        if (!points.next) {
            // The last message: the files are already as its turn left them.
            await this._fork(chat, item);
            this._say('That was the last message, so your files already are as it left them: this is just a fork.');
            return;
        }
        const card = this._sayActions('Fork here and put your files back as they were after Claude answered this ' +
            'message? Claude Code restores the files it created or edited with its edit tools since then (and ' +
            'removes the ones it created). Your own later changes to those files are overwritten, and changes ' +
            'made by commands Claude ran are not undone.', [
            {label: 'Fork and restore files', tooltip: 'Restore the files, then open the fork in a new chat.',
                run: async () => {
                    card.destroy();
                    if (chat.running) {
                        this._say('Claude started working in this chat meanwhile. Nothing was changed.');
                        return;
                    }
                    try {
                        await this._client.rewindFiles({workingDirectory: chat.cwd, sessionId: chat.sessionId, messageId: points.next});
                    } catch (e) {
                        this._say(`Claude Code could not restore the files, so nothing was forked: ${e.message}` +
                            (/checkpoint/i.test(e.message) ? ' Claude Code keeps file checkpoints only for work done ' +
                                'after this feature was added here, or in the terminal or VS Code.' : ''));
                        return;
                    }
                    await this._fork(chat, item);
                    this._say('Your files are back as they were after this answer, and this chat continues from there.');
                }},
            {label: 'Cancel', tooltip: 'Change nothing.', run: () => card.destroy()},
        ]);
    }

    // Goes back to before the user message `item`, which returns to the box to change and send again.
    async _rewind(chat, item) {
        if (chat.running) {
            this._say('Claude is still working in this chat. Stop it first (or wait), then rewind.');
            return;
        }
        let points;
        try {
            points = await chat.turnPoints(item);
        } catch (e) {
            this._say(`Can't rewind to this message: ${e.message}.`);
            return;
        }
        if (this._destroyed || chat.running)
            return;
        const removed = chat.items.slice(chat.items.indexOf(item));
        const edited = removed.some(i => i.kind === 'tool' && ['Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'Bash'].includes(i.name));
        const text = [item.text, this._active === chat ? this._entry.get_text().trim() : chat.draft.trim()].filter(Boolean).join('\n\n');
        const attached = (item.attachments ?? []).length > 0;
        chat.rewindTo(item, points.before);
        chat.draft = text;
        if (this._active === chat) {
            this._showBody('chat');
            this._entry.set_text(text);
            this._entry.clutter_text.set_cursor_position(-1);
            this._entry.grab_key_focus();
        }
        this._say('Rewound to before that message; it is in the box to change and send again.' +
            (attached ? ' Its attachments are not restored: attach them again.' : '') +
            (edited ? ' Files or commands from the removed part are not undone.' : '') +
            ' Claude Code still has the longer conversation (see "From Claude Code" in the chat list).');
        this._store.save();
    }

    _rename(chat, title) {
        chat.title = title;
        if (!chat.empty)
            this._store.save();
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
                    this._inTerminal([`/${name}`]).catch(e => this._say(`/${name} failed: ${e.message}`));
                } else {
                    this._runCommand(name, argument.trim())?.catch(e =>
                        this._say(`/${name} failed: ${e.message}`));
                }
            } catch (e) {
                this._say(`/${name} failed: ${e.message}`);
            }
            return;
        }

        // A pull request or compare link starts a review, prepared first (see _startLinkReview).
        const link = parsePrLink(prompt);
        if (link && !chat.running) {
            this._entry.set_text('');
            this._setAttachments([]);
            if (this._body_name !== 'chat')
                this._showBody('chat');
            this._startLinkReview(prompt, link, attachments);
            return;
        }
        // A link starts a review, which can't wait in the queue.
        if ((!prompt && attachments.length === 0) || (link && chat.running))
            return;
        this._entry.set_text('');
        chat.draft = '';
        this._setAttachments([]);
        if (this._body_name !== 'chat')
            this._showBody('chat');
        this._send(chat, prompt, attachments);
    }

    // Sends a message in `chat` with the popup's settings for it.
    _send(chat, prompt, attachments) {
        chat.cwd ??= this._workingDirectory();
        return chat.enqueue(prompt, attachments, this._client, {
            model: this._option('model'),
            effort: this._option('effort'),
            permissionMode: this._option('permissionMode'),
            // A review reads the repository, so it needs the tools quick mode takes away.
            quick: !this._review && this._settings.get_boolean('quick-mode'),
            onRateLimit: info => this._planUsage.fromRateLimit(info),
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
            this._host.release();
            this._openPreferences();
            return;
        case 'exit':
            this._host.close();
            return;
        case 'reload':
            this._host.close();
            return this._reload();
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
            return this._inTerminal(chat.sessionId ? ['--resume', chat.sessionId] : []);
        case 'setup':
            return this._setup(argument);
        case 'copy':
            if (!chat.lastReply) {
                this._say('There is no reply to copy yet.');
                return;
            }
            St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, chat.lastReply);
            this._say('Copied the last reply.');
            return;
        case 'export':
            return this._share(chat, 'copy');
        case 'rename':
            if (!argument) {
                this._openCommand('rename');
                return;
            }
            chat.title = argument;
            if (!chat.empty)
                this._store.save();
            this._refresh();
            return;
        case 'vscode':
            return this._openInVSCode();
        case 'folder':
            if (argument === 'none') {
                this._useNoFolder();
                return;
            }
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
                chat.noFolder ? 'Folder: none (a plain conversation without tools)' : `Folder: ${cwd}`,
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
        case 'mcp':
        case 'plugin':
        case 'plugins':
        case 'skills':
            this._showManage(name === 'mcp' ? 'mcp' : name === 'skills' ? 'skills' : 'plugins');
            return;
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

    // Moves a chat (the current one by default) to VS Code, in that chat's own folder and
    // session. A chat that is still working is interrupted first and waited for: while it
    // runs it owns its session, and resuming the session elsewhere would mix two writers.
    // Interrupting loses nothing; Claude Code saves what it has, and the resumed session
    // knows where it stopped.
    async _openInVSCode(chat = this._active) {
        if (this._opening)
            return;
        const wasWorking = chat.running;
        // What goes in VS Code's message box: "continue" for a chat that was working,
        // otherwise the text typed for it and not sent, which moves along.
        const isActive = chat === this._active;
        const typed = (isActive ? this._entry.get_text() : chat.draft).trim();
        this._opening = true;
        try {
            if (wasWorking) {
                chat.note('Interrupting Claude so this chat can move to VS Code…');
                chat.stop();
                await chat.whenIdle();
            }
            this._host.release();
            if (chat.noFolder)
                GLib.mkdir_with_parents(CHAT_ONLY_DIR, 0o700);
            await openInVSCode({
                cwd: this._chatCwd(chat),
                extraDirs: chat.extraDirs,
                sessionId: chat.sessionId,
                prompt: wasWorking ? CONTINUE_PROMPT : typed,
            });
            if (!wasWorking && typed) {
                if (isActive)
                    this._entry.set_text('');
                chat.draft = '';
            }
            if (!chat.empty)
                chat.note('Opened in VS Code. Work in one place at a time: this chat and VS Code share one session.');
        } catch (e) {
            Main.notifyError('Claude Dock', `Could not open VS Code: ${e.message}`);
        } finally {
            this._opening = false;
        }
    }

    // Opens a folder in VS Code with a new Claude conversation there (the folder list's VS Code button).
    async _openFolderInVSCode(path) {
        if (this._opening)
            return;
        this._opening = true;
        try {
            this._host.release();
            await openInVSCode({cwd: path});
        } catch (e) {
            Main.notifyError('Claude Dock', `Could not open VS Code: ${e.message}`);
        } finally {
            this._opening = false;
        }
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
            this._store.save();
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
        this._host.release();
    }

    // Shows a note in the current chat without saving it.
    // The share choices under `button`: the chat is Markdown on the clipboard (with or without what Claude ran) or a file.
    _shareMenu(chat, button) {
        menuUnder(button, [
            ['Copy for an AI (with commands and output)', () => this._share(chat, 'copy')],
            ['Copy the messages only', () => this._share(chat, 'messages')],
            ['Save as a Markdown file', () => this._share(chat, 'save')],
        ]);
    }

    async _share(chat, how) {
        try {
            await chat.ensureLoaded(); // a chat opened from the list may still be in Claude Code's file
            if (chat.empty) {
                Main.notify('Claude Dock', 'This chat is empty, so there is nothing to share.');
                return;
            }
            const text = shareMarkdown(chat, {
                tools: how !== 'messages',
                folder: chat.noFolder ? null : this._chatCwd(chat),
                model: modelLabel(chat.options?.model || chat.model),
                sessionId: chat.sessionId,
            });
            if (how === 'save') {
                const dir = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOWNLOAD) ?? GLib.get_home_dir();
                const path = GLib.build_filenamev([dir, shareFileName(chat)]);
                await writeText(path, text);
                Main.notify('Claude Dock', `Saved the chat to ${path.replace(GLib.get_home_dir(), '~')}`);
                return;
            }
            St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, text);
            Main.notify('Claude Dock', how === 'copy'
                ? 'Copied the chat as Markdown. Paste it into any AI to continue there.'
                : 'Copied the messages as Markdown.');
        } catch (e) {
            Main.notifyError('Claude Dock', `Could not share the chat: ${e.message}`);
        }
    }

    _say(text) {
        if (this._body_name !== 'chat')
            this._showBody('chat');
        this._active.view.addNotice(text, 'info');
    }

    async _inTerminal(args) {
        openInTerminal(this._chatCwd(), [...await this._client.command(), ...args]);
        this._host.release();
    }

    // /setup: what Claude Dock needs, and (with "install") Claude Code's installer in a terminal.
    async _setup(argument) {
        if (argument === 'install') {
            openInTerminal(GLib.get_home_dir(), INSTALL_ARGV);
            this._host.release();
            this._sayActions('The installer is running in a terminal: it installs Claude Code, then lets you ' +
                'choose how to sign in. When it has finished, check again.', [this._checkAgain()]);
            return;
        }
        await this._checkSetup();
    }

    _checkAgain() {
        return {label: 'Check again', tooltip: 'Looks again after you have installed Claude Code or signed in.',
            run: () => this._checkSetup()};
    }

    // Looks at what the extension needs and tells the active chat, with buttons for what to do about it.
    // With `onlyProblems`, says nothing when all is well.
    async _checkSetup({onlyProblems = false} = {}) {
        let argv = null;
        let problem = null;
        try {
            argv = await this._client.command({fresh: true});
        } catch (e) {
            // "Not found" is what the report says anyway; a bad Settings value is not.
            problem = e.notFound ? null : e.message;
        }
        const report = await checkSetup(argv, {hasVSCode: Boolean(findVSCode()), hasTerminal: Boolean(findTerminal())});
        if (this._destroyed || (onlyProblems && !needsAttention(report)))
            return;
        const actions = [];
        if (!report.argv) {
            actions.push({label: 'Install Claude Code, then sign in', run: () => this._setup('install'),
                tooltip: 'Runs Anthropic\'s installer in a terminal, then lets you choose how to sign in.'});
        } else if (report.signedIn === false) {
            for (const method of AUTH_METHODS) {
                actions.push({label: method.label, tooltip: method.tooltip, run: async () => {
                    await this._inTerminal(method.args);
                    this._sayActions('Finish signing in in the terminal, then check again.', [this._checkAgain()]);
                }});
            }
            actions.push({label: 'Use an API key or a cloud provider…', run: () => this._say(API_KEY_HELP),
                tooltip: 'Shows how to give Claude Code an API key, or use Amazon Bedrock or Google Vertex AI.'});
        }
        if (needsAttention(report))
            actions.push(this._checkAgain());
        if (actions.length > 0)
            this._sayActions(describeSetup(report, problem), actions);
        else
            this._say(describeSetup(report, problem));
    }

    // Like _say, with a button for each of `actions` ({label, tooltip, run}).
    _sayActions(text, actions) {
        if (this._body_name !== 'chat')
            this._showBody('chat');
        return this._active.view.addActions(text, actions);
    }

    // Claude Code's sessions for the folders in use, listed under the chats (made in VS Code or the terminal).
    async _loadSessions() {
        const token = ++this._sessionsToken;
        const known = new Set(this._store.chats.map(c => c.sessionId).filter(Boolean));
        const folders = [...new Set([...this._store.folders, ...this._store.chats.map(c => c.cwd).filter(Boolean)])]
            .filter(folder => folder !== CHAT_ONLY_DIR);
        const sessions = await listSessions(folders, {skip: known});
        if (!this._destroyed && token === this._sessionsToken && this._body_name === 'chats')
            this._list.update(this._listed(), this._active.id, sessions);
    }

    // Opens a Claude Code session as a chat here; it stays the same session.
    async _openSession(session) {
        let loaded;
        try {
            loaded = await loadSession(session.cwd, session.id);
        } catch (e) {
            this._say(`Could not open that conversation: ${e.message}`);
            return;
        }
        const chat = this._store.create({
            sessionId: session.id, cwd: session.cwd, title: session.title, items: loaded.items,
            updated: session.updated, syncedAt: session.updated, lean: true,
        });
        this._store.save();
        this._switchTo(chat);
    }

    // If the chat's session was continued elsewhere (VS Code, the terminal) since it was last
    // here, shows it as Claude Code has it now.
    async _syncFromSession(chat) {
        if (!chat.sessionId || !chat.cwd || chat.running)
            return;
        // A chat whose conversation is still in Claude Code's file: read it now.
        if (!chat.loaded) {
            await chat.ensureLoaded();
            if (this._active === chat && this._body_name === 'chat' && !this._destroyed)
                this._showBody('chat');
            return;
        }
        // A fork still points at the original's file, which it must not take its items from.
        if (chat.fork)
            return;
        const changed = await sessionUpdated(chat.cwd, chat.sessionId);
        if (!changed || this._destroyed || chat.running || changed <= (chat.syncedAt ?? chat.updated) + SYNC_TOLERANCE_MS)
            return;
        let loaded;
        try {
            loaded = await loadSession(chat.cwd, chat.sessionId);
        } catch {
            return;
        }
        if (chat.running || this._destroyed)
            return;
        chat.replaceItems(loaded.items, changed);
        chat.updated = changed;
        this._store.save();
        if (this._active === chat && this._body_name === 'chat')
            this._showBody('chat');
    }

    // Where `chat` (the active one by default) runs.
    _chatCwd(chat = this._active) {
        if (chat.noFolder)
            return CHAT_ONLY_DIR;
        return chat.cwd ?? this._workingDirectory();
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
            cliCommands: this._store.cliCommands ?? {},
            files: this._files,
        });
        if (request === this._suggestRequest && !this._destroyed)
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
                Main.notifyError('Claude Dock', `Could not attach files: ${e.message}`));
        }
        if (viaEnter && item.submit)
            this._ask();
    }

    // The popup holds a pointer grab, so it closes while the chooser is open.
    async _pickFiles() {
        this._host.release();
        try {
            await this._attachPaths(await pickFiles());
        } catch (e) {
            Main.notifyError('Claude Dock', `Could not attach files: ${e.message}`);
        }
        this._host.reclaim();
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
                    Main.notifyError('Claude Dock', `Could not attach files: ${e.message}`));
            });
            return true;
        }
        const isText = types.some(t => t.startsWith('text/plain') || t === 'UTF8_STRING');
        if (!isText && types.includes('image/png')) {
            clipboard.get_content(St.ClipboardType.CLIPBOARD, 'image/png', async (_c, bytes) => {
                this._pastedImages++;
                try {
                    const attachment = await attachmentFromImageBytes(bytes, `Pasted image ${this._pastedImages}.png`);
                    if (!this._destroyed)
                        this._setAttachments([...this._attachments, attachment]);
                } catch (e) {
                    Main.notifyError('Claude Dock', `Could not attach the image: ${e.message}`);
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
        const shown = this._recall.step(direction, text, recentPrompts(this._store.chats));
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
        this._host.hide();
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
            Main.notifyError('Claude Dock', `Could not take the screenshot: ${e.message}`);
        } finally {
            this._screenshotting = false;
            if (!this._destroyed)
                this._host.reclaim();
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
        if (this._destroyed)
            return;
        if (!this._active.empty)
            this._switchTo(this._newChat());
        else
            this._showBody('chat');
        if (text?.trim())
            this._setAttachments([...this._attachments, attachmentFromText(text, label)]);
        else
            this._say('Nothing is selected and the clipboard is empty. Select some text first.');
        this._host.reclaim();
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

    _setAttachments(attachments) {
        this._attachments = attachments;
        this._updateSend();
        this._chips.set(attachments.map(a => attachmentChip(a, () => {
            this._setAttachments(this._attachments.filter(x => x !== a));
            this._entry.grab_key_focus();
        })));
    }
    // ---- Reviews: the review bar shows above any chat whose folder is a git repository ----

    _updateReviewBar() {
        if (!this._reviewBar)
            return;
        const {repo, status, source, base, busy, message} = this._reviewState;
        this._reviewBar.update({repo, status, source: source ?? status?.branch ?? null, target: base, busy, message});
    }

    // The folder in view changed: the bar shows if it is a git repository.
    _setRepo(path) {
        const state = this._reviewState;
        Object.assign(state, {path, repo: null, status: null, branches: [], choices: [], source: null, base: null,
            remoteHeads: [], message: null, request: state.request + 1});
        if (path)
            this._resolveRepo(path);
        this._updateReviewBar();
    }

    async _resolveRepo(path) {
        const repo = await isRepository(path);
        if (this._destroyed || this._reviewState.path !== path || !repo)
            return;
        this._reviewState.repo = path;
        // The welcome's starters depend on whether this is a repository.
        this._active.view.setWelcome(this._welcomeFor(this._active), prompt => this._useStarter(prompt));
        this._reviewRefresh();
    }

    // Reads the repository: its checked-out branch and how it stands, and all its branches.
    async _reviewRefresh() {
        const state = this._reviewState;
        const repo = state.repo;
        if (!repo) {
            this._updateReviewBar();
            return;
        }
        const request = ++state.request;
        try {
            const [status, branches] = await Promise.all([repoStatus(repo), listBranches(repo)]);
            if (request !== state.request || this._destroyed)
                return;
            Object.assign(state, {status, branches, choices: branchChoices(branches)});
        } catch (e) {
            if (request !== state.request || this._destroyed)
                return;
            Object.assign(state, {status: null, choices: []});
            state.message = {text: e.message, error: true};
        }
        this._updateReviewBar();
    }

    // Runs a git operation with a "busy" label, shows how it went, and reads the repository again.
    // Resolves to whether it succeeded.
    async _reviewRun(label, operation) {
        const state = this._reviewState;
        if (state.busy || !state.repo)
            return false;
        state.busy = label;
        state.message = null;
        this._updateReviewBar();
        let ok = true;
        try {
            state.message = {text: (await operation()) ?? 'Done.', error: false};
        } catch (e) {
            ok = false;
            state.message = {text: e.message, error: true};
        }
        state.busy = null;
        if (this._destroyed)
            return ok;
        await this._reviewRefresh();
        return ok;
    }

    // A new review chat in the repository at `path`, which becomes the remembered review repository.
    async _selectRepo(path) {
        if (!await isRepository(path)) {
            this._say(`${path} is not a git repository.`);
            return;
        }
        this._store.rememberReviewRepo(path);
        this._switchTo(this._newChat({cwd: path, review: true}));
        this._entry.grab_key_focus();
    }

    // The branch list: the Source (the branch with the changes) or the Target (the one they go into).
    _showBranches(purpose) {
        if (this._body_name === 'branches' && this._branchPurpose === purpose) {
            this._showBody('chat');
            return;
        }
        const {branches = [], status, source, base, remoteHeads} = this._reviewState;
        this._branchPurpose = purpose;
        if (purpose === 'source') {
            // Every branch on origin once Fetch has listed them; the ones not downloaded yet come down at Review.
            this._branches.update(sourceChoices(branches, remoteHeads)
                .map(c => ({label: c.label, detail: c.detail, value: c, remote: c.remote})), 'source', source ?? status?.branch);
        } else {
            const refs = [...new Set(branches.map(b => b.remote ? `${b.remote}/${b.name}` : b.name))];
            this._branches.update(refs.map(ref => ({label: ref, detail: '', value: ref})), 'target', base);
        }
        this._showBody('branches');
    }

    // Choosing only records the choice: Review updates the branches and checks the Source out.
    _pickBranch(item, purpose) {
        const state = this._reviewState;
        this._showBody('chat');
        if (purpose === 'target')
            state.base = item.value;
        else
            state.source = item.value.name;
        state.message = null;
        this._updateReviewBar();
    }

    // Updates Source and Target (fast-forward only), checks the Source out, then starts the review in a chat of
    // its own: on the pull request if there is one, otherwise reported in the chat.
    _startReview() {
        const state = this._reviewState;
        const head = state.source ?? state.status?.branch;
        if (!state.repo || state.busy)
            return;
        if (!head) {
            this._say('Choose the Source branch first: the one with the changes.');
            return;
        }
        if (!state.base) {
            this._say('Choose the Target branch first: the one the changes go into.');
            return;
        }
        const base = state.base.replace(/^origin\//, '');
        if (head === base) {
            state.message = {text: 'Source and Target are the same branch: choose two different ones.', error: true};
            this._updateReviewBar();
            return;
        }
        const chat = this._active.empty && !this._active.running
            ? this._active : this._newChat({cwd: state.repo, review: true});
        if (chat !== this._active)
            this._switchTo(chat);
        chat.review = true;
        chat.title = `Review: ${head} → ${base}`;
        this._reviewRun(`Updating ${base} and ${head}…`, async () => {
            await prepareBranches(state.repo, {base, head});
            return 'Both branches are up to date.';
        }).then(async ok => {
            if (!ok || this._destroyed)
                return;
            const pr = await findPr(state.repo, head, base);
            const message = reviewPrompt(head, base, pr, pr ? await projectReviewer(state.repo) : null, {noPr: pr === null});
            if (pr === null)
                chat.note('There is no open pull request for these branches yet, so nothing is posted on GitHub: ' +
                    'the problems are listed here for you to fix.');
            await this._send(chat, message, []);
            this._offerNextSteps(chat, {head, base, pr});
        });
    }

    // After a review: what the user is likely to do next, as buttons under the findings.
    _offerNextSteps(chat, {head, base, pr}) {
        if (this._destroyed || !chat.lastReply)
            return;
        const actions = [
            {label: 'Fix these issues', tooltip: 'Asks Claude to fix the problems it just listed, in this chat. With the ' +
                'default permission mode it asks before changing a file, and it does not commit or push.',
            run: () => this._send(chat, 'Now fix the problems you listed in this review, starting with the most serious. ' +
                `Work in the checked-out branch (${head}), make the smallest change that fixes each one, and run the ` +
                'project\'s tests if it has any. Do not commit or push: tell me what you changed.', [])},
            {label: 'Open in VS Code', tooltip: 'Opens this repository in VS Code and continues this conversation in ' +
                'its Claude panel, to fix things there.',
            run: () => this._openInVSCode(chat)},
            {label: 'Copy the review', tooltip: 'Copies Claude\'s findings as text, for a message or a ticket.',
                run: () => St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, chat.lastReply)},
            {label: 'Review again', tooltip: 'Updates both branches and reviews them again, for example after fixing.',
                run: () => this._startReview()},
        ];
        if (pr === null) {
            actions.splice(2, 0, {label: 'Create a pull request', tooltip: 'Asks Claude to open a pull request from the ' +
                'Source into the Target with `gh pr create`. It shows you the title and description first.',
            run: () => this._send(chat, `Create a pull request from ${head} into ${base} with \`gh pr create --base ${base} ` +
                `--head ${head}\`. Write a clear title and description from the changes and this review. Show me the ` +
                'title and description before you create it, and push the branch first if it is not on origin.', [])});
        }
        chat.view.addActions(pr === null
            ? 'The review is above. What next? Nothing has been posted or changed.'
            : 'The review is above (and posted on the pull request). What next?', actions);
    }

    // A pasted pull request or compare link: the branches are prepared (the repository is copied to a
    // temporary folder when it isn't on this computer), then the review is sent. That copy is removed
    // when the review is done.
    async _startLinkReview(prompt, link, attachments) {
        const chat = this._active.empty ? this._active : this._newChat({review: true});
        if (chat !== this._active)
            this._switchTo(chat);
        chat.review = true;
        chat.note(`Preparing the review of ${link.url}: its branches are updated first.`);
        let prepared;
        try {
            prepared = await prepareLink(link, [this._store.reviewRepo, ...this._store.folders]);
        } catch (e) {
            chat.note(`Could not prepare the review: ${e.message}`);
            return;
        }
        const {cwd, base, head, temp} = prepared;
        // A compare link has no pull request number; there may still be one for these branches.
        const pr = prepared.pr ?? await findPr(cwd, head, base);
        if (!temp) {
            this._store.rememberFolder(cwd);
            this._store.rememberReviewRepo(cwd);
        }
        chat.title = `Review: ${head} → ${base}`;
        chat.cwd = cwd;
        this._refresh();
        const reviewer = pr ? await projectReviewer(cwd) : null;
        let message = reviewPrompt(head, base, pr, reviewer, {noPr: pr === null});
        // A repository's own command takes only the target as its argument, so nothing is added to it.
        if (prompt && !message.startsWith('/'))
            message += `\n\nThe message with the link: ${prompt}`;
        const sent = this._send(chat, message, attachments);
        // A copy that is about to be removed can't be fixed in; otherwise the usual next steps.
        if (temp)
            sent.finally(() => this._endLinkReview(chat, temp));
        else
            sent.then(() => this._offerNextSteps(chat, {head, base, pr}));
    }

    // Removes a review's temporary copy once the review is done. The chat keeps its messages, but a
    // follow-up would find no code, so it starts a new session.
    async _endLinkReview(chat, temp) {
        try {
            await removeCopy(temp);
        } catch (e) {
            console.warn(`Claude Dock: could not remove ${temp}: ${e.message}`);
        }
        if (this._destroyed)
            return;
        chat.cwd = null;
        chat.sessionId = null;
        chat.note('The review copy was removed now that the review is done. To ask about the code again, ' +
            'paste the link again.');
        this._refresh();
    }

    _cycleMode() {
        const current = MODES.findIndex(([value]) => value === this._option('permissionMode'));
        this._setOption('permissionMode', MODES[(current + 1) % MODES.length][0]);
    }

    _workingDirectory() {
        return this._settings.get_string('working-directory') || GLib.get_home_dir();
    }

    // Brings the header, list, send button and footer up to date.
    _refresh() {
        if (this._destroyed || !this._active)
            return;
        const chat = this._active;
        // The review bar follows the chat's folder: it shows wherever that is a git repository.
        const path = chat.noFolder ? null : this._chatCwd(chat);
        if (path !== this._reviewState.path)
            this._setRepo(path);
        this._titleLabel.text = chat.title || 'New chat';
        this._titleArrow.icon_name = this._showingList ? 'pan-up-symbolic' : 'pan-down-symbolic';
        if (this._showingList)
            this._list.update(this._listed(), chat.id);

        this._updateSend();
        this._shareButton.visible = !chat.empty;

        const mode = this._option('permissionMode');
        this._modeButton.label = MODES.find(([value]) => value === mode)?.[1] ?? mode;
        this._modelButton.label = modelLabel(this._option('model') || chat.model) || 'Default model';
        this._effortButton.label = effortLabel(this._option('effort'));
        // Quick mode is for chats with tools: a chat without a folder never has them, a review needs them.
        this._quickButton.visible = !chat.noFolder && !this._review;
        // Claude Code compacts on its own near the limit; highlight when it's close.
        this._contextLabel.text = formatContext(chat.context, {short: true});
        const full = chat.context?.window ? chat.context.tokens / chat.context.window : 0;
        if (full >= 0.8)
            this._contextLabel.add_style_class_name('qa-context-high');
        else
            this._contextLabel.remove_style_class_name('qa-context-high');
        this._folderLabel.text = chat.noFolder ? 'No folder' : this._chatCwd().replace(GLib.get_home_dir(), '~');
        chat.view.setWelcome(this._welcomeFor(chat), prompt => this._useStarter(prompt));
        this._updateReviewBar();
    }

    // What a blank chat of this kind shows: a short welcome, with prompts to start from.
    _welcomeFor(chat) {
        if (chat.review) {
            return {title: 'Review changes',
                text: 'Choose the Source (the branch with the changes) and the Target (the branch they go into) ' +
                    'above, then press Review. With a pull request open for them, Claude comments on it; without ' +
                    'one, it lists the problems here and you can have them fixed. Or ask about anything in the repository.'};
        }
        if (chat.noFolder) {
            return {title: 'Just chat',
                text: 'A plain conversation for learning or thinking something through. Claude can\'t read your ' +
                    'files or run anything here, so it answers quickly.',
                starters: [
                    {label: 'Explain something simply', prompt: 'Explain this to me simply: '},
                    {label: 'Help me write a message', prompt: 'Help me write a message about '},
                    {label: 'Brainstorm ideas', prompt: 'Help me brainstorm ideas for '},
                ]};
        }
        const asks = this._option('permissionMode') === 'manual';
        return {
            title: 'What can I help with?',
            text: 'Ask a question or give Claude a task in this folder. It can read your files and run commands' +
                `${asks ? ', and it asks you before it changes anything.' : '.'}`,
            tip: 'Type / for commands and @ to mention a file. Your chats also appear in Claude Code, ' +
                'in VS Code and the terminal.',
            starters: [
                {label: 'Explain this project', prompt: 'Explain what this project does and how it is organised.'},
                // A repository has changes to commit; three chips is what fits in a row.
                this._reviewState.repo
                    ? {label: 'Commit message', prompt: 'Write a commit message for my uncommitted changes (the ' +
                        'staged ones if any are staged). Only write it; do not commit.'}
                    : {label: 'Find improvements', prompt: 'Look through this project and suggest the three most worthwhile improvements.'},
                {label: 'Recent changes', prompt: 'Summarise my recent git changes in plain language.'},
            ],
        };
    }

    // A starter on the welcome fills the message box; the user decides whether to send it.
    _useStarter(prompt) {
        this._entry.set_text(prompt);
        this._entry.clutter_text.set_cursor_position(-1);
        this._entry.grab_key_focus();
    }

    destroy() {
        this._destroyed = true;
        this._unsubscribe();
        this._settings.disconnect(this._settingsChangedId);
        for (const id of [this._planTimerId, this._focusIdleId, this._suggestIdleId]) {
            if (id)
                GLib.source_remove(id);
        }
        this._planTimerId = this._focusIdleId = this._suggestIdleId = 0;
        this._saveDraft();
        this._body.remove_all_children();
        this._list.actor.destroy();
        this._folders.actor.destroy();
        this._manage.actor.destroy();
        this._branches.actor.destroy();
        this.actor.destroy();
    }
}
