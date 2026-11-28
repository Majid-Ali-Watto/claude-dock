import {effortLabel, modelLabel} from '../src/lib/choices.js';
import {equal} from './assert.js';

export function labels() {
    equal(modelLabel('claude-opus-5-5'), 'Opus 5.5', 'known model');
    equal(modelLabel('claude-new-9'), 'claude-new-9', 'unknown model shown as is');
    equal(effortLabel(''), 'Default effort', 'default effort');
    equal(effortLabel('xhigh'), 'Extra high effort', 'effort');
}
