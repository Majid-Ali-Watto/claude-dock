// The file that keeps past chats (and the last known Claude Code command
// list): $XDG_DATA_HOME/claude-dock/history.json.
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

const MAX_SAVED_CHATS = 50;
const DAMAGED_PREFIX = 'history-damaged-';

/** Saves chats to a JSON file in the user's data folder. */
export class ChatHistory {
    constructor(dir = GLib.build_filenamev([GLib.get_user_data_dir(), 'claude-dock'])) {
        this._file = Gio.File.new_for_path(GLib.build_filenamev([dir, 'history.json']));
        this._dir = dir;
        this._saving = false;
        this._pending = null;
        this._savedWaiters = [];
    }

    /** Resolves when every save made so far has been written. */
    whenSaved() {
        return this._saving ? new Promise(resolve => this._savedWaiters.push(resolve)) : Promise.resolve();
    }

    /**
     * Resolves to {chats, cliCommands, folders, reviewRepo}: saved chat records (newest first),
     * the slash commands Claude Code last reported (or null), the folders the user picked and
     * the repository last reviewed (or null). A file that can't be read is set aside, or the next
     * save would replace it; `damaged` is then where it went.
     */
    async load() {
        try {
            const [bytes] = await new Promise((resolve, reject) => {
                this._file.load_contents_async(null, (file, res) => {
                    try {
                        const [, contents] = file.load_contents_finish(res);
                        resolve([contents]);
                    } catch (e) {
                        reject(e);
                    }
                });
            });
            const data = JSON.parse(new TextDecoder().decode(bytes));
            if (!Array.isArray(data?.chats))
                throw new Error('it holds no list of chats');
            return {
                chats: data.chats,
                cliCommands: data.cliCommands ?? null,
                folders: Array.isArray(data.folders) ? data.folders : null,
                reviewRepo: typeof data.reviewRepo === 'string' ? data.reviewRepo : null,
            };
        } catch (e) {
            const empty = {chats: [], cliCommands: null, folders: null, reviewRepo: null};
            if (e instanceof GLib.Error && e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                return empty;
            console.error(`Claude Dock: could not read chat history: ${e.message}`);
            return {...empty, damaged: this._setAside()};
        }
    }

    /** Moves the history file out of the way of the next save; returns where it is then. */
    _setAside() {
        const stamp = GLib.DateTime.new_now_local().format('%Y%m%d-%H%M%S');
        const path = GLib.build_filenamev([this._dir, `${DAMAGED_PREFIX}${stamp}.json`]);
        try {
            this._file.move(Gio.File.new_for_path(path), Gio.FileCopyFlags.NONE, null, null);
            return path;
        } catch (e) {
            console.error(`Claude Dock: could not set the damaged history aside: ${e.message}`);
            return this._file.get_path();
        }
    }

    /** True while a damaged history is kept: its chats, and what belongs to them, may still be wanted. */
    hasDamaged() {
        try {
            const dir = GLib.Dir.open(this._dir, 0);
            for (let name = dir.read_name(); name !== null; name = dir.read_name()) {
                if (name.startsWith(DAMAGED_PREFIX))
                    return true;
            }
        } catch {
            // no folder yet
        }
        return false;
    }

    /** Saves the non-empty chats, newest first. Writes one at a time so the newest snapshot wins. */
    save(chats, {cliCommands = null, folders = [], reviewRepo = null} = {}) {
        const saved = chats.filter(c => !c.empty)
            .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updated - a.updated)
            .slice(0, MAX_SAVED_CHATS);
        this._pending = JSON.stringify({version: 1, chats: saved, cliCommands, folders, reviewRepo});
        if (!this._saving)
            this._writeNext();
    }

    _writeNext() {
        const data = this._pending;
        this._pending = null;
        if (data === null) {
            this._saving = false;
            for (const resolve of this._savedWaiters.splice(0))
                resolve();
            return;
        }
        this._saving = true;
        GLib.mkdir_with_parents(this._dir, 0o700);
        this._file.replace_contents_bytes_async(
            new GLib.Bytes(new TextEncoder().encode(data)), null, false,
            Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, null,
            (file, res) => {
                try {
                    file.replace_contents_finish(res);
                } catch (e) {
                    console.error(`Claude Dock: could not save chat history: ${e.message}`);
                }
                this._writeNext();
            });
    }
}
