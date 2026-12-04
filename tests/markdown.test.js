import {highlightMentions, parseMarkdown} from '../src/lib/ui/markdown.js';
import {equal, ok} from './assert.js';

export function headingsBoldAndInlineCode() {
    const [block] = parseMarkdown('# Title\nUse `a**b` and **bold** <x>');
    equal(block.markup, '<b>Title</b>\nUse <tt>a**b</tt> and <b>bold</b> &lt;x&gt;', 'markup');
}

export function listsKeepTheirMarkersApart() {
    const blocks = parseMarkdown('Intro\n- one **a**\n  - nested\n    wrapped\n\n- two\nAfter\n1. first\n2) second');
    equal(blocks.map(b => b.type), ['text', 'list', 'text', 'list'], 'text between lists');
    equal(blocks[1].items, [
        {depth: 0, marker: '•', markup: 'one <b>a</b>'},
        {depth: 1, marker: '•', markup: 'nested wrapped'},
        {depth: 0, marker: '•', markup: 'two'},
    ], 'bullets, depth, a wrapped line and a blank line inside');
    equal(blocks[2].markup, 'After', 'text after the list');
    equal(blocks[3].items.map(i => i.marker), ['1.', '2)'], 'numbers');
}

export function fencedCodeAndUnclosedFence() {
    const blocks = parseMarkdown('before\n```sh\necho 1\n```\nafter\n```py\nstill streaming');
    equal(blocks.map(b => b.type), ['text', 'code', 'text', 'code'], 'block types');
    equal(blocks[3].text, 'still streaming', 'unclosed fence');
}

export function tablesAreAligned() {
    const [table, after] = parseMarkdown('| a | bb |\n|---|---|\n| ccc | d |\nafter');
    equal(table, {type: 'code', text: 'a    bb\nccc  d'}, 'table');
    equal(after.markup, 'after', 'text after table');
}

export function mentionsBecomeTags() {
    const markup = highlightMentions('see @src/a.js and me@example.com <b>');
    ok(markup.includes('> @src/a.js </span>'), 'mention tagged');
    ok(!markup.includes('> @example.com'), 'email not tagged');
    ok(markup.endsWith('&lt;b&gt;'), 'text escaped');
    ok(highlightMentions('see @a.js: now').includes('> @a.js </span>: now'), 'trailing punctuation outside the tag');
}
