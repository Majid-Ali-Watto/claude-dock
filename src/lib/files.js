// Async file checks for code running in the Shell, where a sync stat can
// stall the desktop (for example on a network mount).
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

/** Resolves to the Gio.FileType at `path`, or null if nothing is there. */
export function fileType(path) {
    return new Promise(resolve => {
        Gio.File.new_for_path(path).query_info_async('standard::type', Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT, null, (file, res) => {
                try {
                    resolve(file.query_info_finish(res).get_file_type());
                } catch {
                    resolve(null);
                }
            });
    });
}

/**
 * Resolves to `path` with every symbolic link resolved (as `realpath -e`), or null if it doesn't exist.
 * Async, since a link can point at a slow mount.
 */
export function realPath(path) {
    return new Promise(resolve => {
        try {
            const proc = Gio.Subprocess.new(['realpath', '-e', '--', path],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
            proc.communicate_utf8_async(null, null, (p, res) => {
                try {
                    const [, stdout] = p.communicate_utf8_finish(res);
                    resolve(p.get_successful() && stdout.trim() ? stdout.replace(/\n$/, '') : null);
                } catch {
                    resolve(null);
                }
            });
        } catch {
            resolve(null);
        }
    });
}

/**
 * Writes `text` to `path` (replacing it), readable only by the user, since what is saved (a chat with
 * the output of commands) can hold secrets; rejects if that fails.
 */
export function writeText(path, text) {
    return new Promise((resolve, reject) => {
        Gio.File.new_for_path(path).replace_contents_bytes_async(new GLib.Bytes(new TextEncoder().encode(text)), null, false,
            Gio.FileCreateFlags.REPLACE_DESTINATION | Gio.FileCreateFlags.PRIVATE, null, (file, res) => {
                try {
                    file.replace_contents_finish(res);
                    resolve();
                } catch (e) {
                    reject(e);
                }
            });
    });
}

/** Resolves to the text of the file at `path`, or null if it can't be read. */
export function readText(path) {
    return new Promise(resolve => {
        Gio.File.new_for_path(path).load_contents_async(null, (file, res) => {
            try {
                resolve(new TextDecoder().decode(file.load_contents_finish(res)[1]));
            } catch {
                resolve(null);
            }
        });
    });
}

/** Resolves to the names of the entries in the folder `path`; none if it doesn't exist. */
export function listFolder(path) {
    return new Promise(resolve => {
        Gio.File.new_for_path(path).enumerate_children_async('standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
            GLib.PRIORITY_DEFAULT, null, (file, res) => {
                let entries;
                try {
                    entries = file.enumerate_children_finish(res);
                } catch {
                    resolve([]);
                    return;
                }
                const names = [];
                const next = () => entries.next_files_async(100, GLib.PRIORITY_DEFAULT, null, (_e, r) => {
                    let infos = [];
                    try {
                        infos = entries.next_files_finish(r);
                    } catch {
                        // a read error ends the list with what was read so far
                    }
                    if (infos.length === 0) {
                        entries.close_async(GLib.PRIORITY_DEFAULT, null, null);
                        resolve(names);
                        return;
                    }
                    names.push(...infos.map(info => info.get_name()));
                    next();
                });
                next();
            });
    });
}
