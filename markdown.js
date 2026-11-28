// Turns the Markdown subset Claude writes into blocks the popup can show:
// {type: 'code', text} for fenced code, {type: 'text', markup} (Pango markup)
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

    for (const line of text.split('\n')) {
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
    flush();
    return blocks;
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
