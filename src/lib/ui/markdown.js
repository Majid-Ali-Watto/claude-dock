// Turns the Markdown subset Claude writes into blocks the popup can show:
// {type: 'code', text} for fenced code and tables, {type: 'text', markup} (Pango markup)
// for everything else. Safe to call on partial text while it streams: an
// unclosed fence becomes a code block and unpaired ** or ` stay literal.
import GLib from 'gi://GLib';

export function parseMarkdown(text) {
    const blocks = [];
    let para = [];
    let code = null;

    const flush = () => {
        const lines = para.join('\n').replace(/^\n+|\s+$/g, '');
        if (lines)
            blocks.push({type: 'text', markup: lines.split('\n').map(formatLine).join('\n')});
        para = [];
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
    const bullet = line.match(/^(\s*)[-*+]\s+(.*)$/);
    if (bullet)
        return `${bullet[1]}•  ${formatInline(bullet[2])}`;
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
