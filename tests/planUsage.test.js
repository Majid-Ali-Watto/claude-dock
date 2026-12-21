import {PlanUsage, parseResetTime, parseUsageText, usageAlerts, windowsFromRateLimit} from '../src/lib/claude/planUsage.js';
import {formatAgo, formatResetTime, formatTimeLeft} from '../src/lib/ui/format.js';
import {equal} from './assert.js';

const NOW = new Date(2026, 10, 29, 3, 30).getTime(); // Sun Nov 29 2026, 3:30 AM local

// Real /usage output (trimmed).
const USAGE = `You are currently using your subscription to power your Claude Code usage

Current session: 55% used · resets Nov 29, 7:59am (Asia/Karachi)
Current week (all models): 14% used · resets Dec 6, 12:59am (Asia/Karachi)
Current week (Opus): 3% used · resets Dec 6, 12:59am (Asia/Karachi)

What's contributing to your usage?`;

export function parsesUsageOutput() {
    const windows = parseUsageText(USAGE, NOW);
    equal(windows.map(w => [w.id, w.label, w.percent]),
        [['session', 'Session (5h)', 55], ['week', 'Week', 14], ['week:Opus', 'Week (Opus)', 3]], 'windows');
    equal(new Date(windows[0].resetsAt).toString(), new Date(2026, 10, 29, 7, 59).toString(), 'session reset');
    equal(new Date(windows[1].resetsAt).toString(), new Date(2026, 11, 6, 0, 59).toString(), 'week reset');
}

// Claude Code 2.1.3xx: how far into the window, between the figure and the reset.
export function parsesUsageOutputWithProgress() {
    const windows = parseUsageText(`You are currently using your subscription to power your Claude Code usage

Current session: 44% used · 2h 27m of 5h · resets Nov 29, 7:59am (Asia/Karachi)
Current week (all models): 88% used · day 7 of 7 · resets Dec 6, 1am (Asia/Karachi)`, NOW);
    equal(windows.map(w => [w.id, w.percent, w.resetsText]),
        [['session', 44, 'Nov 29, 7:59am'], ['week', 88, 'Dec 6, 1am']], 'windows');
    equal(new Date(windows[1].resetsAt).toString(), new Date(2026, 11, 6, 1, 0).toString(), 'week reset');
}

export function resetTimesWithoutADate() {
    equal(new Date(parseResetTime('8am', NOW)).toString(), new Date(2026, 10, 29, 8, 0).toString(), 'later today');
    equal(new Date(parseResetTime('3am', NOW)).toString(), new Date(2026, 10, 30, 3, 0).toString(), 'passed: tomorrow');
    equal(new Date(parseResetTime('Jan 2, 12pm', new Date(2026, 11, 30).getTime())).getFullYear(), 2027, 'next year');
    equal(parseResetTime('soon', NOW), null, 'unparsable');
}

export function rateLimitEvent() {
    const windows = windowsFromRateLimit({
        unifiedWindows: {
            five_hour: {utilization: 0.55, resetsAt: 1795921200, status: 'allowed'},
            seven_day: {utilization: 0.14, resetsAt: 1796500800, status: 'allowed'},
        },
    });
    equal(windows.map(w => [w.id, w.percent, w.resetsAt, w.limited]),
        [['session', 55, 1795921200000, false], ['week', 14, 1796500800000, false]], 'windows');
}

export function formatsResetTimes() {
    equal(formatResetTime(new Date(2026, 10, 29, 7, 59).getTime(), NOW), '7:59 AM', 'today');
    equal(formatResetTime(new Date(2026, 10, 30, 0, 5).getTime(), NOW), 'tomorrow 12:05 AM', 'tomorrow');
    equal(formatResetTime(new Date(2026, 11, 6, 0, 59).getTime(), NOW), 'Sun Dec 6, 12:59 AM', 'later');
    equal(formatTimeLeft(new Date(2026, 10, 29, 7, 59).getTime(), NOW), 'in 4h 29m', 'hours');
    equal(formatTimeLeft(new Date(2026, 11, 6, 0, 59).getTime(), NOW), 'in 6d 21h', 'days');
    equal(formatAgo(NOW - 5 * 60000, NOW), '5m ago', 'ago');
}

export function limitSurvivesUsageRefresh() {
    const usage = new PlanUsage(null, () => {});
    const resetsAt = Math.floor(Date.now() / 1000) + 3600;
    usage.fromRateLimit({unifiedWindows: {seven_day: {utilization: 0.99, resetsAt, status: 'rejected'}}});
    const [kept] = parseUsageText('Current week (all models): 99% used').map(w => usage._keepLimited(w));
    equal(kept.limited, true, '/usage at 99% keeps the limit');
    const [reset] = parseUsageText('Current week (all models): 4% used').map(w => usage._keepLimited(w));
    equal(reset.limited, false, 'a lower percentage means it reset');
}

export function alertsWhenAWindowFillsUp() {
    const w = (id, percent, limited = false) => ({id, label: id, percent, limited, resetsAt: null, resetsText: null});
    equal(usageAlerts([], [w('session', 95)]), [], 'first sight: the badge says it');
    equal(usageAlerts([w('session', 85)], [w('session', 91)]).map(a => a.kind), ['high'], 'passes 90%');
    equal(usageAlerts([w('session', 91)], [w('session', 93)]), [], 'once');
    equal(usageAlerts([w('session', 93), w('week', 20)], [w('session', 100, true), w('week', 21)]).map(a => [a.window.id, a.kind]),
        [['session', 'limited']], 'runs out');
}
