// Turns the Markdown subset Claude writes into blocks the popup can show:
// {type: 'code', text} for fenced code and tables, {type: 'list', items: [{depth, marker, markup}]}
// for bullet and numbered lists (each item is shown beside its marker, so wrapped lines stay under
// the item's text, not under the marker), {type: 'text', markup} (Pango markup) for everything else. Safe to call on partial text while it streams: an
// unclosed fence becomes a code block and unpaired ** or ` stay literal.
import GLib from 'gi://GLib';

const LIST_ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;

export function parseMarkdown(text) {
    const blocks = [];
    let para = [];
    let code = null;

    const flush = () => {
        const lines = para.join('\n').replace(/^\n+|\s+$/g, '');
        para = [];
        if (!lines)
            return;
        let text = [];
        let list = null;
        let indents = []; // the indents of the list's open levels, to tell how deep an item is
        const endText = () => {
            while (text.length > 0 && text[0].trim() === '')
                text.shift();
            while (text.length > 0 && text.at(-1).trim() === '')
                text.pop();
            if (text.length > 0)
                blocks.push({type: 'text', markup: text.map(formatLine).join('\n')});
            text = [];
        };
        const endList = () => {
            if (list)
                blocks.push({type: 'list', items: list});
            list = null;
            indents = [];
        };
        const rows = lines.split('\n');
        rows.forEach((line, i) => {
            const item = line.match(LIST_ITEM);
            if (item) {
                endText();
                list ??= [];
                const indent = item[1].replace(/\t/g, '    ').length;
                while (indents.length > 0 && indents.at(-1) > indent)
                    indents.pop();
                if (indents.length === 0 || indents.at(-1) < indent)
                    indents.push(indent);
                list.push({depth: indents.length - 1, marker: /\d/.test(item[2]) ? item[2] : '•', markup: formatInline(item[3])});
            } else if (list && /^\s+\S/.test(line)) {
                list.at(-1).markup += ` ${formatInline(line.trim())}`; // a wrapped line of the item above
            } else if (list && line.trim() === '' && rows.slice(i + 1).find(l => l.trim() !== '')?.match(LIST_ITEM)) {
                // a blank line between items does not end the list
            } else {
                endList();
                text.push(line);
            }
        });
        endList();
        endText();
    };

    let table = null;
    for (const line of text.split('\n')) {
        // Tables are shown as monospace blocks, without the |---| rule.
        const isRow = code === null && line.trimStart().startsWith('|');
        if (table !== null && !isRow) {
            blocks.push({type: 'code', text: alignTable(table)});
            table = null;
        }
        if (isRow) {
            if (table === null) {
                flush();
                table = [];
            }
            if (!/^\s*\|[\s|:-]+\|?\s*$/.test(line))
                table.push(line.trim());
            continue;
        }
        if (line.trimStart().startsWith('```')) {
            if (code === null) {
                flush();
                code = [];
            } else {
                blocks.push({type: 'code', text: code.join('\n')});
                code = null;
            }
        } else if (code !== null) {
            code.push(line);
        } else {
            para.push(line);
        }
    }
    if (code !== null)
        blocks.push({type: 'code', text: code.join('\n')});
    if (table !== null)
        blocks.push({type: 'code', text: alignTable(table)});
    flush();
    return blocks;
}

// Pads the cells of | a | b | rows so the columns line up.
function alignTable(rows) {
    const cells = rows.map(row => row.replace(/^\||\|$/g, '').split('|').map(c => c.trim()));
    const widths = [];
    for (const row of cells)
        row.forEach((cell, i) => (widths[i] = Math.max(widths[i] ?? 0, cell.length)));
    return cells.map(row => row.map((cell, i) => cell.padEnd(widths[i])).join('  ').trimEnd()).join('\n');
}

function formatLine(line) {
    const heading = line.match(/^#{1,6}\s+(.*)$/);
    if (heading)
        return `<b>${formatInline(heading[1])}</b>`;
    return formatInline(line);
}

// Inline code is split out first so ** inside it is not treated as bold.
function formatInline(text) {
    return text.split(/(`[^`]+`)/).map(part => {
        if (part.length > 2 && part.startsWith('`') && part.endsWith('`'))
            return `<tt>${escape(part.slice(1, -1))}</tt>`;
        return escape(part).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
    }).join('');
}

function escape(text) {
    return GLib.markup_escape_text(text, -1);
}

/** Pango markup for a user message, with @file mentions shown as tags. */
export function highlightMentions(text) {
    // Trailing punctuation ("@a.js," or "@a.js:") is not part of the tag.
    return text.split(/((?:^|(?<=\s))@\S*[^\s.,;:!?)\]])/).map((part, i) =>
        i % 2 === 1
            ? `<span font_family="monospace" bgcolor="#808080" bgalpha="24%"> ${escape(part)} </span>`
            : escape(part)).join('');
}
