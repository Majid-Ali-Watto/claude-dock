// Small widgets shared by the popup's views. Tooltips, menus and text editing are in
// tooltip.js, menus.js and textEditing.js.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {makeSelectable} from './textEditing.js';
import {setTooltip} from './tooltip.js';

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

// Buttons turned off with setEnabled: they stay reactive, so their tooltips still say why.
const disabledButtons = new WeakSet();

/**
 * Turns a button made by iconButton or chipButton on or off. An off button is dimmed, skipped by
 * the keyboard and ignores clicks, but keeps its tooltip (a non-reactive actor gets no hover).
 */
export function setEnabled(button, enabled) {
    if (enabled)
        disabledButtons.delete(button);
    else
        disabledButtons.add(button);
    button.opacity = enabled ? 255 : 102;
    button.can_focus = enabled;
}

function connectClicked(button, onClicked) {
    button.connect('clicked', (...args) => {
        if (!disabledButtons.has(button))
            onClicked(...args);
    });
}

export function iconButton(iconName, accessibleName, onClicked, extraClass = '', tooltipText = '') {
    const button = new St.Button({
        style_class: `qa-icon-button ${extraClass}`,
        child: new St.Icon({icon_name: iconName, icon_size: 16}),
        accessible_name: accessibleName,
        can_focus: true,
    });
    connectClicked(button, onClicked);
    if (tooltipText)
        setTooltip(button, tooltipText);
    return button;
}

/** A rounded text button, such as the mode, model and effort chips. */
export function chipButton(accessibleName, onClicked, tooltipText = '') {
    const button = new St.Button({style_class: 'qa-chip', accessible_name: accessibleName, can_focus: true});
    connectClicked(button, onClicked);
    if (tooltipText)
        setTooltip(button, tooltipText);
    return button;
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
        showCopied(button, () => {
            button.child.icon_name = 'object-select-symbolic';
        }, () => {
            button.child.icon_name = 'edit-copy-symbolic';
        });
    });
    return button;
}

const COPIED_MS = 1500;

/**
 * Runs `show` now and `restore` a moment later, so a copy button confirms the copy and then is
 * ready for the next one. Nothing runs after the button is gone.
 */
export function showCopied(button, show, restore) {
    show();
    if (button._qaCopiedId)
        GLib.source_remove(button._qaCopiedId);
    if (!button._qaCopiedDestroyHooked) {
        button._qaCopiedDestroyHooked = true;
        button.connect('destroy', () => {
            if (button._qaCopiedId)
                GLib.source_remove(button._qaCopiedId);
            button._qaCopiedId = 0;
        });
    }
    button._qaCopiedId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, COPIED_MS, () => {
        button._qaCopiedId = 0;
        restore();
        return GLib.SOURCE_REMOVE;
    });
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
