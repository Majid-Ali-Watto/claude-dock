// One conversation with Claude Code.
//
// A chat records everything it shows as plain items, so it can be saved and
// shown again later; `--resume <sessionId>` gives Claude back its own context.
// Several chats can run at once: each send starts its own CLI process.
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import {attachmentFromPath, buildMessage, withText} from './attachments.js';
import {mentionedPaths} from '../commands/completions.js';
import {ChatView} from '../ui/chatView.js';
import {formatTokens} from '../ui/format.js';


export class Chat {
    /**
     * onChange(chat, save, event) is called when the chat's title, state or
     * items change; `event` is 'permission' when Claude is waiting for an answer.
     */
    constructor({id = GLib.uuid_string_random(), sessionId = null, title = '', cwd = null, updated = Date.now(),
        items = [], extraDirs = [], context = null, totals = null, options = {}, draft = ''}, onChange) {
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
        this.extraDirs = extraDirs; // folders added with /add-dir
        // How full the context window is after the last request: {tokens, window}.
        this.context = context;
        // Everything this chat has used: {inputTokens, cachedTokens, outputTokens, costUSD}.
        this.totals = totals ?? {inputTokens: 0, cachedTokens: 0, outputTokens: 0, costUSD: 0};
        this.model = '';
        this.cliCommands = null; // {slashCommands, skills} from the CLI, once it has started
        this._cancellable = null;
        this._pending = new Map(); // permission item id → resolve({allow})
        this._asked = new Set(); // tools the user was asked about during this request
        this._view = null;
        this._disposed = false;
        this._onChange = onChange;
    }

    get running() {
        return this._cancellable !== null;
    }

    get empty() {
        return this.items.length === 0;
    }

    /** True while Claude is waiting for the user to allow or deny an action. */
    get waiting() {
        return this._pending.size > 0;
    }

    /** The item for the action Claude is waiting on, or null. */
    get pendingPermission() {
        return this.items.findLast(i => i.kind === 'permission' && this._pending.has(i.id)) ?? null;
    }

    /** The chat's on-screen view, built from its items the first time it is shown. */
    get view() {
        if (!this._view) {
            this._view = new ChatView();
            for (const item of this.items)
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
        this.cwd ??= GLib.get_home_dir();
        this._asked.clear();
        const cancellable = new Gio.Cancellable();
        this._cancellable = cancellable;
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

        const quick = Boolean(options.quick);
        let usage = null;
        try {
            const attachedPaths = new Set(attachments.map(a => a.path).filter(Boolean));
            const mentions = await mentionedPaths(prompt, this.cwd);
            const mentioned = await Promise.all(
                mentions.filter(path => !attachedPaths.has(path)).map(path => attachmentFromPath(path)));
            let all = [...attachments, ...mentioned];
            // Without tools Claude can't open files, so send text files' contents.
            if (quick)
                all = await Promise.all(all.map(withText));
            const result = await client.ask({
                ...options,
                quick,
                // Slash commands (/compact, /context, …) still work in quick mode.
                allowCommands: prompt.startsWith('/'),
                workingDirectory: this.cwd,
                resume: this.sessionId,
                ...this._message(prompt, all, quick),
                cancellable,
                onStatus: text => this._view?.setStatus(text ?? 'Working'),
                onCompact: ({trigger, preTokens, postTokens}) => {
                    if (this.context && postTokens)
                        this.context.tokens = postTokens;
                    this._notice(`${trigger === 'manual' ? 'Compacted' : 'Context was full, so Claude Code compacted'} ` +
                        `the conversation: ${formatTokens(preTokens)} → ${formatTokens(postTokens)} tokens.`);
                },
                onInit: ({sessionId, model, ...cliCommands}) => {
                    this.sessionId = sessionId;
                    this.model = model;
                    this.cliCommands = cliCommands;
                    this._onChange(this, false);
                },
                onPermission: request => this._askPermission(request),
                onText: text => this._record({kind: 'text', text}),
                onToolUse: tool => this._record({kind: 'tool', ...tool, state: null}),
                onToolResult: (id, isError) => {
                    const tool = this.items.findLast(i => i.kind === 'tool' && i.id === id);
                    if (tool) {
                        tool.state = isError ? 'error' : 'done';
                        this._view?.finishTool(id, isError);
                    }
                },
            });
            // Tools the user declined here were their own choice, not the mode's.
            const {stopReason} = result;
            const denied = result.denied.filter(tool => !this._asked.has(tool));
            usage = {...result.usage, quick};
            this._addUsage(result.usage);
            if (denied.length > 0)
                this._notice(`Blocked by the permission mode: ${denied.join(', ')}. Click the mode below to change it.`);
            else if (stopReason === 'refusal')
                this._notice('Claude declined to answer this.');
            else if (stopReason === 'max_tokens')
                this._notice('The reply was cut off at the length limit.');
        } catch (e) {
            if (e instanceof GLib.Error && e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
                this._notice('Stopped.');
            } else {
                console.error(`Claude Quick Ask: ${e.message}`);
                this._notice(`Error: ${e.message}`, 'error');
            }
        } finally {
            this._cancellable = null;
            this._denyAll();
            this._record({kind: 'end', usage});
            this.updated = Date.now();
            if (!this._disposed)
                this._onChange(this, true);
        }
    }

    stop() {
        this._denyAll();
        this._cancellable?.cancel();
    }

    /** Answers the request with this id: allow or deny the action. */
    decide(id, allow) {
        const resolve = this._pending.get(id);
        if (!resolve)
            return;
        this._pending.delete(id);
        const item = this.items.findLast(i => i.kind === 'permission' && i.id === id);
        item.state = allow ? 'allowed' : 'denied';
        this._view?.resolvePermission(id, item.state);
        this._view?.setStatus(this._cancellable ? 'Working' : null);
        resolve({allow});
        this._onChange(this, false);
    }

    _denyAll() {
        for (const id of [...this._pending.keys()])
            this.decide(id, false);
    }

    _askPermission({tool, detail}) {
        const item = {kind: 'permission', id: GLib.uuid_string_random(), tool, detail, state: 'pending'};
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
        const {id, sessionId, title, cwd, updated, items, extraDirs, context, totals, options, draft} = this;
        return {id, sessionId, title, cwd, updated, items, extraDirs, context, totals, options, draft};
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
        view.addUser(item.text, item.attachments ?? []);
        break;
    case 'text':
        view.appendText(item.text);
        break;
    case 'tool':
        view.addTool(item);
        if (item.state)
            view.finishTool(item.id, item.state === 'error');
        break;
    case 'permission':
        view.addPermission(item, item.state === 'pending' ? allow => chat.decide(item.id, allow) : null);
        break;
    case 'notice':
        view.addNotice(item.text, item.level);
        break;
    case 'end':
        view.endTurn(item.usage ?? null);
        break;
    }
}
