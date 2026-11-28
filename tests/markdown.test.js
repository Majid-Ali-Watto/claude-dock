import {highlightMentions, parseMarkdown} from '../src/lib/ui/markdown.js';
import {equal, ok} from './assert.js';

export function headingsBoldAndInlineCode() {
    const [block] = parseMarkdown('# Title\nUse `a**b` and **bold** <x>\n- item');
    equal(block.markup, '<b>Title</b>\nUse <tt>a**b</tt> and <b>bold</b> &lt;x&gt;\n•  item', 'markup');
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
