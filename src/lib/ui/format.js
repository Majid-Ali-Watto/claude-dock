// Number formatting for token counts and costs.

/** 950 → "950", 12345 → "12.3k", 1000000 → "1M". */
export function formatTokens(n) {
    if (n === null || n === undefined)
        return '?';
    if (n < 1000)
        return String(n);
    if (n < 1e6)
        return `${(n / 1000).toFixed(n < 10000 ? 1 : 0).replace(/\.0$/, '')}k`;
    return `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
}

/** One reply's usage, for the line under it. */
export function formatTurnUsage({inputTokens, cachedTokens, outputTokens, quick}) {
    const cached = inputTokens ? Math.round((cachedTokens / inputTokens) * 100) : 0;
    return `${quick ? 'Quick · ' : ''}${formatTokens(inputTokens)} in (${cached}% cached) · ${formatTokens(outputTokens)} out`;
}

/** How full the context window is: "64k / 1M (6%)", or "64k · 6%" when short. */
export function formatContext(context, {short = false} = {}) {
    if (!context?.tokens)
        return '';
    if (!context.window)
        return `${formatTokens(context.tokens)} context`;
    const percent = Math.round((context.tokens / context.window) * 100);
    return short
        ? `${formatTokens(context.tokens)} · ${percent}%`
        : `${formatTokens(context.tokens)} / ${formatTokens(context.window)} (${percent}%)`;
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function clock(date) {
    const h = date.getHours() % 12 || 12;
    return `${h}:${String(date.getMinutes()).padStart(2, '0')} ${date.getHours() < 12 ? 'AM' : 'PM'}`;
}

/** When a limit resets, in local time: "7:59 AM", "tomorrow 7:59 AM" or "Sat Dec 6, 12:59 AM". */
export function formatResetTime(ms, now = Date.now()) {
    const date = new Date(ms);
    const today = new Date(now);
    const dayDiff = Math.round((new Date(date).setHours(0, 0, 0, 0) - new Date(today).setHours(0, 0, 0, 0)) / 86400000);
    if (dayDiff === 0)
        return clock(date);
    if (dayDiff === 1)
        return `tomorrow ${clock(date)}`;
    return `${DAYS[date.getDay()]} ${MONTH_NAMES[date.getMonth()]} ${date.getDate()}, ${clock(date)}`;
}

/** Time until `ms`: "in 3h 12m", "in 12m", "in 6d 2h", or "now". */
export function formatTimeLeft(ms, now = Date.now()) {
    const minutes = Math.round((ms - now) / 60000);
    if (minutes <= 0)
        return 'now';
    const d = Math.floor(minutes / 1440);
    const h = Math.floor((minutes % 1440) / 60);
    const m = minutes % 60;
    if (d > 0)
        return `in ${d}d ${h}h`;
    if (h > 0)
        return `in ${h}h ${m}m`;
    return `in ${m}m`;
}

/** "just now", "5m ago", "2h ago". */
export function formatAgo(ms, now = Date.now()) {
    const minutes = Math.floor((now - ms) / 60000);
    if (minutes < 1)
        return 'just now';
    if (minutes < 60)
        return `${minutes}m ago`;
    return `${Math.floor(minutes / 60)}h ago`;
}

/** A notification's preview of a reply: one line, Markdown marks dropped, cut at `max` characters. */
export function replyPreview(text, max = 160) {
    const plain = text.replace(/```[a-z]*\n?/gi, '').replace(/[*`#>]/g, '').replace(/\s+/g, ' ').trim();
    return plain.length > max ? `${plain.slice(0, max - 1).trimEnd()}…` : plain;
}
