// One conversation with Claude Code.
//
// A chat shows its conversation as plain items. The conversation itself lives in
// Claude Code's own session file (shared with the terminal and VS Code), so once a
// chat has a session only a small record is saved here and the items are read back
// from that file when the chat is opened; `--resume <sessionId>` gives Claude back
// its own context. Chats without a session yet keep their items in the record.
// Several chats can run at once: each send starts its own CLI process.
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import {attachmentFromPath, buildMessage, withText} from './attachments.js';
import {errorNotice, explainError} from '../claude/errors.js';
import {loadSession, sessionUpdated, turnPoints} from '../claude/sessions.js';
import {mentionedPaths} from '../commands/completions.js';
import {ChatView} from '../ui/views/chatView.js';
import {formatTokens} from '../ui/format.js';

/**
 * Where chats without a folder run: an empty folder of their own, so Claude
 * Code finds no project, settings or files there (and they have no tools
 * anyway). Created when first needed.
 */
export const CHAT_ONLY_DIR = GLib.build_filenamev([GLib.get_user_data_dir(), 'claude-dock', 'chat-only']);

// How many of a chat's messages are kept in its small record, and how much of each.
const MAX_PROMPTS = 12;
const PROMPT_CHARS = 200;
// A session file that changed this little after the chat last wrote it is the chat's own doing.
const SYNC_TOLERANCE_MS = 2000;

// How many items a chat's view builds at first (see Chat.view).
const MAX_SHOWN_ITEMS = 200;

// Where a long chat's view starts: about MAX_SHOWN_ITEMS from the end, at a user message so a turn is whole.
function firstShownItem(items) {
    let start = items.length - MAX_SHOWN_ITEMS;
    if (start <= 0)
        return 0;
    while (start > 0 && items[start].kind !== 'user')
        start--;
    return start;
}

export class Chat {
    /**
     * onChange(chat, save, event) is called when the chat's title, state or
     * items change; `event` is 'permission' when Claude is waiting for an answer.
     */
    constructor({id = GLib.uuid_string_random(), sessionId = null, title = '', cwd = null, updated = Date.now(),
        items = [], extraDirs = [], context = null, totals = null, options = {}, draft = '', review = false,
        noFolder = false, syncedAt = null, lean = false, prompts = [], pinned = false, fork = false, resumeAt = null}, onChange) {
        this.id = id;
        this.sessionId = sessionId;
        this.title = title;
        // The folder Claude runs in. null until the first message: the chat then
        // follows the folder set in Settings (or the one picked in the header).
        this.cwd = cwd;
        this.updated = updated;
        // A permission request nobody answered can't be answered any more.
        this.items = items.map(i => (i.kind === 'permission' && i.state === 'pending' ? {...i, state: 'expired'} : i));
        // Overrides of the Settings defaults for this chat: {model, effort, permissionMode}.
        this.options = options;
        this.draft = draft; // text typed but not sent
        this.pinned = pinned; // listed above the others
        // Made with "Fork": `sessionId` is still the original's, and the first message continues it in a new session.
        this.fork = fork;
        // With `fork`: the entry of the original session the new one starts from (null: its end). From a message's fork or rewind.
        this.resumeAt = resumeAt;
        // Made in the PR review window (listed only there).
        this.review = review;
        // A plain conversation: no folder and no tools (it runs without tools, in CHAT_ONLY_DIR).
        this.noFolder = noFolder;
        this.extraDirs = extraDirs; // folders added with /add-dir
        // When Claude Code's file for this session last changed while the items here matched it (ms);
        // a later change means the session was continued elsewhere (VS Code, the terminal).
        this.syncedAt = syncedAt;
        // Claude Code's file for the session is known to exist, so the record needn't keep the items.
        this.sessionKnown = lean;
        // False for a chat whose items are still in the session file (see ensureLoaded).
        this.loaded = !lean || items.length > 0;
        this._savedPrompts = prompts; // the user's recent messages, kept to search and recall while unloaded
        this._loading = null;
        // How full the context window is after the last request: {tokens, window}.
        this.context = context;
        // Everything this chat has used: {inputTokens, cachedTokens, outputTokens, costUSD}.
        this.totals = totals ?? {inputTokens: 0, cachedTokens: 0, outputTokens: 0, costUSD: 0};
        this.model = '';
        this.cliCommands = null; // {slashCommands, skills} from the CLI, once it has started
        this._cancellable = null;
        this._pending = new Map(); // permission item id → resolve({allow})
        this._asked = new Set(); // tools the user was asked about during this request
        this._idleWaiters = []; // resolved when a running request has ended
        // Messages typed while a request runs: {prompt, attachments, client, options}, sent one after another.
        this._queue = [];
        this._view = null;
        this._disposed = false;
        this._onChange = onChange;
    }

    get running() {
        return this._cancellable !== null;
    }

    get empty() {
        return this.loaded && this.items.length === 0;
    }

    /** The user's most recent messages, oldest first (a few, cut short): for searching chats and recalling messages. */
    get prompts() {
        if (!this.loaded)
            return this._savedPrompts;
        return this.items.filter(i => i.kind === 'user' && i.text).map(i => i.text.slice(0, PROMPT_CHARS)).slice(-MAX_PROMPTS);
    }

    /**
     * Reads the conversation from Claude Code's session file when it isn't here yet. A session that
     * Claude Code no longer has (it deletes old ones) leaves the chat empty, with a note.
     */
    ensureLoaded() {
        if (this.loaded)
            return Promise.resolve();
        this._loading ??= (async () => {
            try {
                const [{items}, changed] = await Promise.all([loadSession(this.cwd, this.sessionId), sessionUpdated(this.cwd, this.sessionId)]);
                this.items = items;
                this.syncedAt = changed;
            } catch {
                this.sessionKnown = false;
                this.items = [{kind: 'notice', level: 'info', text: 'Claude Code no longer has this conversation ' +
                    '(it removes old sessions), so only its title is left.'}];
            }
            this.loaded = true;
            this._view?.actor.destroy();
            this._view = null;
        })();
        return this._loading;
    }

    /**
     * If the session was continued elsewhere (VS Code, the terminal) since it was last here, takes its items as
     * Claude Code has them now; a chat whose items are still in the session file reads them. Resolves to true
     * when the items changed, so whoever shows the chat redraws it.
     */
    async syncFromSession() {
        if (!this.sessionId || !this.cwd || this.running)
            return false;
        if (!this.loaded) {
            await this.ensureLoaded();
            return !this._disposed;
        }
        // A fork still points at the original's file, which it must not take its items from.
        if (this.fork)
            return false;
        const changed = await sessionUpdated(this.cwd, this.sessionId);
        if (!changed || this._disposed || this.running || changed <= (this.syncedAt ?? this.updated) + SYNC_TOLERANCE_MS)
            return false;
        let loaded;
        try {
            loaded = await loadSession(this.cwd, this.sessionId);
        } catch {
            return false;
        }
        if (this.running || this._disposed)
            return false;
        this.replaceItems(loaded.items, changed);
        this.updated = changed;
        return true;
    }

    /** Looks for the session's file, so a chat that still holds its items can let go of them (see toJSON). */
    async verifySession() {
        if (!this.sessionId || !this.cwd || this.sessionKnown)
            return;
        this.sessionKnown = await sessionUpdated(this.cwd, this.sessionId) !== null;
    }

    /** True while Claude is waiting for the user to allow or deny an action. */
    get waiting() {
        return this._pending.size > 0;
    }

    /** The item for the action Claude is waiting on, or null. */
    get pendingPermission() {
        return this.items.findLast(i => i.kind === 'permission' && this._pending.has(i.id)) ?? null;
    }

    /**
     * The chat's on-screen view, built from its items the first time it is shown. A long chat shows its
     * last MAX_SHOWN_ITEMS (from a message of the user's) and a button for the rest: building tens of
     * thousands of actors at once would freeze the desktop.
     */
    get view() {
        if (!this._view) {
            this._view = new ChatView();
            const start = this._showAll ? 0 : firstShownItem(this.items);
            if (start > 0) {
                this._view.addEarlier(start, () => {
                    this._showAll = true;
                    this._view?.actor.destroy();
                    this._view = null;
                    this._onChange(this, false, 'view');
                });
            }
            for (const item of this.items.slice(start))
                applyItem(this, this._view, item);
            if (this.running)
                this._view.setStatus('Working');
        }
        return this._view;
    }

    /**
     * Sends a message. `attachments` come from attachments.js; files named
     * with @ in the text are attached too. `options.quick` sends it without
     * tools (see ClaudeClient.ask).
     */
    async send(prompt, attachments, client, options) {
        if (this.running || this._disposed)
            return;
        // Running from here on, so a message sent while the conversation is still being read is queued.
        const cancellable = new Gio.Cancellable();
        this._cancellable = cancellable;
        await this.ensureLoaded();
        if (this._disposed) {
            this._cancellable = null;
            return;
        }
        if (this.noFolder) {
            GLib.mkdir_with_parents(CHAT_ONLY_DIR, 0o700);
            this.cwd = CHAT_ONLY_DIR;
        }
        this.cwd ??= GLib.get_home_dir();
        this._asked.clear();
        if (!this.title)
            this.title = (prompt.split('\n')[0] || attachments[0]?.name || '').slice(0, 80);
        this.updated = Date.now();
        // Only names are kept: image data would bloat the history, and Claude
        // keeps its own copy in the session. @mentions already show in the text.
        this._record({
            kind: 'user',
            text: prompt,
            attachments: attachments.map(({kind, name}) => ({kind, name})),
        });
        this._view?.setStatus('Thinking');
        this._onChange(this, false);

        const quick = Boolean(options.quick) || this.noFolder;
        let usage = null;
        let authFailed = false;
        let completed = false;
        try {
            const all = await this._attachmentsFor(prompt, attachments, quick);
            const result = await client.ask({
                ...options,
                quick,
                // Slash commands (/compact, /context, …) still work in quick mode.
                allowCommands: prompt.startsWith('/'),
                workingDirectory: this.cwd,
                resume: this.sessionId,
                fork: this.fork,
                resumeAt: this.resumeAt,
                ...this._message(prompt, all, quick),
                cancellable,
                ...this._requestCallbacks(),
            });
            usage = {...result.usage, quick};
            completed = true;
            this._addUsage(result.usage);
            this._reportOutcome(result);
        } catch (e) {
            if (e instanceof GLib.Error && e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
                this._notice('Stopped.');
            } else {
                console.error(`Claude Dock: ${e.message}`);
                this._notice(errorNotice(e.message), 'error');
                authFailed = explainError(e.message).signedOut;
            }
        } finally {
            this._denyAll();
            // The session file now holds this request: only later changes come from elsewhere.
            // Still running while this is read, so a message typed meanwhile is queued, not sent ahead of the queue.
            if (this.sessionId) {
                const changed = await sessionUpdated(this.cwd, this.sessionId);
                this.syncedAt = changed ?? this.syncedAt;
                this.sessionKnown = this.sessionKnown || changed !== null;
            }
            this._cancellable = null;
            for (const resolve of this._idleWaiters.splice(0))
                resolve();
            this._record({kind: 'end', usage});
            this.updated = Date.now();
            if (!this._disposed)
                this._onChange(this, true, authFailed ? 'auth' : undefined);
            const next = completed && !this._disposed ? this._queue.shift() : null;
            if (!next)
                this._dropQueue();
            this._view?.setQueued(this._queue.map(q => q.prompt));
            if (next)
                this.send(next.prompt, next.attachments, next.client, next.options);
        }
    }

    // `attachments` plus the files named with @ in `prompt`. Without tools (quick) Claude can't open files,
    // so text files' contents are sent.
    async _attachmentsFor(prompt, attachments, quick) {
        const attachedPaths = new Set(attachments.map(a => a.path).filter(Boolean));
        const mentions = await mentionedPaths(prompt, this.cwd);
        const mentioned = await Promise.all(
            mentions.filter(path => !attachedPaths.has(path)).map(path => attachmentFromPath(path)));
        const all = [...attachments, ...mentioned];
        return quick ? Promise.all(all.map(withText)) : all;
    }

    // What a running request reports, recorded in the chat as it arrives (see ClaudeClient.ask).
    _requestCallbacks() {
        return {
            onStatus: text => this._view?.setStatus(text ?? 'Working'),
            onCompact: ({trigger, preTokens, postTokens}) => {
                if (this.context && postTokens)
                    this.context.tokens = postTokens;
                this._notice(`${trigger === 'manual' ? 'Compacted' : 'Context was full, so Claude Code compacted'} ` +
                    `the conversation: ${formatTokens(preTokens)} → ${formatTokens(postTokens)} tokens.`);
            },
            onInit: ({sessionId, model, ...cliCommands}) => {
                this.sessionId = sessionId;
                this.fork = false;
                this.resumeAt = null;
                this.model = model;
                this.cliCommands = cliCommands;
                this._onChange(this, false);
            },
            onPermission: request => this._askPermission(request),
            onText: text => this._record({kind: 'text', text}),
            onToolUse: tool => this._record({kind: 'tool', ...tool, state: null}),
            onToolResult: (id, isError, output, text) => {
                const tool = this.items.findLast(i => i.kind === 'tool' && i.id === id);
                if (tool) {
                    tool.state = isError ? 'error' : 'done';
                    tool.result = output;
                    tool.output = text;
                    this._view?.finishTool(id, isError, output, text);
                }
            },
        };
    }

    // A note for a request that ended without the whole answer.
    _reportOutcome({stopReason, denied}) {
        // Tools the user declined here were their own choice, not the mode's.
        const blocked = denied.filter(tool => !this._asked.has(tool));
        if (blocked.length > 0)
            this._notice(`Blocked by the permission mode: ${blocked.join(', ')}. Click the mode below to change it.`);
        else if (stopReason === 'refusal')
            this._notice('Claude declined to answer this.');
        else if (stopReason === 'max_tokens')
            this._notice('The reply was cut off at the length limit.');
    }

    /**
     * Sends the message once the running request has finished (at once when none is running). A request that
     * is stopped or fails drops what is queued behind it: the user is not there to say whether it still makes sense.
     */
    enqueue(prompt, attachments, client, options) {
        if (!this.running)
            return this.send(prompt, attachments, client, options);
        this._queue.push({prompt, attachments, client, options});
        this._view?.setQueued(this._queue.map(q => q.prompt));
        return Promise.resolve();
    }

    // The queued messages are not sent (the request before them was stopped or failed): their text goes back to
    // the message box (event 'unsent', with the text as detail), so nothing typed is lost.
    _dropQueue() {
        const texts = this._queue.splice(0).map(q => q.prompt).filter(Boolean);
        if (texts.length > 0 && !this._disposed)
            this._onChange(this, false, 'unsent', texts.join('\n\n'));
    }

    /** Asks whoever shows the chat to `action` ('fork', 'rewind' or 'fork-rewind') at its user message `item`. */
    branchAt(action, item) {
        this._onChange(this, false, action, item);
    }

    /**
     * The fields of a new chat that starts as a copy of this one, or only of the conversation up to the user
     * message `item` and Claude's answer to it; `resumeAt` is where that answer ends in the session (see
     * turnPoints). Claude Code forks the session when the copy gets its first message.
     */
    forkFields(item = null, resumeAt = null) {
        const start = item ? this.items.indexOf(item) : -1;
        const next = item ? this.items.findIndex((i, n) => n > start && i.kind === 'user') : -1;
        const end = next >= 0 ? next : this.items.length;
        return {
            sessionId: this.sessionId, cwd: this.cwd, title: `Fork of ${this.title || 'chat'}`.slice(0, 80),
            items: this.items.slice(0, end).map(i => ({...i})), extraDirs: [...this.extraDirs], options: {...this.options},
            noFolder: this.noFolder, review: this.review, context: end === this.items.length && this.context ? {...this.context} : null,
            syncedAt: this.syncedAt, lean: true, fork: true, resumeAt,
        };
    }

    /**
     * Where Claude Code's session can be continued from for the user message `item`:
     * {before, after} as sessions.js turnPoints. Rejects when the session isn't saved or doesn't have it.
     */
    turnPoints(item) {
        const users = this.items.filter(i => i.kind === 'user');
        if (!this.sessionId || !this.cwd || !this.sessionKnown)
            return Promise.reject(new Error('Claude Code has not saved this conversation yet'));
        return turnPoints(this.cwd, this.sessionId, users.map(u => u.text), users.indexOf(item));
    }

    /**
     * Goes back to before the user message `item`: it and everything after it leave the chat, and the next
     * message continues from `before` (an entry id, or null when nothing is kept: a new session). The session
     * Claude Code has stays as it was: the next message starts a copy of it.
     */
    rewindTo(item, before) {
        this.items = this.items.slice(0, this.items.indexOf(item));
        this.fork = Boolean(before);
        this.resumeAt = before;
        if (!before) {
            this.sessionId = null;
            this.sessionKnown = false;
        }
        this.context = null; // it described the longer conversation
        this.updated = Date.now();
        this._view?.actor.destroy();
        this._view = null;
        this._onChange(this, true);
    }

    /** Replaces what the chat shows with `items` read from its session (it was continued elsewhere). */
    replaceItems(items, syncedAt) {
        this.items = items;
        this.loaded = true;
        this.syncedAt = syncedAt;
        this._view?.actor.destroy();
        this._view = null;
    }

    stop() {
        if (!this._cancellable)
            return;
        this._denyAll();
        this._dropQueue();
        this._view?.setQueued([]);
        this._view?.setStatus('Stopping');
        this._cancellable.cancel();
    }

    /**
     * Resolves once no request is running. After stop() that is when Claude Code
     * has saved the session and exited, so it is safe to resume it elsewhere.
     */
    whenIdle() {
        return this.running ? new Promise(resolve => this._idleWaiters.push(resolve)) : Promise.resolve();
    }

    /** Adds a note to the conversation (kept in its history). */
    note(text) {
        this._notice(text);
        this._onChange(this, false);
    }

    /** Answers the request with this id: allow or deny the action; `always` also saves an allow-rule. */
    decide(id, allow, always = false) {
        const resolve = this._pending.get(id);
        if (!resolve)
            return;
        this._pending.delete(id);
        const item = this.items.findLast(i => i.kind === 'permission' && i.id === id);
        item.state = allow ? 'allowed' : 'denied';
        item.saved = allow && always && Boolean(item.always);
        this._view?.resolvePermission(id, item.state, item.saved);
        this._view?.setStatus(this._cancellable ? 'Working' : null);
        resolve({allow, always: item.saved});
        this._onChange(this, false);
    }

    _denyAll() {
        for (const id of [...this._pending.keys()])
            this.decide(id, false);
    }

    _askPermission({tool, detail, body, always}) {
        const item = {kind: 'permission', id: GLib.uuid_string_random(), tool, detail, body, always, state: 'pending'};
        this._asked.add(tool);
        return new Promise(resolve => {
            this._pending.set(item.id, resolve);
            this._record(item);
            this._view?.setStatus('Waiting for your answer');
            this._onChange(this, false, 'permission');
        });
    }

    dispose() {
        this._disposed = true;
        this.stop();
        this._view?.actor.destroy();
        this._view = null;
    }

    toJSON() {
        const {id, sessionId, title, cwd, updated, extraDirs, context, totals, options, draft, review, noFolder, syncedAt, pinned, fork, resumeAt} = this;
        // With Claude Code's session file known to exist, that file holds the conversation: not copied here.
        // (Not for a chat that starts from part of another session: that file holds more than the chat shows.)
        const lean = Boolean(sessionId) && this.sessionKnown && !fork;
        return {id, sessionId, title, cwd, updated, items: lean ? [] : this.items, extraDirs, context, totals, options,
            draft, review, noFolder, syncedAt, lean, prompts: lean ? this.prompts : [], pinned, fork, resumeAt};
    }

    _addUsage(usage) {
        if (usage.contextTokens !== null)
            this.context = {tokens: usage.contextTokens, window: usage.contextWindow ?? this.context?.window ?? null};
        this.totals.inputTokens += usage.inputTokens;
        this.totals.cachedTokens += usage.cachedTokens;
        this.totals.outputTokens += usage.outputTokens;
        this.totals.costUSD += usage.costUSD;
    }

    _message(prompt, attachments, quick) {
        const {content, addDirs} = buildMessage(prompt, attachments, {quick});
        return {content, addDirs: [...new Set([...addDirs, ...this.extraDirs])]};
    }

    /** The text of Claude's last reply, or ''. */
    get lastReply() {
        return this.items.findLast(i => i.kind === 'text')?.text.trim() ?? '';
    }

    _notice(text, level = 'info') {
        this._record({kind: 'notice', text, level});
    }

    // Stores an item and shows it. Streamed text joins the text item before it,
    // which is also how the view groups it.
    _record(item) {
        if (this._disposed)
            return;
        const last = this.items.at(-1);
        if (item.kind === 'text' && last?.kind === 'text')
            last.text += item.text;
        else
            this.items.push(item);
        if (this._view)
            applyItem(this, this._view, item);
    }
}

function applyItem(chat, view, item) {
    switch (item.kind) {
    case 'user':
        view.addUser(item.text, item.attachments ?? [], {
            fork: () => chat.branchAt('fork', item),
            rewind: () => chat.branchAt('rewind', item),
            forkRewind: () => chat.branchAt('fork-rewind', item),
        });
        break;
    case 'text':
        view.appendText(item.text);
        break;
    case 'tool':
        view.addTool(item);
        if (item.state)
            view.finishTool(item.id, item.state === 'error', item.result, item.output);
        break;
    case 'permission':
        view.addPermission(item, item.state === 'pending' ? (allow, always) => chat.decide(item.id, allow, always) : null);
        break;
    case 'notice':
        view.addNotice(item.text, item.level);
        break;
    case 'end':
        view.endTurn(item.usage ?? null);
        break;
    }
}
