// Small widgets shared by the popup's views.
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

/**
 * Runs `callback` before the next redraw (`laterAdd`), like Meta's "laters". GNOME Shell 46 moved them
 * to the compositor (`global.compositor.get_laters()`); 45 has Meta.later_add. Returns an id for `laterRemove`.
 */
export function laterAdd(callback) {
    const laters = global.compositor.get_laters?.();
    return laters ? laters.add(Meta.LaterType.BEFORE_REDRAW, callback)
        : Meta.later_add(Meta.LaterType.BEFORE_REDRAW, callback);
}

export function laterRemove(id) {
    const laters = global.compositor.get_laters?.();
    if (laters)
        laters.remove(id);
    else
        Meta.later_remove(id);
}

const TOOLTIP_DELAY_MS = 500;
const TOOLTIP_MAX_WIDTH = 320; // px; longer text wraps
const TOOLTIP_GAP = 6;

const tooltipTexts = new WeakMap();
let tooltip = null; // {label, owner}: the one tooltip on screen
let tooltipTimeoutId = 0;

/**
 * Shows `text` (a string, or a function returning one, read each time) in
 * a tooltip while the pointer rests on `actor`. Calling it again replaces
 * the text. Empty text shows nothing.
 */
export function setTooltip(actor, text) {
    const connected = tooltipTexts.has(actor);
    tooltipTexts.set(actor, text);
    if (connected)
        return;
    actor.reactive = true;
    actor.track_hover = true;
    actor.connect('notify::hover', () => {
        if (actor.hover)
            scheduleTooltip(actor);
        else
            hideTooltip(actor);
    });
    // Clicking, closing the popup or destroying the actor hides it.
    actor.connect('button-press-event', () => {
        hideTooltip(actor);
        return Clutter.EVENT_PROPAGATE;
    });
    actor.connect('notify::mapped', () => {
        if (!actor.mapped)
            hideTooltip(actor);
    });
    actor.connect('destroy', () => hideTooltip(actor));
}

function scheduleTooltip(actor) {
    hideTooltip();
    tooltipTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, TOOLTIP_DELAY_MS, () => {
        tooltipTimeoutId = 0;
        if (actor.hover && actor.mapped)
            showTooltip(actor);
        return GLib.SOURCE_REMOVE;
    });
}

function showTooltip(actor) {
    let text = tooltipTexts.get(actor);
    text = typeof text === 'function' ? text() : text;
    if (!text)
        return;
    const label = new St.Label({text, style_class: 'qa-tooltip'});
    label.clutter_text.line_wrap = true;
    label.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
    label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
    Main.uiGroup.add_child(label);
    const [, naturalWidth] = label.get_preferred_width(-1);
    if (naturalWidth > TOOLTIP_MAX_WIDTH)
        label.width = TOOLTIP_MAX_WIDTH;
    const [, height] = label.get_preferred_height(label.width);

    // Below the actor, centred and kept on its monitor; above if it doesn't fit.
    const [x, y] = actor.get_transformed_position();
    const [w, h] = actor.get_transformed_size();
    const monitor = Main.layoutManager.findMonitorForActor(actor) ?? Main.layoutManager.primaryMonitor;
    const left = Math.round(Math.min(Math.max(x + w / 2 - label.width / 2, monitor.x + TOOLTIP_GAP),
        monitor.x + monitor.width - label.width - TOOLTIP_GAP));
    let top = y + h + TOOLTIP_GAP;
    if (top + height > monitor.y + monitor.height)
        top = y - height - TOOLTIP_GAP;
    label.set_position(left, Math.round(top));
    tooltip = {label, owner: actor};
}

// Hides the tooltip (only if it belongs to `owner`, when given) and cancels a pending one.
function hideTooltip(owner = null) {
    if (tooltipTimeoutId) {
        GLib.source_remove(tooltipTimeoutId);
        tooltipTimeoutId = 0;
    }
    if (tooltip && (!owner || tooltip.owner === owner)) {
        tooltip.label.destroy();
        tooltip = null;
    }
}

export function iconButton(iconName, accessibleName, onClicked, extraClass = '', tooltipText = '') {
    const button = new St.Button({
        style_class: `qa-icon-button ${extraClass}`,
        child: new St.Icon({icon_name: iconName, icon_size: 16}),
        accessible_name: accessibleName,
        can_focus: true,
    });
    button.connect('clicked', onClicked);
    if (tooltipText)
        setTooltip(button, tooltipText);
    return button;
}

/** A rounded text button, such as the mode, model and effort chips. */
export function chipButton(accessibleName, onClicked, tooltipText = '') {
    const button = new St.Button({style_class: 'qa-chip', accessible_name: accessibleName, can_focus: true});
    button.connect('clicked', onClicked);
    if (tooltipText)
        setTooltip(button, tooltipText);
    return button;
}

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
    const clipboard = St.Clipboard.get_default();
    const selected = text.get_selection();
    switch (action) {
    case 'all':
        text.set_selection(0, -1);
        return true;
    case 'copy':
    case 'cut':
        if (!selected)
            return false;
        clipboard.set_text(St.ClipboardType.CLIPBOARD, selected);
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

let openContextMenu = null; // the one menu on screen: {menu, anchor, owner}

function closeContextMenu() {
    if (!openContextMenu)
        return;
    const {menu, anchor} = openContextMenu;
    openContextMenu = null;
    menu.destroy();
    anchor.destroy();
}

/**
 * A real popup menu on top of the dock's own, opened with its top-left corner at (x, y).
 * `entries` are [label, run, enabled = true]; `owner` is the actor it belongs to (the menu goes
 * with it when it is destroyed).
 */
export function popupMenu(x, y, owner, entries) {
    closeContextMenu();
    // The menu points at a 1-pixel actor at that spot.
    const anchor = new St.Widget({x, y, width: 1, height: 1});
    Main.uiGroup.add_child(anchor);
    const menu = new PopupMenu.PopupMenu(anchor, 0.0, St.Side.TOP);
    Main.uiGroup.add_child(menu.actor);
    menu.actor.hide();
    const manager = new PopupMenu.PopupMenuManager(anchor);
    manager.addMenu(menu);
    for (const [label, run, enabled = true] of entries)
        menu.addAction(label, run).setSensitive(enabled);
    openContextMenu = {menu, anchor, owner};
    menu.connect('open-state-changed', (_menu, open) => {
        // Destroyed after the click that closed it has been handled.
        if (!open)
            GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                if (openContextMenu?.menu === menu)
                    closeContextMenu();
                return GLib.SOURCE_REMOVE;
            });
    });
    menu.open();
}

/** A menu just under `button`, whose entries are as in `popupMenu`. */
export function menuUnder(button, entries) {
    const [x, y] = button.get_transformed_position();
    popupMenu(x, y + button.height, button, entries);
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
    text.connect('destroy', () => {
        if (openContextMenu?.owner === text)
            closeContextMenu();
    });
}

/**
 * An icon button that copies `getText()` to the clipboard and shows a tick afterwards.
 * `getText` may be a string or a function, for text that is not known yet.
 */
export function copyIconButton(getText, tooltipText, {size = 12, accessibleName = 'Copy'} = {}) {
    const button = new St.Button({
        style_class: 'qa-icon-button qa-copy',
        child: new St.Icon({icon_name: 'edit-copy-symbolic', icon_size: size}),
        accessible_name: accessibleName,
        y_align: Clutter.ActorAlign.START,
        can_focus: true,
    });
    setTooltip(button, tooltipText);
    button.connect('clicked', () => {
        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, typeof getText === 'function' ? getText() : getText);
        button.child.icon_name = 'object-select-symbolic';
    });
    return button;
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

/** A label that wraps long text onto more lines instead of cutting it off. */
export function wrappedLabel(text, styleClass = '') {
    const label = new St.Label({text, style_class: styleClass, x_expand: true});
    label.clutter_text.line_wrap = true;
    label.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
    label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
    makeSelectable(label);
    return label;
}

/**
 * A row of attachment chips that scrolls sideways when it is full.
 * (Clutter.FlowLayout would wrap them, but in GNOME Shell 50 it gives
 * St children no height, so they are not drawn.)
 */
export class ChipRow {
    constructor() {
        this._box = new St.BoxLayout({style_class: 'qa-chips'});
        this.actor = new St.ScrollView({
            style_class: 'qa-chips-scroll',
            hscrollbar_policy: St.PolicyType.EXTERNAL,
            vscrollbar_policy: St.PolicyType.NEVER,
            x_expand: true,
        });
        this.actor.set_child(this._box);
    }

    /** Replaces the chips; the row hides itself when there are none. */
    set(chips) {
        this._box.destroy_all_children();
        for (const chip of chips)
            this._box.add_child(chip);
        this.actor.visible = chips.length > 0;
    }
}

/** A small tag for an attached file or image, with an optional remove button. */
export function attachmentChip({kind, name, path, text}, onRemove = null) {
    const chip = new St.BoxLayout({style_class: 'qa-attachment'});
    if (kind === 'image')
        setTooltip(chip, `${name}\nImage, sent with the message.`);
    else if (kind === 'text')
        setTooltip(chip, text ? `${name}\nSent with the message as text:\n${text.slice(0, 300)}${text.length > 300 ? '…' : ''}`
            : `${name}\nText that was sent with the message.`);
    else
        setTooltip(chip, `${path ?? name}\nClaude reads this file from its folder, which it is allowed to read for this ` +
            'message. In quick mode, small text files are sent inline instead.');
    chip.add_child(new St.Icon({
        icon_name: kind === 'image' ? 'image-x-generic-symbolic'
            : kind === 'text' ? 'edit-paste-symbolic' : 'text-x-generic-symbolic',
        icon_size: 12,
        y_align: Clutter.ActorAlign.CENTER,
    }));
    const label = new St.Label({text: name, style_class: 'qa-attachment-name', y_align: Clutter.ActorAlign.CENTER});
    label.clutter_text.ellipsize = Pango.EllipsizeMode.MIDDLE;
    chip.add_child(label);
    if (onRemove) {
        const remove = new St.Button({
            style_class: 'qa-attachment-remove',
            child: new St.Icon({icon_name: 'window-close-symbolic', icon_size: 10}),
            accessible_name: `Remove ${name}`,
            can_focus: true,
        });
        remove.connect('clicked', onRemove);
        setTooltip(remove, 'Remove this attachment');
        chip.add_child(remove);
    }
    return chip;
}
