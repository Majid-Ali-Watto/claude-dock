// The subscription's usage limits: the 5-hour session window and the weekly
// window(s), with their reset times.
//
// Two sources, neither of which costs tokens:
//   - every request's `rate_limit_event` (fromRateLimit), which keeps the
//     numbers current while you chat, and
//   - Claude Code's `/usage` command (refresh), which Claude Code answers
//     locally; used when the popup opens and the numbers are old.
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

/**
 * A window is {id, label, percent, resetsAt (ms since epoch, or null),
 * resetsText (as Claude Code wrote it, when it couldn't be parsed), limited}.
 */
export class PlanUsage {
    constructor(client, onChange) {
        this._client = client;
        this._onChange = onChange;
        this.windows = [];
        this.updated = 0; // ms since epoch, 0 = never
        this.error = null;
        this._refreshing = null;
        this._cancellable = new Gio.Cancellable();
    }

    get stale() {
        return Date.now() - this.updated > 2 * 60 * 1000;
    }

    get refreshing() {
        return this._refreshing !== null;
    }

    /** Updates from a request's rate_limit_event (see ClaudeClient.ask). */
    fromRateLimit(info) {
        const windows = windowsFromRateLimit(info);
        if (windows.length === 0)
            return;
        this._merge(windows);
    }

    /** Runs `/usage` (no tokens, no saved session). Calls made while one runs share it. */
    refresh() {
        this._refreshing ??= this._runUsage().finally(() => {
            this._refreshing = null;
            this._onChange(this);
        });
        this._onChange(this);
        return this._refreshing;
    }

    destroy() {
        this._cancellable.cancel();
    }

    async _runUsage() {
        let text = '';
        try {
            await this._client.ask({
                content: [{type: 'text', text: '/usage'}],
                quick: true,
                allowCommands: true,
                persist: false,
                permissionMode: 'manual',
                workingDirectory: GLib.get_home_dir(),
                onText: chunk => (text += chunk),
                cancellable: this._cancellable,
            });
            const windows = parseUsageText(text);
            if (windows.length === 0)
                throw new Error(text.trim().split('\n')[0] || 'Claude Code did not report usage');
            this.error = null;
            this._merge(windows.map(w => this._keepLimited(w)));
        } catch (e) {
            if (!(e instanceof GLib.Error && e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)))
                this.error = e.message;
        }
    }

    // `/usage` only prints a percentage, so at 99% it can't say what a request's rate_limit_event
    // did: that the server already refuses requests. A window that was limited stays limited
    // until its percentage drops, which only happens when it resets.
    _keepLimited(w) {
        const old = this.windows.find(o => o.id === w.id);
        const sameWindow = old?.limited && w.percent >= old.percent && (old.resetsAt ?? 0) > Date.now();
        return sameWindow ? {...w, limited: true} : w;
    }

    // Newer numbers replace windows with the same id; others are kept.
    _merge(windows) {
        const ids = new Set(windows.map(w => w.id));
        this.windows = [...windows, ...this.windows.filter(w => !ids.has(w.id))]
            .sort((a, b) => order(a.id) - order(b.id));
        this.updated = Date.now();
        this._onChange(this);
    }
}

const order = id => (id === 'session' ? 0 : id === 'week' ? 1 : 2);

// A window this full is worth a notification (the panel badge shows from 80%).
export const ALERT_PERCENT = 90;

/**
 * What changed between two lists of windows that is worth telling the user, as [{window, kind}]: kind
 * 'limited' when a window has just run out, 'high' when it has just passed ALERT_PERCENT. A window seen
 * for the first time says nothing: the badge already shows how full it is.
 */
export function usageAlerts(before, after) {
    const alerts = [];
    for (const window of after) {
        const old = before.find(w => w.id === window.id);
        if (!old)
            continue;
        if (window.limited && !old.limited)
            alerts.push({window, kind: 'limited'});
        else if (!window.limited && window.percent >= ALERT_PERCENT && old.percent < ALERT_PERCENT)
            alerts.push({window, kind: 'high'});
    }
    return alerts;
}

const RATE_LIMIT_WINDOWS = {
    five_hour: ['session', 'Session (5h)'],
    seven_day: ['week', 'Week'],
};

/** Windows from a rate_limit_event's rate_limit_info. */
export function windowsFromRateLimit(info) {
    return Object.entries(info?.unifiedWindows ?? {}).map(([key, w]) => {
        const [id, label] = RATE_LIMIT_WINDOWS[key] ??
            [`week:${key}`, `Week (${key.replace(/^seven_day_?/, '').replace(/_/g, ' ') || 'other'})`];
        return {
            id,
            label,
            percent: Math.round((w.utilization ?? 0) * 100),
            resetsAt: w.resetsAt ? w.resetsAt * 1000 : null,
            resetsText: null,
            limited: w.status === 'rejected',
        };
    });
}

/**
 * Windows from `/usage` output, whose lines look like
 *   Current session: 55% used · resets Nov 29, 7:59am (Asia/Karachi)
 *   Current week (all models): 14% used · resets Dec 6, 12:59am (Asia/Karachi)
 * Newer Claude Code versions add parts between them, as in "44% used · 2h 27m of 5h · resets …".
 * `now` (ms) is used to fill in the year or the day when they're left out.
 */
export function parseUsageText(text, now = Date.now()) {
    const windows = [];
    for (const line of text.split('\n')) {
        const m = line.trim().match(/^Current (session|week)(?: \(([^)]+)\))?: (\d+)% used(?: · (?!resets )[^·]*)*(?: · resets (.+?))?(?: \([^)]*\))?$/);
        if (!m)
            continue;
        const [, kind, scope, percent, resets] = m;
        const allModels = !scope || scope === 'all models';
        windows.push({
            id: kind === 'session' ? 'session' : allModels ? 'week' : `week:${scope}`,
            label: kind === 'session' ? 'Session (5h)' : allModels ? 'Week' : `Week (${scope})`,
            percent: Number(percent),
            resetsAt: resets ? parseResetTime(resets, now) : null,
            resetsText: resets ?? null,
            limited: Number(percent) >= 100,
        });
    }
    return windows;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** "Nov 29, 7:59am" or "8am" (local time) → ms since epoch, or null. */
export function parseResetTime(text, now = Date.now()) {
    const m = text.trim().match(/^(?:([A-Za-z]{3})[a-z]* (\d{1,2}),? )?(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/i);
    if (!m)
        return null;
    const [, month, day, hour, minute = '0', ampm] = m;
    const h = (Number(hour) % 12) + (ampm.toLowerCase() === 'pm' ? 12 : 0);
    const today = new Date(now);
    const date = new Date(today.getFullYear(), today.getMonth(), today.getDate(), h, Number(minute));
    if (month) {
        const monthIndex = MONTHS.indexOf(month.toLowerCase());
        if (monthIndex < 0)
            return null;
        date.setMonth(monthIndex, Number(day));
        // "Jan 2" seen in December is next year.
        if (date.getTime() < now - 24 * 3600 * 1000)
            date.setFullYear(date.getFullYear() + 1);
    } else if (date.getTime() < now) {
        date.setDate(date.getDate() + 1); // a time that has passed today means tomorrow
    }
    return date.getTime();
}
