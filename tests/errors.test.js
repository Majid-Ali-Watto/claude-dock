import {errorNotice, explainError} from '../src/lib/claude/errors.js';
import {equal, ok} from './assert.js';

export function recognisesSignedOut() {
    equal(explainError('Not logged in · Please run /login').signedOut, true, 'not logged in');
    equal(explainError('API Error: 401 invalid x-api-key').signedOut, true, '401');
}

export function explainsCommonFailuresInPlainWords() {
    ok(errorNotice('getaddrinfo ENOTFOUND api.anthropic.com').startsWith('Couldn\'t reach Claude.'), 'network');
    ok(errorNotice('API Error: 429 rate_limit_error').includes('usage limit'), 'limit');
    ok(errorNotice('Claude Code exited without a reply').includes('/setup'), 'crash');
    ok(errorNotice('something odd').startsWith('Something went wrong.'), 'unknown');
    ok(errorNotice('something odd').includes('Details: something odd'), 'the original is kept as details');
}

export function leavesMessagesThatAlreadyHelp() {
    const message = 'Claude Code CLI not found. Type /setup to install it, or set where it is in Settings.';
    equal(errorNotice(message), message, 'unchanged');
}
