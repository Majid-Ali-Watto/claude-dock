import {usageFromResult} from '../src/lib/claude/client.js';
import {formatContext, formatTokens, formatTurnUsage} from '../src/lib/ui/format.js';
import {equal} from './assert.js';

// Trimmed from a real `result` message (claude -p, stream-json).
const RESULT = {
    total_cost_usd: 0.0025,
    usage: {
        input_tokens: 2, cache_creation_input_tokens: 9035, cache_read_input_tokens: 54916, output_tokens: 5,
        iterations: [{input_tokens: 2, cache_read_input_tokens: 54916, cache_creation_input_tokens: 9035, output_tokens: 5}],
    },
    modelUsage: {'claude-haiku-5-5': {outputTokens: 19, contextWindow: 1000000}},
};

export function parsesUsage() {
    equal(usageFromResult(RESULT, 'claude-haiku-5-5'), {
        contextTokens: 63958, contextWindow: 1000000, inputTokens: 63953,
        cachedTokens: 54916, outputTokens: 5, costUSD: 0.0025,
    }, 'usage');
}

export function noApiCallMeansNoContextSize() {
    const usage = usageFromResult({usage: {iterations: []}, modelUsage: {}});
    equal([usage.contextTokens, usage.contextWindow, usage.inputTokens], [null, null, 0], 'compact-only result');
}

export function formatsNumbers() {
    equal([formatTokens(950), formatTokens(4287), formatTokens(63958), formatTokens(1000000)],
        ['950', '4.3k', '64k', '1M'], 'tokens');
    equal(formatContext({tokens: 63958, window: 1000000}), '64k / 1M (6%)', 'context');
    equal(formatContext(null), '', 'no context yet');
    equal(formatTurnUsage({inputTokens: 63953, cachedTokens: 54916, outputTokens: 5, quick: true}),
        'Quick · 64k in (86% cached) · 5 out', 'turn usage');
}
