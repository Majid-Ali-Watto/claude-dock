// The popup's contents: header, plan usage, the review bar, the body (the conversation, or the chat,
// folder, branch, "New chat" or MCP/plugins/skills screen) and the message box. Chats live in the shared
// ChatStore. ChatPanel holds the chat in view and what the body shows; its parts do the rest:
//   Composer          the message box and its toolbar (composer.js)
//   ChatActions       fork, rewind, share, VS Code (chatActions.js)
//   ReviewController  the review bar and PR reviews (review/reviewController.js)
//   SetupAssistant    /setup and the sign-in card (setupAssistant.js)
//   runLocalCommand   the / commands the popup handles itself (localCommands.js)
// The parts use the panel's public members (those without a leading underscore).
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {CHAT_ONLY_DIR} from '../../chat/chat.js';
import {pickFiles} from '../../chat/attachments.js';
import {effortLabel, modeLabel, modelLabel, nextMode} from '../../choices.js';
import {fileType} from '../../files.js';
import {parsePrLink} from '../../review.js';
import {findCommand, openInTerminal} from '../../commands/catalog.js';
import {listSessions, searchSessions} from '../../claude/sessions.js';
import {ReviewController} from '../review/reviewController.js';
import {ChatList} from '../views/chatList.js';
import {FolderList} from '../views/folderList.js';
import {ManageView} from '../views/manageView.js';
import {NewChatList} from '../views/newChatList.js';
import {PlanUsageView} from '../views/planUsageView.js';
import {setTooltip} from '../widgets/tooltip.js';
import {iconButton} from '../widgets/widgets.js';
import {readSelection} from './attachmentTray.js';
import {ChatActions} from './chatActions.js';
import {Composer} from './composer.js';
import {runLocalCommand} from './localCommands.js';
import {SetupAssistant} from './setupAssistant.js';
import {welcomeFor} from './welcome.js';

// How much of the screen's height the popup may take.
const MAX_SCREEN_SHARE = 0.7;

// Settings behind the per-chat options (a chat's own choice wins over these).
const OPTION_SETTINGS = {model: 'model', effort: 'effort', permissionMode: 'permission-mode'};

// Plan usage is refreshed every this many minutes while the popup is open; its times every minute.
const PLAN_REFRESH_MINUTES = 5;

export class ChatPanel {
    /**
     * The panel shows every chat. `host` is what it sits in: release() lets go of the keyboard
     * and pointer (for a dialog), reclaim() takes them back, hide() gets out of the way for a
     * screenshot, close() closes it, and `isActive` tells whether it is on screen.
     * `icons` are {send, stop, vscode, review}.
     */
    constructor({store, settings, client, planUsage, host, icons, openPreferences}) {
        this.store = store;
        this.settings = settings;
        this.client = client;
        this.host = host;
        this._planUsage = planUsage;
        this._openPreferences = openPreferences;
        this._planTimerId = 0;
        this._focusIdleId = 0;
        this._active = null;
        this._destroyed = false;
        this._sessionsToken = 0;
        this._openingSessions = new Set(); // session ids being read, so a second click doesn't make a second chat
        this._bodyName = 'chat'; // what the body shows (see showBody)
        this._folderMode = 'folder'; // what a pick in the folder list does: 'folder' or 'repo' (a review)

        this.actions = new ChatActions(this);
        this.setup = new SetupAssistant(this);
        this.review = new ReviewController(this);
        this.composer = new Composer({
            settings, store, host, icons,
            getChat: () => this._active,
            getCwd: () => this.chatCwd(),
            onSubmit: () => this._submit(),
            onCycleMode: () => this.setOption('permissionMode', nextMode(this.option('permissionMode'))),
        });

        const box = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'qa-box',
            x_expand: true,
        });
        this.actor = box;
        box.add_child(this._buildHeader(icons));
        // Plan usage: the 5-hour session and weekly limits, with reset times.
        this._planView = new PlanUsageView(() => this._planUsage.refresh());
        box.add_child(this._planView.actor);
        box.add_child(this.review.bar.actor);
        this._body = new St.BoxLayout({style_class: 'qa-body', x_expand: true, y_expand: true});
        this._buildBodyViews(icons);
        box.add_child(this._body);
        box.add_child(this.composer.suggestionsActor);
        box.add_child(this.composer.actor);

        this._settingsChangedId = this.settings.connect('changed', () => this.refresh());
        this._unsubscribe = this.store.subscribe((chat, finished, event, item) => this._chatChanged(chat, event, item));
        this.switchTo(this.newChat());
    }

    // ---- For the indicator ----

    /** The popup opened: refresh, keep plan usage current, and focus the box. */
    onShown() {
        if (this._destroyed)
            return;
        this._fitToScreen();
        this.refresh();
        this._syncFromSession(this._active); // it may have been continued in VS Code meanwhile
        this.setup.checkOnce();
        this.review.expire().catch(e => console.warn(`Claude Dock: ${e.message}`)); // the Shell runs for days
        // Plan usage: fetch if old, then keep the times (and now and then the numbers) current while it is on screen.
        if (this._planUsage.stale)
            this._planUsage.refresh();
        this._planView.update(this._planUsage);
        let ticks = 0;
        this._planTimerId ||= GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 60, () => {
            if (++ticks % PLAN_REFRESH_MINUTES === 0)
                this._planUsage.refresh();
            else
                this._planView.update(this._planUsage);
            return GLib.SOURCE_CONTINUE;
        });
        this._focusIdleId ||= GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._focusIdleId = 0;
            this.composer.focus();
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
        this.composer.focus();
    }

    /** True if `chat` is the one open here and this panel is on screen. */
    isShowing(chat) {
        return this._active === chat && this.host.isActive;
    }

    updatePlan(usage) {
        if (!this._destroyed)
            this._planView.update(usage);
    }

    /** Opens `chat` in the popup. */
    showChat(chat) {
        this.switchTo(chat);
    }

    /**
     * For the "ask about the selection" shortcut: attaches the text selected in the focused app (or,
     * if nothing is selected, the clipboard) to a new chat and opens the popup, ready for the question.
     */
    async askAboutSelection() {
        const {selected, copied} = await readSelection();
        if (this._destroyed)
            return;
        const [text, label] = selected?.trim() ? [selected, 'Selection'] : [copied, 'Clipboard'];
        if (!this._active.empty)
            this.switchTo(this.newChat());
        else
            this.showBody('chat');
        if (text?.trim())
            this.composer.attachText(text, label);
        else
            this.say('Nothing is selected and the clipboard is empty. Select some text first.');
        this.host.reclaim();
        this.composer.focus();
    }

    destroy() {
        this._destroyed = true;
        this._unsubscribe();
        this.settings.disconnect(this._settingsChangedId);
        for (const id of [this._planTimerId, this._focusIdleId]) {
            if (id)
                GLib.source_remove(id);
        }
        this._planTimerId = this._focusIdleId = 0;
        this._saveDraft();
        this.composer.destroy();
        this._body.remove_all_children();
        this._list.actor.destroy();
        this._folders.actor.destroy();
        this._manage.actor.destroy();
        this._newMenu.actor.destroy();
        this.review.destroy();
        this.actor.destroy();
    }

    // ---- For the panel's parts ----

    /** The chat in view. */
    get active() {
        return this._active;
    }

    /** What the body shows (see showBody). */
    get bodyName() {
        return this._bodyName;
    }

    /** True once the panel is gone: async work that finishes later must not touch it. */
    get destroyed() {
        return this._destroyed;
    }

    /** A chat with these fields (cwd, noFolder, review, …). The store keeps it once it has something in it. */
    newChat(fields = {}) {
        if (fields.cwd)
            this.store.rememberFolder(fields.cwd);
        return this.store.create(fields);
    }

    /** "New chat" in the same folder, repository or no-folder mode as the chat in view. */
    startChat() {
        if (this._active.empty) {
            this.showBody('chat');
        } else {
            const {cwd, noFolder, review} = this._active;
            this.switchTo(this.newChat({cwd, noFolder, review}));
        }
        this.composer.focus();
    }

    /** Shows `chat`, with its unsent text in the box. */
    switchTo(chat) {
        const previous = this._active;
        if (previous)
            previous.draft = this.composer.text;
        // Drop a blank chat when leaving it, so they don't pile up, unless
        // it holds unsent text (the chat list shows it as a draft).
        if (previous && previous !== chat && previous.empty && !previous.running && !previous.draft.trim())
            this.store.remove(previous);
        this._active = chat;
        this.composer.setText(chat.draft);
        this.showList(false);
        this.composer.focus();
        this._syncFromSession(chat);
    }

    /** Sends a message in `chat` with the popup's settings for it. */
    send(chat, prompt, attachments) {
        chat.cwd ??= this._workingDirectory();
        return chat.enqueue(prompt, attachments, this.client, {
            model: this.option('model'),
            // A key added by a newer version isn't in the schema a running Shell loaded: treat it as unset.
            fallbackModel: this.settings.settings_schema.has_key('fallback-model')
                ? this.settings.get_string('fallback-model') : '',
            effort: this.option('effort'),
            permissionMode: this.option('permissionMode'),
            // A review reads the repository, so it needs the tools quick mode takes away.
            quick: !chat.review && this.settings.get_boolean('quick-mode'),
            onRateLimit: info => this._planUsage.fromRateLimit(info),
        });
    }

    /** Shows a note in the chat in view without saving it. */
    say(text) {
        this._showConversation();
        this._active.view.addNotice(text, 'info');
    }

    /** Like say, with a button for each of `actions` ({label, tooltip, run}). Returns the card. */
    sayActions(text, actions) {
        this._showConversation();
        return this._active.view.addActions(text, actions);
    }

    /**
     * Shows the conversation ('chat'), the chat list ('chats'), the folder list ('folders'), the branch
     * list ('branches'), the "New chat" menu ('new') or MCP servers, plugins and skills ('manage').
     */
    showBody(which) {
        this._bodyName = which;
        const views = {
            chat: () => this._active.view.actor,
            chats: () => this._list.actor,
            folders: () => this._folders.actor,
            branches: () => this.review.branchList.actor,
            new: () => this._newMenu.actor,
            manage: () => this._manage.actor,
        };
        if (which === 'new')
            this._newMenu.update(this._sameFolderRow(), this.store.reviewRepo);
        this._body.remove_all_children();
        this._body.add_child(views[which]());
        this.refresh();
        if (which === 'chats') {
            this._list.focusSearch();
            this._loadSessions();
        }
        if (which === 'branches')
            this.review.branchList.focusSearch();
    }

    showList(show) {
        this.showBody(show ? 'chats' : 'chat');
    }

    /** MCP servers, plugins and skills; `tab` null goes back to the chat. */
    showManage(tab) {
        if (!tab) {
            this.showBody('chat');
            return;
        }
        this.showBody('manage');
        this._manage.show(tab);
    }

    /** The folder list: for a new chat's folder ('folder'), or for a repository to review ('repo'). */
    async showFolders(show, mode = 'folder') {
        if (!show) {
            this.showBody('chat');
            return;
        }
        this._folderMode = mode;
        const repos = mode === 'repo';
        const current = repos ? this.store.reviewRepo : this.chatCwd();
        this._folders.update(await this._recentFolders(repos), current, {
            noFolder: !repos && this._active.noFolder,
            repos,
        });
        this.showBody('folders');
    }

    /**
     * The folder for this chat: while it is blank it just changes; once it has
     * started, Claude's session belongs to its folder, so a new chat is begun.
     */
    useFolder(path) {
        this.store.rememberFolder(path);
        // A project with PR reviews opens its latest review, the PR view, rather than a plain chat.
        const review = this.store.chats
            .filter(c => c.review && c.cwd === path && !c.empty)
            .sort((a, b) => b.updated - a.updated)[0];
        if (review)
            this.switchTo(review);
        else
            this._changeBlankChat({noFolder: false, review: false, cwd: path}, {cwd: path});
        this.composer.focus();
    }

    /** A plain conversation without a folder or tools (see Chat.noFolder). */
    useNoFolder() {
        this._changeBlankChat({noFolder: true, review: false, cwd: null}, {noFolder: true});
        this.composer.focus();
    }

    rename(chat, title) {
        chat.title = title;
        if (!chat.empty)
            this.store.save();
        this.refresh();
    }

    /** Where `chat` (the one in view by default) runs. */
    chatCwd(chat = this._active) {
        if (chat.noFolder)
            return CHAT_ONLY_DIR;
        return chat.cwd ?? this._workingDirectory();
    }

    /** Model, effort and permission mode belong to a chat; Settings gives the defaults. */
    option(key) {
        return this._active.options[key] ?? this.settings.get_string(OPTION_SETTINGS[key]);
    }

    setOption(key, value) {
        this._active.options[key] = value;
        if (!this._active.empty)
            this.store.save();
        this.refresh();
    }

    /** Runs Claude Code with `args` in a terminal, in the folder of the chat in view. */
    async inTerminal(args) {
        openInTerminal(this.chatCwd(), [...await this.client.command(), ...args]);
        this.host.release();
    }

    openPreferences() {
        this.host.release();
        this._openPreferences();
    }

    /** Brings the header, the list, the review bar and the message box up to date. */
    refresh() {
        if (this._destroyed || !this._active)
            return;
        const chat = this._active;
        const showingList = this._bodyName === 'chats';
        // The review bar follows the chat's folder: it shows wherever that is a git repository.
        this.review.follow(chat.noFolder ? null : this.chatCwd(chat));
        this._titleLabel.text = chat.title || 'New chat';
        this._titleArrow.icon_name = showingList ? 'pan-up-symbolic' : 'pan-down-symbolic';
        if (showingList)
            this._list.update(this.store.chats, chat.id);
        this._shareButton.visible = !chat.empty;
        this._folderLabel.text = chat.noFolder ? 'No folder' : this.chatCwd().replace(GLib.get_home_dir(), '~');
        const mode = this.option('permissionMode');
        this.composer.update({
            mode,
            modeLabel: modeLabel(mode),
            model: modelLabel(this.option('model') || chat.model) || 'Default model',
            effort: effortLabel(this.option('effort')),
            // Quick mode is for chats with tools: a chat without a folder never has them, a review needs them.
            quickVisible: !chat.noFolder && !chat.review,
        });
        chat.view.setWelcome(welcomeFor(chat, {asks: mode === 'manual', isRepo: Boolean(this.review.repo)}), prompt => {
            // A starter fills the message box; the user decides whether to send it.
            this.composer.setText(prompt);
            this.composer.focus();
        });
    }

    // The popup grows with its content up to MAX_SCREEN_SHARE of its monitor's height; the conversation and
    // the lists scroll within what is left. Set on every open: the monitor or its scale may have changed.
    _fitToScreen() {
        const monitor = Main.layoutManager.findMonitorForActor(this.actor) ?? Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this.actor.style = `max-height: ${Math.round(monitor.height * MAX_SCREEN_SHARE / scale)}px;`;
    }

    // ---- Building ----

    // Header: the chat in view (click for the chat list), its folder, share, VS Code, new chat, MCP, settings.
    _buildHeader(icons) {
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
        titleButton.connect('clicked', () => this.showList(this._bodyName !== 'chats'));
        setTooltip(titleButton, () => this._bodyName === 'chats'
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
        folderButton.connect('clicked', () => this.showFolders(this._bodyName !== 'folders'));
        setTooltip(folderButton, () => {
            if (this._active.noFolder) {
                return 'No folder: a plain conversation. Claude has no tools here (it cannot read files or run ' +
                    'commands), so it costs far fewer tokens. Click to pick a folder for a new chat instead.';
            }
            const where = this._active.empty
                ? 'Click to choose another; it applies to this new chat.'
                : 'This chat keeps the folder it started in; choosing another folder starts a new chat.';
            return `Working folder: ${this.chatCwd()}\nClaude Code runs here: it reads files and runs ` +
                `commands in this folder, and @ suggests files from it. ${where} ` +
                'The folder new chats start in is set in Settings.';
        });
        header.add_child(folderButton);
        this._shareButton = iconButton('send-to-symbolic', 'Share chat',
            () => this.actions.shareMenu(this._active, this._shareButton), '',
            'Share this chat: copy it as Markdown for another person or any AI (Claude, ChatGPT, …), with ' +
            'what Claude ran and its output, or only the messages, or save it as a file.');
        header.add_child(this._shareButton);
        const vscodeButton = iconButton('text-x-generic-symbolic', 'Open in VS Code', () => this.actions.openInVSCode(), '',
            'Continue this chat in VS Code: its folder opens there and this session resumes in the Claude panel, ' +
            'with the whole conversation. If Claude is still working it is interrupted first (nothing is lost), ' +
            'and a "Continue" message is filled in for you to send with Enter.');
        vscodeButton.child.gicon = icons.vscode;
        header.add_child(vscodeButton);
        // "+": where the next chat goes (the same folder, another folder, or a repository to review).
        header.add_child(iconButton('list-add-symbolic', 'New chat',
            () => this.showBody(this._bodyName === 'new' ? 'chat' : 'new'), '',
            'New chat or review: start a new chat in this folder, in another folder, or review a repository\'s ' +
            'branch. Each is a chat of its own, in the chat list.'));
        header.add_child(iconButton('application-x-addon-symbolic', 'Claude Code setup',
            () => this.showManage(this._bodyName !== 'manage' ? 'mcp' : null), '',
            'MCP servers, plugins, skills and agents: add, remove and sign in to the tools Claude can use. ' +
            'The changes apply to Claude Code everywhere (terminal and VS Code too). Also its memory files, ' +
            'hooks and the sessions running now.'));
        header.add_child(iconButton('emblem-system-symbolic', 'Settings', () => this.openPreferences(), '',
            'Settings: default model, effort, permission mode, quick mode and working folder'));
        return header;
    }

    // The screens the body can show besides the conversation.
    _buildBodyViews(icons) {
        this._list = new ChatList({
            onSelect: chat => this.switchTo(chat),
            onSelectSession: session => this._openSession(session),
            onDelete: chat => this._delete(chat),
            onRename: (chat, title) => this.rename(chat, title),
            onOpenInVSCode: chat => this.actions.openInVSCode(chat),
            onShare: (chat, button) => this.actions.shareMenu(chat, button),
            onFork: chat => this.actions.fork(chat),
            onPin: chat => this._pin(chat),
            vscodeIcon: icons.vscode,
            searchSessions,
        });
        this._manage = new ManageView({
            getArgv: () => this.client.command(),
            getCwd: () => this.chatCwd(),
            getSkillNames: () => this.store.cliCommands?.skills ?? [],
            openTerminal: args => this.inTerminal(args),
            openFile: path => {
                Gio.AppInfo.launch_default_for_uri(GLib.filename_to_uri(path, null), null);
                this.host.release();
            },
        });
        this._folders = new FolderList({
            onSelect: path => this._pickFolder(path),
            onBrowse: () => this._browseFolder(),
            onNoFolder: () => this.useNoFolder(),
            onForget: path => {
                this.store.forgetFolder(path);
                this.showFolders(true, this._folderMode);
            },
            onOpenInVSCode: path => this.actions.openFolderInVSCode(path),
            icons,
        });
        this._newMenu = new NewChatList({
            onSameFolder: () => this.startChat(),
            onOtherFolder: () => this.showFolders(true),
            onReview: () => this.showFolders(true, 'repo'),
            onRememberedReview: path => this.review.selectRepo(path),
            reviewIcon: icons.review,
        });
    }

    // ---- Behaviour ----

    _chatChanged(chat, event, item) {
        // The request failed because Claude Code isn't signed in: offer the ways to sign in.
        if (event === 'auth' && chat === this._active)
            this.setup.check();
        // A message's Fork or Rewind button (see Chat.branchAt).
        if (event === 'fork')
            this.actions.fork(chat, item);
        else if (event === 'rewind')
            this.actions.rewind(chat, item);
        else if (event === 'fork-rewind')
            this.actions.forkAndRewind(chat, item);
        else if (event === 'unsent')
            this._restoreUnsent(chat, item);
        else if (event === 'view' && chat === this._active && this._bodyName === 'chat')
            this.showBody('chat'); // its view was rebuilt (Show earlier)
        this.refresh();
    }

    // Messages that waited behind a request that was stopped or failed: back in the box, before what is there.
    _restoreUnsent(chat, text) {
        const active = chat === this._active;
        const current = active ? this.composer.text : chat.draft;
        const joined = [text, current.trim()].filter(Boolean).join('\n\n');
        if (active)
            this.composer.setText(joined);
        chat.draft = joined;
        chat.note('The messages waiting to be sent were not sent: they are back in the message box' +
            ' (without their attachments). Send them again when you are ready.');
    }

    // Enter or Send: a command the popup runs itself, a review link, or a message for Claude.
    _submit() {
        const composer = this.composer;
        const prompt = composer.text.trim();
        const chat = this._active;
        const attachments = composer.attachments;
        composer.hideSuggestions();

        // Commands the popup runs itself, or opens in a terminal. Everything
        // else starting with "/" is a Claude Code command or skill, sent as is.
        const [, name, argument = ''] = prompt.match(/^\/(\S+)\s*([\s\S]*)$/) ?? [];
        const command = name ? findCommand(name) : null;
        if (command?.runs === 'local' || command?.runs === 'terminal') {
            composer.setText('');
            const failed = e => this.say(`/${name} failed: ${e.message}`);
            try {
                if (command.runs === 'terminal')
                    this.inTerminal([`/${name}`]).catch(failed);
                else
                    runLocalCommand(this, name, argument.trim())?.catch(failed);
            } catch (e) {
                failed(e);
            }
            return;
        }

        // A pull request or compare link starts a review, prepared first; it can't wait in the queue.
        const link = parsePrLink(prompt);
        if (link && chat.running) {
            this.say('Claude is still working in this chat. Wait for it to finish (or stop it), then send the link ' +
                'again, or open a new chat with + and send it there.');
            return;
        }
        if (!link && !prompt && attachments.length === 0)
            return;
        composer.setText('');
        composer.clearAttachments();
        this._showConversation();
        if (link) {
            this.review.startLinkReview(prompt, link, attachments);
        } else {
            chat.draft = '';
            this.send(chat, prompt, attachments);
        }
    }

    _showConversation() {
        if (this._bodyName !== 'chat')
            this.showBody('chat');
    }

    // Keeps what is typed with its chat, on disk too once the chat has messages.
    _saveDraft() {
        const chat = this._active;
        const draft = this.composer.text;
        if (!chat || chat.draft === draft)
            return;
        chat.draft = draft;
        if (!chat.empty)
            this.store.save();
    }

    // A blank chat in view takes `fields`; one that has started stays as it is, and a new chat with `newFields` is begun.
    _changeBlankChat(fields, newFields) {
        if (this._active.empty) {
            Object.assign(this._active, fields);
            this.showBody('chat');
        } else {
            this.switchTo(this.newChat(newFields));
        }
    }

    _delete(chat) {
        const wasActive = chat === this._active;
        this.store.remove(chat);
        this.store.save();
        this.review.chatRemoved(chat).catch(e => console.warn(`Claude Dock: ${e.message}`));
        if (wasActive) {
            this._active = null;
            const next = this.store.chats.filter(c => !c.empty).sort((a, b) => b.updated - a.updated)[0];
            this.switchTo(next ?? this.newChat());
        }
        this.showList(true);
    }

    _pin(chat) {
        chat.pinned = !chat.pinned;
        this.store.save();
        this.store.touch();
    }

    // The first row of the "New chat" menu: where the same kind of chat would go.
    _sameFolderRow() {
        const chat = this._active;
        if (chat.noFolder)
            return {title: 'New chat without a folder', detail: '', tooltip: 'A plain conversation with no tools.'};
        if (chat.review)
            return {title: 'New chat in this repository', detail: chat.cwd.replace(GLib.get_home_dir(), '~'),
                tooltip: 'Another chat in the repository of this review (its own session).'};
        return {title: 'New chat in this folder', detail: this.chatCwd().replace(GLib.get_home_dir(), '~'),
            tooltip: 'Another chat in the folder this chat works in (its own session).'};
    }

    // The folder list: the folders the user picked (see ChatStore.folders), most recent first. Only those: a
    // folder in use is listed while it stays picked, so removing it from the list really removes it.
    // A repository choice offers only git repositories.
    async _recentFolders(repos) {
        const unique = this.store.folders.filter(p => p !== CHAT_ONLY_DIR);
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
            this.review.selectRepo(path);
        else
            this.useFolder(path);
    }

    // The popup holds a pointer grab, so it closes while the chooser is open.
    async _browseFolder() {
        this.host.release();
        try {
            const [path] = await pickFiles({folder: true});
            if (path)
                this._pickFolder(path);
        } catch (e) {
            Main.notifyError('Claude Dock', `Could not choose a folder: ${e.message}`);
        }
        this.host.reclaim();
    }

    // Claude Code's sessions for the folders in use, listed under the chats (made in VS Code or the terminal).
    async _loadSessions() {
        const token = ++this._sessionsToken;
        const chats = this.store.chats;
        const known = new Set(chats.map(c => c.sessionId).filter(Boolean));
        const folders = [...new Set([...this.store.folders, ...chats.map(c => c.cwd).filter(Boolean)])]
            .filter(folder => folder !== CHAT_ONLY_DIR);
        const sessions = await listSessions(folders, {skip: known});
        if (!this._destroyed && token === this._sessionsToken && this._bodyName === 'chats')
            this._list.update(this.store.chats, this._active.id, sessions);
    }

    // Opens a Claude Code session as a chat here; it stays the same session.
    async _openSession(session) {
        // Two chats on one session would both write its file: a chat for it already (or one being made) is shown instead.
        const existing = this.store.chats.find(c => c.sessionId === session.id);
        if (existing) {
            this.switchTo(existing);
            return;
        }
        if (this._openingSessions.has(session.id))
            return;
        this._openingSessions.add(session.id);
        let chat;
        try {
            chat = await this.store.openSession(session);
        } catch (e) {
            this.say(`Could not open that conversation: ${e.message}`);
            return;
        } finally {
            this._openingSessions.delete(session.id);
        }
        if (!this._destroyed)
            this.switchTo(chat);
    }

    // Shows the chat as Claude Code has it now if it was continued elsewhere (see Chat.syncFromSession).
    async _syncFromSession(chat) {
        if (!await chat.syncFromSession() || this._destroyed)
            return;
        this.store.save();
        if (this._active === chat && this._bodyName === 'chat')
            this.showBody('chat');
    }

    // The Settings folder, which may be typed as ~/something.
    _workingDirectory() {
        const path = this.settings.get_string('working-directory').trim();
        if (!path)
            return GLib.get_home_dir();
        const expanded = path === '~' || path.startsWith('~/') ? GLib.get_home_dir() + path.slice(1) : path;
        return GLib.canonicalize_filename(expanded, GLib.get_home_dir());
    }
}
