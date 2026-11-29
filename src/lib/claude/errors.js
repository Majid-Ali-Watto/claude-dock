// What went wrong, in words that say what to do. Claude Code's own messages
// (a stderr line, an API error) are kept as details, but not shown first.

// What Claude Code says when the user isn't signed in (or the key or token is no good).
const NOT_SIGNED_IN = /not logged in|\/login|invalid api key|authentication_error|oauth token has expired|\b401\b/i;

const RULES = [
    [/ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|fetch failed|network|could not resolve|unable to connect|socket hang up|offline/i,
        'Couldn\'t reach Claude.', 'Check your internet connection, then send the message again.'],
    [/overloaded|\b529\b/i,
        'Claude is overloaded right now.', 'Wait a minute and send the message again.'],
    [/rate.?limit|\b429\b|usage limit|limit reached|quota/i,
        'You\'ve reached a usage limit.', 'The bar at the top shows when it resets. You can wait, or pick a lighter model.'],
    [/exited without a reply|exited with|killed|signal/i,
        'Claude Code stopped unexpectedly.', 'Send the message again. If it keeps happening, type /setup to check the installation.'],
];

/**
 * Explains an error message: {summary, hint, details, signedOut}. `summary` and `hint` say what
 * happened and what to do; `details` is the original message when it adds anything; `signedOut` is
 * true when the fix is signing in.
 */
export function explainError(message) {
    const text = String(message ?? '').trim();
    if (NOT_SIGNED_IN.test(text))
        return {summary: 'You\'re not signed in to Claude Code.', hint: 'Choose how to sign in below.', details: '', signedOut: true};
    // Already says what to do (the CLI was not found, a bad command in Settings).
    if (/\/setup|in Settings/.test(text))
        return {summary: text, hint: '', details: '', signedOut: false};
    const rule = RULES.find(([pattern]) => pattern.test(text));
    if (rule)
        return {summary: rule[1], hint: rule[2], details: text, signedOut: false};
    return {summary: 'Something went wrong.', hint: 'Try sending the message again.', details: text, signedOut: false};
}

/** The explanation as the text of a notice in the chat. */
export function errorNotice(message) {
    const {summary, hint, details} = explainError(message);
    return [`${summary} ${hint}`.trim(), details && `Details: ${details.slice(0, 300)}`].filter(Boolean).join('\n');
}
