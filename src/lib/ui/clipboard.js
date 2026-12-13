// The only place that touches the system clipboard. The extension needs it for what the user asks
// for: copy buttons and /copy, Copy/Cut/Paste in the message box, pasting files, images and text as
// attachments, and the "Clipboard" attachment. It only reads the clipboard on those user actions.
import St from 'gi://St';

/** The clipboard, for reading (`get_text`, `get_mimetypes`, `get_content`). */
export function clipboard() {
    return St.Clipboard.get_default();
}

/** Puts `text` on the clipboard. */
export function copyText(text) {
    clipboard().set_text(St.ClipboardType.CLIPBOARD, text);
}
