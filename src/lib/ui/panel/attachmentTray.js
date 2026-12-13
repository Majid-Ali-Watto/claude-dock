// The attachments of the message being written: their chips above the message box, and the ways
// to add them (file chooser, paste, screenshot, selected text).
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {attachmentFromImageBytes, attachmentFromPath, attachmentFromText, pickFiles} from '../../chat/attachments.js';
import {attachmentChip, ChipRow} from '../widgets/widgets.js';
import {clipboard as getClipboard} from '../clipboard.js';

// How long the popup waits to leave the screen before the screenshot tool starts.
const SCREENSHOT_DELAY_MS = 350;

export class AttachmentTray {
    /**
     * `host` is the popup (see ChatPanel). `onChange()` runs after the list changed, `onRemove()`
     * after the user removed a chip.
     */
    constructor({host, onChange, onRemove}) {
        this._host = host;
        this._onChange = onChange;
        this._onRemove = onRemove;
        this._list = [];
        this._pastedImages = 0;
        this._screenshotting = false;
        this._destroyed = false;
        this._chips = new ChipRow();
        this._chips.actor.visible = false;
        this.actor = this._chips.actor;
    }

    /** The attachments, in the order they were added. */
    get list() {
        return this._list;
    }

    clear() {
        this._set([]);
    }

    /** Adds `text` (selected or copied) as an attachment named `label`. */
    addText(text, label) {
        this._add([attachmentFromText(text, label)]);
    }

    /** Adds files by path. */
    async addPaths(paths) {
        const added = await Promise.all(paths.map(path => attachmentFromPath(path)));
        this._add(added);
    }

    /** The file chooser. The popup holds a pointer grab, so it closes while the chooser is open. */
    async pick() {
        this._host.release();
        try {
            await this.addPaths(await pickFiles());
        } catch (e) {
            notifyAttachError(e);
        }
        this._host.reclaim();
    }

    /**
     * Ctrl+V: files copied in the file manager or an image (such as a screenshot) become attachments.
     * Returns false to let text paste normally.
     */
    paste() {
        const clipboard = getClipboard();
        const types = clipboard.get_mimetypes(St.ClipboardType.CLIPBOARD);
        if (types.includes('text/uri-list')) {
            clipboard.get_content(St.ClipboardType.CLIPBOARD, 'text/uri-list', (_c, bytes) => {
                const paths = new TextDecoder().decode(bytes.toArray()).split(/\r?\n/)
                    .filter(uri => uri.startsWith('file://'))
                    .map(uri => GLib.filename_from_uri(uri)[0]);
                this.addPaths(paths).catch(notifyAttachError);
            });
            return true;
        }
        const isText = types.some(t => t.startsWith('text/plain') || t === 'UTF8_STRING');
        if (!isText && types.includes('image/png')) {
            clipboard.get_content(St.ClipboardType.CLIPBOARD, 'image/png', async (_c, bytes) => {
                this._pastedImages++;
                try {
                    const attachment = await attachmentFromImageBytes(bytes, `Pasted image ${this._pastedImages}.png`);
                    this._add([attachment]);
                } catch (e) {
                    Main.notifyError('Claude Dock', `Could not attach the image: ${e.message}`);
                }
            });
            return true;
        }
        return false;
    }

    /** The screenshot button: hide the popup, let the GNOME screenshot tool run, and attach the picture it saves. */
    async screenshot() {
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
                await this.addPaths([file.get_path()]);
        } catch (e) {
            Main.notifyError('Claude Dock', `Could not take the screenshot: ${e.message}`);
        } finally {
            this._screenshotting = false;
            if (!this._destroyed)
                this._host.reclaim();
        }
    }

    destroy() {
        this._destroyed = true;
    }

    _add(attachments) {
        if (!this._destroyed)
            this._set([...this._list, ...attachments]);
    }

    _set(list) {
        this._list = list;
        this._onChange();
        this._chips.set(list.map(a => attachmentChip(a, () => {
            this._set(this._list.filter(x => x !== a));
            this._onRemove();
        })));
    }
}

/**
 * The text selected in the focused app and the clipboard's text: resolves to {selected, copied}.
 * Both are requested at once and used outside their callbacks, on an idle: asking for the
 * clipboard from inside the selection's callback crashes the Shell.
 */
export function readSelection() {
    return new Promise(resolve => {
        const clipboard = getClipboard();
        const texts = {selected: null, copied: null};
        let waiting = 2;
        const arrived = () => {
            if (--waiting > 0)
                return;
            GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                resolve(texts);
                return GLib.SOURCE_REMOVE;
            });
        };
        clipboard.get_text(St.ClipboardType.PRIMARY, (_c, text) => {
            texts.selected = text;
            arrived();
        });
        clipboard.get_text(St.ClipboardType.CLIPBOARD, (_c, text) => {
            texts.copied = text;
            arrived();
        });
    });
}

function notifyAttachError(e) {
    Main.notifyError('Claude Dock', `Could not attach files: ${e.message}`);
}
