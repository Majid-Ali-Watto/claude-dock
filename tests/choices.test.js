import {effortLabel, modeLabel, modelLabel, nextMode} from '../src/lib/choices.js';
import {equal} from './assert.js';

export function labels() {
    equal(modelLabel('claude-opus-5-5'), 'Opus 5.5', 'known model');
    equal(modelLabel('claude-new-9'), 'claude-new-9', 'unknown model shown as is');
    equal(effortLabel(''), 'Default effort', 'default effort');
    equal(effortLabel('xhigh'), 'Extra high effort', 'effort');
}

export function modeCycle() {
    equal(modeLabel('plan'), 'Plan mode', 'label');
    equal(modeLabel('bypass'), 'bypass', 'unknown mode shown as is');
    equal([nextMode('auto'), nextMode('acceptEdits'), nextMode('plan'), nextMode('manual')],
        ['acceptEdits', 'plan', 'manual', 'auto'], 'cycles and wraps');
    equal(nextMode('unknown'), 'auto', 'an unknown mode starts the cycle');
}
