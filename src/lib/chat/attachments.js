// Files and images attached to a message.
//
// An attachment is one of
//   {kind: 'image', name, mediaType, data}  data: base64, sent inline,
//   {kind: 'text', name, tag, text}         selected or copied text, sent inline, or
//   {kind: 'file', name, path}              Claude reads it with its own tools.
// In quick mode Claude has no tools, so withText() adds a file's `text` and
// it is sent inline instead.
// Images too large to send inline become files (Claude Code's Read tool
// downsizes them).
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

const INLINE_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
// Longest selection or clipboard text sent; the rest is cut off.
const MAX_SELECTION_CHARS = 50000;
// Largest text file sent inline in quick mode.
const MAX_INLINE_TEXT_BYTES = 256 * 1024;
// The API limit is 5 MB of base64, which is 3.75 MB of image.
const MAX_INLINE_IMAGE_BYTES = 3.5 * 1024 * 1024;
// Pasted images too large to send inline are saved here for a day. A folder of their own: Claude gets
// access to the folder of an attached file, and the data folder also holds the review copies.
const DATA_CACHE_DIR = GLib.build_filenamev([GLib.get_user_cache_dir(), 'claude-dock']);
const PASTE_DIR = GLib.build_filenamev([DATA_CACHE_DIR, 'pasted']);
const PASTE_MAX_AGE_MS = 24 * 3600 * 1000;

const PORTAL = 'org.freedesktop.portal.Desktop';

/**
 * Shows the system file chooser (or, with `folder`, the folder chooser) through the desktop portal,
 * the way sandboxed apps do: GNOME Shell cannot show GTK dialogs itself. Resolves to the chosen
 * paths ([] if cancelled).
 */
export async function pickFiles({folder = false} = {}) {
    const bus = Gio.DBus.session;
    const token = `claudedock${GLib.random_int_range(0, 1e9)}`;
    // The portal answers on a request object whose path is known before the call.
    const sender = bus.get_unique_name().substring(1).replaceAll('.', '_');
    const request = `/org/freedesktop/portal/desktop/request/${sender}/${token}`;
    const uris = await new Promise((resolve, reject) => {
        const id = bus.signal_subscribe(PORTAL, 'org.freedesktop.portal.Request', 'Response', request, null,
            Gio.DBusSignalFlags.NONE, (_bus, _sender, _path, _iface, _name, params) => {
                bus.signal_unsubscribe(id);
                const [code, results] = params.deepUnpack();
                // 0 = chosen; 1 = cancelled; 2 = ended some other way.
                resolve(code === 0 ? results.uris.deepUnpack() : []);
            });
        const options = {
            handle_token: GLib.Variant.new_string(token),
            multiple: GLib.Variant.new_boolean(!folder),
            directory: GLib.Variant.new_boolean(folder),
        };
        bus.call(PORTAL, '/org/freedesktop/portal/desktop', 'org.freedesktop.portal.FileChooser', 'OpenFile',
            new GLib.Variant('(ssa{sv})', ['', folder ? 'Choose the folder Claude works in' : 'Attach files for Claude', options]),
            null, Gio.DBusCallFlags.NONE, -1, null, (_bus, res) => {
                try {
                    _bus.call_finish(res);
                } catch (e) {
                    bus.signal_unsubscribe(id);
                    reject(new Error(`The file chooser could not open: ${e.message}`));
                }
            });
    });
    return uris.filter(uri => uri.startsWith('file://')).map(uri => GLib.filename_from_uri(uri)[0]);
}

/** Makes an attachment from a path: small images inline, everything else by path. */
export async function attachmentFromPath(path) {
    const file = Gio.File.new_for_path(path);
    const name = file.get_basename();
    const info = await new Promise((resolve, reject) => {
        file.query_info_async('standard::size,standard::content-type,standard::type',
            Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, null, (f, res) => {
                try {
                    resolve(f.query_info_finish(res));
                } catch (e) {
                    reject(e);
                }
            });
    });
    const mediaType = Gio.content_type_get_mime_type(info.get_content_type() ?? '') ?? '';
    if (info.get_file_type() === Gio.FileType.REGULAR && INLINE_IMAGE_TYPES.includes(mediaType) &&
        info.get_size() <= MAX_INLINE_IMAGE_BYTES) {
        const bytes = await new Promise((resolve, reject) => {
            file.load_contents_async(null, (f, res) => {
                try {
                    resolve(f.load_contents_finish(res)[1]);
                } catch (e) {
                    reject(e);
                }
            });
        });
        return {kind: 'image', name, mediaType, data: GLib.base64_encode(bytes)};
    }
    return {kind: 'file', name, path, isDirectory: info.get_file_type() === Gio.FileType.DIRECTORY};
}

/** An attachment for selected or copied text. `label` is "Selection" or "Clipboard". */
export function attachmentFromText(text, label) {
    const lines = text.trimEnd().split('\n').length;
    const size = lines > 1 ? `${lines} lines` : `${text.trim().length} characters`;
    const cut = text.length > MAX_SELECTION_CHARS;
    return {
        kind: 'text',
        name: `${label}: ${size}`,
        tag: label.toLowerCase(),
        text: cut ? `${text.slice(0, MAX_SELECTION_CHARS)}\n[cut off after ${MAX_SELECTION_CHARS} characters]` : text,
    };
}

/** Resolves to an attachment made from PNG bytes (a pasted screenshot). */
export async function attachmentFromImageBytes(bytes, name) {
    const data = bytes.toArray ? bytes.toArray() : bytes;
    if (data.length <= MAX_INLINE_IMAGE_BYTES)
        return {kind: 'image', name, mediaType: 'image/png', data: GLib.base64_encode(data)};

    // Too big to send inline: save it where Claude can read it. Claude reads
    // it during the turn and keeps the result in its session, so old copies
    // can go.
    GLib.mkdir_with_parents(PASTE_DIR, 0o700);
    pruneOldPastes().catch(e => console.warn(`Claude Dock: could not clean ${PASTE_DIR}: ${e.message}`));
    const file = Gio.File.new_for_path(GLib.build_filenamev([PASTE_DIR, `pasted-${Date.now()}.png`]));
    await new Promise((resolve, reject) => {
        file.replace_contents_bytes_async(new GLib.Bytes(data), null, false,
            Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, null, (f, res) => {
                try {
                    f.replace_contents_finish(res);
                    resolve();
                } catch (e) {
                    reject(e);
                }
            });
    });
    return {kind: 'file', name, path: file.get_path(), isDirectory: false};
}

/** Deletes pasted images older than a day (at startup too, so they don't stay when no more are pasted). */
export async function cleanUpPastes() {
    // Earlier versions saved them in the data folder itself.
    await Promise.all([PASTE_DIR, DATA_CACHE_DIR].map(dir => pruneOldPastes(dir).catch(() => {})));
}

// Deletes pasted images older than PASTE_MAX_AGE_MS in `path`.
async function pruneOldPastes(path = PASTE_DIR) {
    const dir = Gio.File.new_for_path(path);
    const enumerator = await new Promise((resolve, reject) => {
        dir.enumerate_children_async('standard::name,time::modified', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
            GLib.PRIORITY_LOW, null, (d, res) => {
                try {
                    resolve(d.enumerate_children_finish(res));
                } catch (e) {
                    reject(e);
                }
            });
    });
    const cutoff = (Date.now() - PASTE_MAX_AGE_MS) / 1000;
    for (;;) {
        // eslint-disable-next-line no-await-in-loop
        const infos = await new Promise((resolve, reject) => {
            enumerator.next_files_async(100, GLib.PRIORITY_LOW, null, (e, res) => {
                try {
                    resolve(e.next_files_finish(res));
                } catch (err) {
                    reject(err);
                }
            });
        });
        if (infos.length === 0)
            break;
        for (const info of infos) {
            if (/^pasted-\d+\.png$/.test(info.get_name()) && info.get_modification_date_time().to_unix() < cutoff) {
                dir.get_child(info.get_name()).delete_async(GLib.PRIORITY_LOW, null, (f, res) => {
                    try {
                        f.delete_finish(res);
                    } catch {} // already gone
                });
            }
        }
    }
    enumerator.close_async(GLib.PRIORITY_LOW, null, null);
}

/**
 * For quick mode: the file attachment with its `text` added, if it is a
 * text file small enough to send inline; otherwise unchanged.
 */
export async function withText(attachment) {
    if (attachment.kind !== 'file' || attachment.isDirectory)
        return attachment;
    const file = Gio.File.new_for_path(attachment.path);
    try {
        const info = await new Promise((resolve, reject) => {
            file.query_info_async('standard::size,standard::content-type', Gio.FileQueryInfoFlags.NONE,
                GLib.PRIORITY_DEFAULT, null, (f, res) => {
                    try {
                        resolve(f.query_info_finish(res));
                    } catch (e) {
                        reject(e);
                    }
                });
        });
        if (info.get_size() > MAX_INLINE_TEXT_BYTES ||
            !Gio.content_type_is_a(info.get_content_type() ?? '', 'text/plain'))
            return attachment;
        const bytes = await new Promise((resolve, reject) => {
            file.load_contents_async(null, (f, res) => {
                try {
                    resolve(f.load_contents_finish(res)[1]);
                } catch (e) {
                    reject(e);
                }
            });
        });
        return {...attachment, text: new TextDecoder().decode(bytes)};
    } catch {
        return attachment;
    }
}

/**
 * Builds the API content blocks for a message and the folders Claude needs
 * access to for the attached files. Files with `text` (see withText) are
 * sent inline.
 */
export function buildMessage(text, attachments, {quick = false} = {}) {
    const content = attachments.filter(a => a.kind === 'image').map(a => ({
        type: 'image',
        source: {type: 'base64', media_type: a.mediaType, data: a.data},
    }));
    for (const a of attachments.filter(f => f.kind === 'text'))
        content.push({type: 'text', text: `<${a.tag}>\n${a.text}\n</${a.tag}>`});
    for (const a of attachments.filter(f => f.kind === 'file' && typeof f.text === 'string'))
        content.push({type: 'text', text: `<file path="${a.path}">\n${a.text}\n</file>`});
    const files = attachments.filter(a => a.kind === 'file' && typeof a.text !== 'string');
    let fullText = text;
    if (files.length > 0) {
        const list = files.map(f => `- ${f.path}${f.isDirectory ? '/' : ''}`).join('\n');
        const note = quick
            ? 'Attached files not included (binary, too large or folders; no tools to read them in quick mode)'
            : 'Attached files (read them as needed)';
        fullText = `${text}\n\n${note}:\n${list}`.trim();
    }
    if (fullText)
        content.push({type: 'text', text: fullText});
    const addDirs = [...new Set(files.map(f => f.isDirectory ? f.path : GLib.path_get_dirname(f.path)))];
    return {content, addDirs};
}
