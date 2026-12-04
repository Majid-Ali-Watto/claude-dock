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

/** Writes `text` to `path` (replacing it); rejects if that fails. */
export function writeText(path, text) {
    return new Promise((resolve, reject) => {
        Gio.File.new_for_path(path).replace_contents_bytes_async(new GLib.Bytes(new TextEncoder().encode(text)), null, false,
            Gio.FileCreateFlags.REPLACE_DESTINATION, null, (file, res) => {
                try {
                    file.replace_contents_finish(res);
                    resolve();
                } catch (e) {
                    reject(e);
                }
            });
    });
}
