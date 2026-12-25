// All chats, shared by every view of them (the popup and the extra windows):
// they load from and save to one history file, and a change to any chat tells
// every view.
import {loadSession} from '../claude/sessions.js';
import {Chat} from './chat.js';
import {ChatHistory} from './history.js';

const MAX_FOLDERS = 30;

export class ChatStore {
    constructor() {
        this._history = new ChatHistory();
        this.chats = [];
        this.cliCommands = null; // {slashCommands, skills, …} as last reported by Claude Code
        // Folders and repositories the user has worked in, most recent first. They stay
        // in the folder list until the user removes them (see forgetFolder).
        this.folders = [];
        // The repository last reviewed: offered first when a review is started.
        this.reviewRepo = null;
        // A damaged history is kept: chats are missing from the list, so nothing may count as unused.
        this.historyDamaged = false;
        this._listeners = new Set();
    }

    /**
     * `listener(chat, finished, event, detail)` runs when a chat changes (see Chat),
     * and with `chat` null when the list of chats changed. Returns a function that removes it.
     */
    subscribe(listener) {
        this._listeners.add(listener);
        return () => this._listeners.delete(listener);
    }

    /**
     * Reads the saved chats (those made meanwhile stay). Resolves to where a damaged history file was
     * moved, if it was.
     */
    async load() {
        const {chats: records, cliCommands, folders, reviewRepo, damaged} = await this._history.load();
        if (!this.chats)
            return null; // destroyed while loading
        this.historyDamaged = Boolean(damaged) || this._history.hasDamaged();
        this.cliCommands ??= cliCommands;
        // Histories from before the folder list was saved start from the folders of their chats.
        this.folders = folders ?? [...new Set(records.map(r => r.cwd).filter(Boolean))];
        this.reviewRepo = reviewRepo;
        for (const record of records) {
            if (!this.chats.some(c => c.id === record.id)) {
                const chat = new Chat(record, (c, save, event, detail) => this._changed(c, save, event, detail));
                this.chats.push(chat);
                // A record from before chats were kept in Claude Code's files still holds its items: it lets
                // go of them at the next save, once the session file is known to exist.
                chat.verifySession().then(() => this.save());
            }
        }
        this._emit(null, false);
        return damaged ?? null;
    }

    /** A new chat, which is not saved until it has something in it. */
    create(fields = {}) {
        const chat = new Chat(fields, (c, save, event, detail) => this._changed(c, save, event, detail));
        this.chats.push(chat);
        return chat;
    }

    /**
     * A chat for one of Claude Code's sessions (as sessions.js listSessions lists them), made elsewhere:
     * it stays the same session. Rejects when the session file can't be read.
     */
    async openSession(session) {
        const {items} = await loadSession(session.cwd, session.id);
        const chat = this.create({
            sessionId: session.id, cwd: session.cwd, title: session.title, items,
            updated: session.updated, syncedAt: session.updated, lean: true,
        });
        this.save();
        return chat;
    }

    remove(chat) {
        this.chats = this.chats.filter(c => c !== chat);
        chat.dispose();
    }

    /** Writes the chats to disk and lets the views refresh. */
    save() {
        if (!this.chats)
            return; // destroyed: a check still running from load() finishes after it
        this._history.save(this.chats, {cliCommands: this.cliCommands, folders: this.folders, reviewRepo: this.reviewRepo});
    }

    /** Puts `path` at the top of the folder list (it was just worked in). */
    rememberFolder(path) {
        if (this.folders[0] === path)
            return;
        this.folders = [path, ...this.folders.filter(f => f !== path)].slice(0, MAX_FOLDERS);
        this.save();
        this.touch();
    }

    /** Remembers the repository being reviewed. */
    rememberReviewRepo(path) {
        if (this.reviewRepo === path)
            return;
        this.reviewRepo = path;
        this.save();
        this.touch();
    }

    /** Takes `path` off the folder list. The folder and its chats are kept. */
    forgetFolder(path) {
        this.folders = this.folders.filter(f => f !== path);
        this.save();
        this.touch();
    }

    /** Lets every view refresh (after chats were added, removed or renamed). */
    touch() {
        this._emit(null, false);
    }

    /** Closes every chat; resolves when the history has been written. */
    destroy() {
        this.save();
        for (const chat of this.chats)
            chat.dispose();
        this.chats = null;
        this._listeners.clear();
        return this._history.whenSaved();
    }

    _changed(chat, finished, event, detail) {
        if (chat.cliCommands)
            this.cliCommands = chat.cliCommands;
        if (finished)
            this.save();
        this._emit(chat, finished, event, detail);
    }

    _emit(chat, finished, event, detail) {
        for (const listener of [...this._listeners])
            listener(chat, finished, event, detail);
    }
}
