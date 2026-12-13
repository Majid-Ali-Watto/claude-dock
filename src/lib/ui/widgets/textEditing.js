// Editing behaviour for Clutter.Text, the same in the message box and in selectable labels:
// clipboard keys, a right-click menu, triple-click selection and a blinking caret.
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import St from 'gi://St';

import {closeMenuOf, popupMenu} from './menus.js';
import {clipboard as getClipboard, copyText} from '../clipboard.js';

/**
 * Lets the user select a label's text with the mouse and copy it with Ctrl+C. Only for text that is not
 * itself a button: a reactive label would take the click that the button needs.
 */
export function makeSelectable(label) {
    const text = label.clutter_text;
    text.set({reactive: true, selectable: true, editable: false});
    clipboardKeys(text);
    contextMenu(text);
    tripleClickSelects(text);
    // The theme's selection colours don't reach a label (CSS can't set them), and the default blends into
    // the backgrounds here: use the accent blue with white text, which reads on light and dark alike.
    text.selection_color = rgb(0x35, 0x84, 0xe4);
    text.selected_text_color = rgb(0xff, 0xff, 0xff);
    return label;
}

/**
 * One clipboard action on a Clutter.Text: 'copy', 'cut', 'paste' or 'all' (select all). Cut and paste
 * only act on an editable text. Returns false when there was nothing to do.
 */
function clipboardAction(text, action) {
    const clipboard = getClipboard();
    const selected = text.get_selection();
    switch (action) {
    case 'all':
        text.set_selection(0, -1);
        return true;
    case 'copy':
    case 'cut':
        if (!selected)
            return false;
        copyText(selected);
        if (action === 'cut' && text.editable)
            text.delete_selection();
        return true;
    case 'paste':
        if (!text.editable)
            return false;
        // Asynchronous: the clipboard's owner may be another program.
        clipboard.get_text(St.ClipboardType.CLIPBOARD, (_clipboard, pasted) => {
            if (!pasted)
                return;
            text.delete_selection();
            text.insert_text(pasted, text.get_cursor_position());
        });
        return true;
    }
    return false;
}

/**
 * Ctrl+C / Ctrl+Insert copy the selection, Ctrl+A selects all, and in an editable text Ctrl+X /
 * Shift+Delete cut and Ctrl+V / Shift+Insert paste. St.Entry does this on its own; a selectable
 * label does not, so selected text there could not be copied. Handled here for both so they act alike.
 */
export function clipboardKeys(text) {
    text.connect('key-press-event', (_actor, event) => {
        const state = event.get_state();
        const ctrl = (state & Clutter.ModifierType.CONTROL_MASK) !== 0;
        const shift = (state & Clutter.ModifierType.SHIFT_MASK) !== 0;
        const alt = (state & Clutter.ModifierType.MOD1_MASK) !== 0;
        const key = event.get_key_symbol();
        const letter = (...keys) => ctrl && !alt && keys.includes(key);
        let action = null;
        if (letter(Clutter.KEY_c, Clutter.KEY_C) || (ctrl && key === Clutter.KEY_Insert))
            action = 'copy';
        else if (letter(Clutter.KEY_x, Clutter.KEY_X) || (shift && !ctrl && key === Clutter.KEY_Delete))
            action = 'cut';
        else if (letter(Clutter.KEY_v, Clutter.KEY_V) || (shift && !ctrl && key === Clutter.KEY_Insert))
            action = 'paste';
        else if (letter(Clutter.KEY_a, Clutter.KEY_A))
            action = 'all';
        return action && clipboardAction(text, action) ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
    });
}

// Clicks closer than this in time and place count as one multiple click.
const CLICK_MS = 500;
const CLICK_PIXELS = 5;

/**
 * A triple click selects the whole paragraph (up to the line breaks around it), as a double click
 * selects a word. Clutter's own triple click selects one wrapped line only, and it does so in its own
 * time (on the press or the release), so the paragraph is kept as the selection until the click is over.
 * The first two clicks of the triple have already selected a word, so the paragraph is the one around it.
 */
export function tripleClickSelects(text) {
    // The Shell's Clutter gives events no click count, so the clicks are counted here.
    let clicks = 0;
    let lastTime = 0;
    let lastX = 0;
    let lastY = 0;
    let paragraph = null; // [start, end] while a triple click is being made
    let fixing = false;
    const apply = () => {
        if (!paragraph)
            return;
        const [start, end] = paragraph;
        if (text.get_selection_bound() === start && text.get_cursor_position() === end)
            return;
        fixing = true;
        text.set_selection(start, end);
        fixing = false;
    };
    const keep = () => {
        if (!fixing)
            apply();
    };
    text.connect('notify::selection-bound', keep);
    text.connect('notify::cursor-position', keep);
    // 'captured-event': in the Shell's Clutter a Text's own click handling consumes the button events
    // before 'button-press-event' is emitted, so that signal never arrives.
    text.connect('captured-event', (_actor, event) => {
        const type = event.type();
        if (type === Clutter.EventType.BUTTON_RELEASE) {
            if (!paragraph)
                return Clutter.EVENT_PROPAGATE;
            apply();
            return Clutter.EVENT_STOP;
        }
        if (type !== Clutter.EventType.BUTTON_PRESS || event.get_button() !== Clutter.BUTTON_PRIMARY)
            return Clutter.EVENT_PROPAGATE;
        const [x, y] = event.get_coords();
        const time = event.get_time();
        const again = time - lastTime <= CLICK_MS && Math.abs(x - lastX) <= CLICK_PIXELS && Math.abs(y - lastY) <= CLICK_PIXELS;
        clicks = again ? clicks + 1 : 1;
        [lastTime, lastX, lastY] = [time, x, y];
        paragraph = null;
        if (clicks !== 3)
            return Clutter.EVENT_PROPAGATE;
        clicks = 0;
        const chars = Array.from(text.text); // Clutter counts characters, not UTF-16 units
        const cursor = text.get_cursor_position();
        const bound = text.get_selection_bound();
        const at = Math.floor(((cursor < 0 ? chars.length : cursor) + (bound < 0 ? chars.length : bound)) / 2);
        let start = at;
        while (start > 0 && chars[start - 1] !== '\n')
            start--;
        let end = at;
        while (end < chars.length && chars[end] !== '\n')
            end++;
        text.grab_key_focus();
        paragraph = [start, end];
        apply();
        // The release may never reach this actor: the paragraph must not stay forced on the selection.
        const mine = paragraph;
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
            if (paragraph === mine)
                paragraph = null;
            return GLib.SOURCE_REMOVE;
        });
        return Clutter.EVENT_STOP;
    });
}

/**
 * A right-click menu with Cut, Copy, Paste and Select all (Cut and Paste only for an editable text),
 * opened where the pointer is.
 */
export function contextMenu(text) {
    text.connect('captured-event', (_actor, event) => {
        if (event.type() !== Clutter.EventType.BUTTON_PRESS || event.get_button() !== Clutter.BUTTON_SECONDARY)
            return Clutter.EVENT_PROPAGATE;
        const [x, y] = event.get_coords();
        const hasSelection = text.get_selection() !== '';
        const run = action => () => {
            text.grab_key_focus();
            clipboardAction(text, action);
        };
        popupMenu(x, y, text, [
            ['Cut', run('cut'), text.editable && hasSelection],
            ['Copy', run('copy'), hasSelection],
            ['Paste', run('paste'), text.editable],
            ['Select all', run('all'), text.text !== ''],
        ]);
        return Clutter.EVENT_STOP;
    });
    text.connect('destroy', () => closeMenuOf(text));
}

// Shell 47 replaced Clutter.Color with Cogl.Color; both are filled in the same way.
function rgb(red, green, blue) {
    const color = new (Clutter.Color ?? Cogl.Color)();
    Object.assign(color, {red, green, blue, alpha: 255});
    return color;
}

/**
 * Makes the caret of a Clutter.Text blink, at the system's rate and only if the system blinks carets
 * (Settings → Accessibility → Typing → Cursor Blinking). Clutter.Text has no blinking of its own, so
 * without this the caret stays solid. It is solid while the user types or moves it, like GTK's.
 */
export function blinkCaret(text) {
    const settings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    let timerId = 0;
    let toggling = false;
    const show = visible => {
        toggling = true;
        text.cursor_visible = visible;
        toggling = false;
    };
    const stop = () => {
        if (timerId)
            GLib.source_remove(timerId);
        timerId = 0;
    };
    const start = () => {
        stop();
        if (!text.has_key_focus() || !text.mapped)
            return;
        show(true);
        if (!settings.get_boolean('cursor-blink'))
            return;
        const half = Math.max(200, settings.get_int('cursor-blink-time') / 2);
        timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, half, () => {
            show(!text.cursor_visible);
            return GLib.SOURCE_CONTINUE;
        });
    };
    // After Clutter's own handling, which sets the caret visible or hidden as focus changes.
    text.connect_after('key-focus-in', start);
    text.connect_after('key-focus-out', stop);
    text.connect('cursor-changed', () => {
        if (!toggling)
            start();
    });
    text.connect('notify::mapped', () => (text.mapped ? start() : stop()));
    text.connect('destroy', stop);
}
