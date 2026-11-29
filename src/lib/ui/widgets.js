// Small widgets shared by the popup's views.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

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

/** A label that wraps long text onto more lines instead of cutting it off. */
export function wrappedLabel(text, styleClass = '') {
    const label = new St.Label({text, style_class: styleClass, x_expand: true});
    label.clutter_text.line_wrap = true;
    label.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
    label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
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
