// Tooltips for St actors (St has none of its own): one on screen at a time, shown after
// the pointer rests on an actor and kept on the actor's monitor.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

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
        else if (!actor.has_key_focus())
            hideTooltip(actor);
    });
    // Buttons explain themselves to keyboard users too. (Not text boxes: they take
    // the focus whenever the popup opens, and a tooltip each time would be noise.)
    if (actor instanceof St.Button) {
        actor.connect('key-focus-in', () => scheduleTooltip(actor));
        actor.connect('key-focus-out', () => {
            if (!actor.hover)
                hideTooltip(actor);
        });
    }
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
        if ((actor.hover || actor.has_key_focus()) && actor.mapped)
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
