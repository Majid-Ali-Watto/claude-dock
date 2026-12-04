// The file that keeps past chats (and the last known Claude Code command
// list): $XDG_DATA_HOME/claude-dock/history.json.
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

const MAX_SAVED_CHATS = 50;

/** Saves chats to a JSON file in the user's data folder. */
export class ChatHistory {
    constructor() {
        const dir = GLib.build_filenamev([GLib.get_user_data_dir(), 'claude-dock']);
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
     * the repository last reviewed (or null).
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
            return {
                chats: Array.isArray(data.chats) ? data.chats : [],
                cliCommands: data.cliCommands ?? null,
                folders: Array.isArray(data.folders) ? data.folders : null,
                reviewRepo: typeof data.reviewRepo === 'string' ? data.reviewRepo : null,
            };
        } catch (e) {
            if (!(e instanceof GLib.Error && e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)))
                console.error(`Claude Dock: could not read chat history: ${e.message}`);
            return {chats: [], cliCommands: null, folders: null, reviewRepo: null};
        }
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
