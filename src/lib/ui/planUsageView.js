// The plan usage strip at the top of the popup. Folded, it is one row: "Plan
// usage", the short figures ("Session 46% · Weekly 29%"), when they were
// updated, a refresh button and a button that unfolds the details. Unfolded, each
// limit has a title with its reset time and a bar with the percentage inside it.
import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import PangoCairo from 'gi://PangoCairo';
import St from 'gi://St';

import {formatAgo, formatResetTime, formatTimeLeft} from './format.js';
import {iconButton, setTooltip} from './widgets.js';

// What each limit window is called, and how long it is.
const WINDOWS = {session: ['Session', '5-hour window'], week: ['Weekly', '7-day window']};

const nameOf = w => WINDOWS[w.id]?.[0] ?? w.label;
const levelOf = w => (w.limited || w.percent >= 95 ? 'qa-bar-full' : w.percent >= 80 ? 'qa-bar-warn' : '');
const figureOf = w => (w.limited ? 'limit reached' : `${w.percent}%`);

export class PlanUsageView {
    constructor(onRefresh) {
        this._open = false; // the details are shown
        this._usage = {windows: []};
        this.actor = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'qa-plan'});

        const header = new St.BoxLayout({style_class: 'qa-plan-header'});
        const title = new St.Label({text: 'Plan usage', style_class: 'qa-plan-title', y_align: Clutter.ActorAlign.CENTER});
        setTooltip(title, 'Your Claude subscription\'s usage limits, the same ones Claude Code uses. ' +
            'Session is the rolling 5-hour window; Weekly is the 7-day window. When one is used up, ' +
            'requests are refused until it resets. Checking costs no tokens.');
        header.add_child(title);
        // The figures, folded or not: "Session 46%  Weekly 29%", amber from 80% and red from 95%.
        this._figures = new St.BoxLayout({style_class: 'qa-plan-figures', y_align: Clutter.ActorAlign.CENTER});
        header.add_child(this._figures);
        this._status = new St.Label({
            style_class: 'qa-plan-status', x_expand: true, x_align: Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._status.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        setTooltip(this._status, 'When these numbers were last updated: after every message, when the ' +
            'popup opens, and every 5 minutes while it stays open.');
        header.add_child(this._status);
        this._refreshButton = iconButton('view-refresh-symbolic', 'Refresh plan usage', onRefresh, 'qa-plan-refresh',
            'Check usage now (runs Claude Code\'s /usage, which costs no tokens)');
        this._refreshButton.child.icon_size = 14;
        header.add_child(this._refreshButton);
        this._toggle = iconButton('window-maximize-symbolic', 'Show the usage details', () => {
            this._open = !this._open;
            this.update(this._usage);
        }, 'qa-plan-refresh');
        this._toggle.child.icon_size = 14;
        header.add_child(this._toggle);
        this.actor.add_child(header);

        this._rows = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'qa-plan-rows'});
        this.actor.add_child(this._rows);
    }

    /** Redraws from a PlanUsage (also called every minute so "in 3h 12m" stays right). */
    update(usage) {
        this._usage = usage;
        const now = Date.now();

        this._figures.destroy_all_children();
        for (const w of usage.windows) {
            this._figures.add_child(new St.Label({
                text: `${nameOf(w)} ${figureOf(w)}`, style_class: `qa-plan-figure ${levelOf(w)}`,
                y_align: Clutter.ActorAlign.CENTER,
            }));
        }

        this._rows.destroy_all_children();
        this._rows.visible = this._open && usage.windows.length > 0;
        if (this._rows.visible) {
            for (const w of usage.windows)
                this._rows.add_child(section(w, now));
        }
        this._toggle.child.icon_name = this._open ? 'window-minimize-symbolic' : 'window-maximize-symbolic';
        this._toggle.accessible_name = this._open ? 'Hide the usage details' : 'Show the usage details';
        setTooltip(this._toggle, this._open ? 'Fold this into one row to save space'
            : 'Show each limit with its reset time and a bar');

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

// One limit: its name with when it resets, and a bar with the percentage inside.
function section(w, now) {
    const box = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'qa-plan-section'});
    const head = new St.BoxLayout({style_class: 'qa-plan-row'});
    head.add_child(new St.Label({text: nameOf(w), style_class: 'qa-plan-label', y_align: Clutter.ActorAlign.CENTER}));
    let resets = '';
    if (w.resetsAt)
        resets = `resets ${formatResetTime(w.resetsAt, now)} · ${formatTimeLeft(w.resetsAt, now)}`;
    else if (w.resetsText)
        resets = `resets ${w.resetsText}`;
    head.add_child(new St.Label({
        text: resets, style_class: 'qa-plan-reset', x_expand: true, x_align: Clutter.ActorAlign.END,
        y_align: Clutter.ActorAlign.CENTER,
    }));
    box.add_child(head);
    box.add_child(bar(w.percent / 100, w.limited ? 'Limit reached' : `${w.percent}%`, levelOf(w)));
    const span = WINDOWS[w.id]?.[1] ?? 'the current window';
    setTooltip(box, `${nameOf(w)}: ${w.limited ? 'limit reached' : `${w.percent}% used`} in the current ${span}` +
        `${resets ? `, ${resets}` : ''}.\nThe bar turns amber at 80% and red at 95%.`);
    return box;
}

// A progress bar with `text` drawn inside it. The fill uses the CSS `color` (accent, or amber/red
// when nearly full) and the track the same colour, faded. The text is inside the fill when it fits
// there (in a colour that reads on the fill), and just after the fill when it does not.
function bar(fraction, text, level) {
    const area = new St.DrawingArea({style_class: `qa-bar ${level}`, x_expand: true});
    area.connect('repaint', () => {
        const cr = area.get_context();
        const [width, height] = area.get_surface_size();
        const node = area.get_theme_node();
        const color = node.get_foreground_color();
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
        const filled = Math.max(height, Math.min(1, Math.max(0, fraction)) * width);
        cr.setSourceRGBA(...rgb, 1);
        pill(filled);
        cr.fill();

        const layout = PangoCairo.create_layout(cr);
        layout.set_font_description(node.get_font());
        layout.set_text(text, -1);
        const [textWidth, textHeight] = layout.get_pixel_size();
        const inside = textWidth + 2 * PAD <= filled;
        // Dark text on a light fill, white on a dark one.
        const light = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2] > 0.6;
        // Off the fill the text sits on the track, so it takes the style's text colour (-qa-ink in the stylesheets).
        const [found, track] = node.lookup_color('-qa-ink', false);
        const ink = inside ? (light ? [0.1, 0.1, 0.1] : [1, 1, 1])
            : found ? [track.red / 255, track.green / 255, track.blue / 255] : [0.85, 0.85, 0.85];
        cr.setSourceRGBA(...ink, 1);
        cr.moveTo(inside ? filled - textWidth - PAD : filled + PAD, (height - textHeight) / 2);
        PangoCairo.show_layout(cr, layout);
        cr.$dispose();
    });
    return area;
}

const PAD = 6;
