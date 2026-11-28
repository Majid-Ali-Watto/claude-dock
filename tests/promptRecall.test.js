import {PromptRecall, recentPrompts} from '../src/lib/chat/promptRecall.js';
import {replyPreview} from '../src/lib/ui/format.js';
import {equal} from './assert.js';

const chat = (updated, ...texts) => ({updated, items: texts.flatMap(text => [{kind: 'user', text}, {kind: 'text', text: 'reply'}])});

export function recentPromptsAreNewestFirstAndUnique() {
    const chats = [chat(1, 'old', 'shared'), chat(2, 'first', 'shared', 'last')];
    equal(recentPrompts(chats), ['last', 'shared', 'first', 'old'], 'order across chats');
    equal(recentPrompts(chats, 2), ['last', 'shared'], 'limit');
}

export function recallStepsThroughPromptsAndBackToTheDraft() {
    const recall = new PromptRecall();
    const prompts = ['c', 'b', 'a'];
    equal(recall.step(1, 'draft', prompts), null, 'nothing newer than the draft');
    equal(recall.step(-1, 'draft', prompts), 'c', 'newest first');
    equal(recall.step(-1, 'c', prompts), 'b', 'older');
    equal(recall.step(-1, 'b', prompts), 'a', 'oldest');
    equal(recall.step(-1, 'a', prompts), null, 'no older one');
    equal(recall.step(1, 'a', prompts), 'b', 'newer again');
    recall.step(1, 'b', prompts);
    equal(recall.step(1, 'c', prompts), 'draft', 'back to what was typed');
}

export function recallResetForgetsTheDraft() {
    const recall = new PromptRecall();
    recall.step(-1, 'typed', ['a']);
    recall.reset();
    equal(recall.step(-1, 'new text', ['a']), 'a', 'starts over');
    equal(recall.step(1, 'a', ['a']), 'new text', 'with the new draft');
}

export function replyPreviewIsOneShortPlainLine() {
    equal(replyPreview('**Done.**\n\n```js\nlet x;\n```\nAll set'), 'Done. let x; All set', 'markdown dropped');
    equal(replyPreview('x'.repeat(50), 10), 'xxxxxxxxx…', 'cut');
}
