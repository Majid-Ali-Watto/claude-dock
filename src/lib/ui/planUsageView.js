// The plan usage strip at the top of the popup: one bar per limit window
// (5-hour session, week) with its reset time, and a refresh button.
import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {formatAgo, formatResetTime, formatTimeLeft} from './format.js';
import {iconButton, setTooltip} from './widgets.js';

export class PlanUsageView {
    constructor(onRefresh) {
        this.actor = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'qa-plan'});

        const header = new St.BoxLayout({style_class: 'qa-plan-header'});
        const title = new St.Label({text: 'Plan usage', style_class: 'qa-plan-title', y_align: Clutter.ActorAlign.CENTER});
        setTooltip(title, 'Your Claude subscription\'s usage limits, the same ones Claude Code uses. ' +
            'Session is the rolling 5-hour window; Week is the 7-day window. When one is used up, ' +
            'requests are refused until it resets. Checking costs no tokens.');
        header.add_child(title);
        this._status = new St.Label({
            style_class: 'qa-plan-status', x_expand: true, x_align: Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.CENTER,
        });
        setTooltip(this._status, 'When these numbers were last updated: after every message, when the ' +
            'popup opens, and every 5 minutes while it stays open.');
        header.add_child(this._status);
        this._refreshButton = iconButton('view-refresh-symbolic', 'Refresh plan usage', onRefresh, 'qa-plan-refresh',
            'Check usage now (runs Claude Code\'s /usage, which costs no tokens)');
        this._refreshButton.child.icon_size = 14;
        header.add_child(this._refreshButton);
        this.actor.add_child(header);

        this._rows = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'qa-plan-rows'});
        this.actor.add_child(this._rows);
    }

    /** Redraws from a PlanUsage (also called every minute so "in 3h 12m" stays right). */
    update(usage) {
        const now = Date.now();
        this._rows.destroy_all_children();
        for (const w of usage.windows)
            this._rows.add_child(row(w, now));

        if (usage.refreshing)
            this._status.text = 'Updating…';
        else if (usage.error && usage.windows.length === 0)
            this._status.text = usage.error;
        else if (usage.updated)
            this._status.text = `Updated ${formatAgo(usage.updated, now)}`;
        else
            this._status.text = '';
        this._refreshButton.reactive = !usage.refreshing;
    }
}

function row(w, now) {
    const box = new St.BoxLayout({style_class: 'qa-plan-row'});
    const span = w.id === 'session' ? 'the current 5-hour window' : 'the current 7-day window';
    const reset = w.resetsAt
        ? `Resets ${formatResetTime(w.resetsAt, now)} (${formatTimeLeft(w.resetsAt, now)}).`
        : w.resetsText ? `Resets ${w.resetsText}.` : '';
    setTooltip(box, `${w.label}: ${w.limited ? 'limit reached' : `${w.percent}% used`} in ${span}. ${reset}\n` +
        'The bar turns amber at 80% and red at 95%.');
    box.add_child(new St.Label({text: w.label, style_class: 'qa-plan-label', y_align: Clutter.ActorAlign.CENTER}));

    const level = w.limited || w.percent >= 95 ? 'qa-bar-full' : w.percent >= 80 ? 'qa-bar-warn' : '';
    box.add_child(bar(w.percent / 100, level));
    box.add_child(new St.Label({
        text: w.limited ? 'Limit reached' : `${w.percent}%`,
        style_class: `qa-plan-percent ${level}`,
        y_align: Clutter.ActorAlign.CENTER,
    }));

    let resets = '';
    if (w.resetsAt)
        resets = `resets ${formatResetTime(w.resetsAt, now)} · ${formatTimeLeft(w.resetsAt, now)}`;
    else if (w.resetsText)
        resets = `resets ${w.resetsText}`;
    box.add_child(new St.Label({
        text: resets, style_class: 'qa-plan-reset', x_expand: true, x_align: Clutter.ActorAlign.END,
        y_align: Clutter.ActorAlign.CENTER,
    }));
    return box;
}

// A thin progress bar. Its fill uses the CSS `color` (accent, or amber/red
// when nearly full), its track the same colour, faded.
function bar(fraction, level) {
    const area = new St.DrawingArea({style_class: `qa-bar ${level}`, y_align: Clutter.ActorAlign.CENTER});
    area.connect('repaint', () => {
        const cr = area.get_context();
        const [width, height] = area.get_surface_size();
        const color = area.get_theme_node().get_foreground_color();
        const rgb = [color.red / 255, color.green / 255, color.blue / 255];
        const r = height / 2;
        const pill = w => {
            cr.newSubPath();
            cr.arc(r, r, r, Math.PI / 2, 3 * Math.PI / 2);
            cr.arc(Math.max(r, w - r), r, r, -Math.PI / 2, Math.PI / 2);
            cr.closePath();
        };
        cr.setSourceRGBA(...rgb, 0.22);
        pill(width);
        cr.fill();
        const filled = Math.min(1, Math.max(0, fraction)) * width;
        if (filled > 0) {
            cr.setSourceRGBA(...rgb, 1);
            pill(Math.max(filled, height));
            cr.fill();
        }
        cr.$dispose();
    });
    return area;
}
