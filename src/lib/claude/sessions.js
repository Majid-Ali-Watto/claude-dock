// Claude Code's own session files, shared by the CLI, the VS Code extension and
// this popup: ~/.claude/projects/<folder>/<session id>.jsonl, one folder per
// working directory. A chat made here is such a session (so `claude --resume`
// and VS Code show it), and a session made there can be opened here: its
// transcript becomes the chat's items, and its id is resumed as usual.
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import {runCommand} from '../git.js';
import {commandOf, describeTool, outputOf, resultBody, todosOf, toolBody} from './tools.js';

// The CLI keeps the end of a huge session only, to bound the time and memory of reading one.
const MAX_TRANSCRIPT_BYTES = 16 * 1024 * 1024;
// How much of a session's start and end is read to find its title when listing.
const HEAD_BYTES = 64 * 1024;
const TAIL_BYTES = 256 * 1024;
const SESSION_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
// Text Claude Code or the IDE adds to a prompt on the user's behalf; it isn't something they typed.
const WRAPPER = /^<(ide_[a-z_]+|system-reminder|local-command-[a-z]+|command-[a-z-]+|user-prompt-submit-hook|task-notification)>/;

/** Claude Code's folder name for a working directory: everything but letters and digits becomes "-". */
export function projectDirName(cwd) {
    return cwd.replace(/[^a-zA-Z0-9]/g, '-');
}

function projectsDir() {
    const config = GLib.getenv('CLAUDE_CONFIG_DIR') || GLib.build_filenamev([GLib.get_home_dir(), '.claude']);
    return GLib.build_filenamev([config, 'projects']);
}

/** The path of session `id`'s file for the working directory `cwd`. */
export function sessionFile(cwd, id) {
    return GLib.build_filenamev([projectsDir(), projectDirName(cwd), `${id}.jsonl`]);
}

function lines(text) {
    const entries = [];
    for (const line of text.split('\n')) {
        if (!line)
            continue;
        try {
            entries.push(JSON.parse(line));
        } catch {} // a line cut by reading only part of the file
    }
    return entries;
}

const textOf = content => (typeof content === 'string' ? [content] : (content ?? []).filter(b => b.type === 'text').map(b => b.text))
    .filter(t => !WRAPPER.test(t.trimStart())).join('\n').trim();

/** The session's title: the one it was given or renamed to, else its first prompt. '' if it has neither. */
export function transcriptTitle(text) {
    const entries = lines(text);
    const named = entries.findLast(e => e.type === 'custom-title' && e.customTitle) ??
        entries.findLast(e => e.type === 'ai-title' && e.aiTitle);
    if (named)
        return (named.customTitle ?? named.aiTitle).slice(0, 80);
    const first = entries.find(e => e.type === 'user' && !e.isMeta && !e.isSidechain && textOf(e.message?.content));
    return first ? textOf(first.message.content).split('\n')[0].slice(0, 80) : '';
}

// What the user typed in a transcript entry, as {text, images}; null for anything else (tool results,
// subagent and peer messages, the IDE's and Claude Code's own wrappers).
function promptOf(entry) {
    if (entry.type !== 'user' || entry.isSidechain || entry.isMeta || !entry.message)
        return null;
    const kind = entry.origin?.kind;
    const content = entry.message.content;
    const blocks = typeof content === 'string' ? [{type: 'text', text: content}] : content ?? [];
    const text = kind === undefined || kind === null || kind === 'human' ? textOf(content) : '';
    const images = blocks.filter(b => b.type === 'image');
    return text || images.length > 0 ? {text, images} : null;
}

/**
 * The user's messages in a transcript with the ids needed to continue from a point in it:
 * {turns: [{uuid, parentUuid, text}], last}. `parentUuid` is the entry just before the message, which ends the
 * turn before it, and `last` is the transcript's final entry, which ends the last turn
 * (`claude --resume-session-at <id>` keeps everything up to and including that entry).
 */
export function turnsFromTranscript(text) {
    const turns = [];
    let last = null;
    for (const entry of lines(text)) {
        if (entry.isSidechain || !entry.uuid)
            continue;
        last = entry.uuid;
        const typed = promptOf(entry);
        if (typed)
            turns.push({uuid: entry.uuid, parentUuid: entry.parentUuid ?? null, text: typed.text});
    }
    return {turns, last};
}

/**
 * For each of the chat's user messages (`texts`, in order), the turn of the transcript it is, or null.
 * The two lists differ where Claude Code keeps no message (a /compact), and a message sent here may be
 * shorter than the one saved (attached text is saved with it), so each is looked for further on in the
 * transcript than the one before.
 */
export function matchTurns(turns, texts) {
    let from = 0;
    return texts.map(text => {
        const at = turns.findIndex((t, i) => i >= from && (text === '' ? t.text === '' : t.text.includes(text)));
        if (at < 0)
            return null;
        from = at + 1;
        return {...turns[at], index: at};
    });
}

/**
 * The popup's chat items for a session transcript: what the user said, what
 * Claude answered and the tools it used. Subagent work and Claude Code's own
 * bookkeeping are left out.
 */
export function itemsFromTranscript(text) {
    const items = [];
    const tools = new Map(); // tool_use id → its item, to learn how it ended
    // Token use of the turn so far, by API message (a message appears once per streamed block; the last one is complete).
    let turnUsage = new Map();
    const endTurn = () => {
        if (items.length === 0 || items.at(-1).kind === 'end')
            return;
        let inputTokens = 0;
        let cachedTokens = 0;
        let outputTokens = 0;
        for (const u of turnUsage.values()) {
            inputTokens += (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
            cachedTokens += u.cache_read_input_tokens ?? 0;
            outputTokens += u.output_tokens ?? 0;
        }
        items.push(inputTokens > 0 ? {kind: 'end', usage: {inputTokens, cachedTokens, outputTokens, quick: false}} : {kind: 'end'});
        turnUsage = new Map();
    };
    for (const entry of lines(text)) {
        if (entry.isSidechain || entry.isMeta || !entry.message)
            continue;
        const content = entry.message.content;
        const blocks = typeof content === 'string' ? [{type: 'text', text: content}] : content ?? [];
        if (entry.type === 'user') {
            for (const block of blocks.filter(b => b.type === 'tool_result')) {
                const tool = tools.get(block.tool_use_id);
                if (tool) {
                    tool.state = block.is_error ? 'error' : 'done';
                    tool.result = resultBody(tool.name, block.is_error === true, block.content);
                    tool.output = outputOf(tool.name, block.is_error === true, block.content);
                }
            }
            const typed = promptOf(entry);
            if (typed) {
                endTurn();
                items.push({kind: 'user', text: typed.text, attachments: typed.images.map(() => ({kind: 'image', name: 'image'}))});
            }
        } else if (entry.type === 'assistant') {
            if (entry.message.usage && entry.message.id)
                turnUsage.set(entry.message.id, entry.message.usage);
            for (const block of blocks) {
                if (block.type === 'text' && block.text.trim()) {
                    if (items.at(-1)?.kind === 'text')
                        items.at(-1).text += block.text;
                    else
                        items.push({kind: 'text', text: block.text});
                } else if (block.type === 'tool_use') {
                    const tool = {kind: 'tool', id: block.id, name: block.name, detail: describeTool(block), state: null,
                        body: toolBody(block.name, block.input), command: commandOf(block.name, block.input),
                        todos: todosOf(block.name, block.input), result: []};
                    tools.set(block.id, tool);
                    items.push(tool);
                }
            }
        }
    }
    for (const tool of tools.values())
        tool.state ??= 'done';
    endTurn();
    return items;
}

function enumerate(dir) {
    return new Promise(resolve => {
        Gio.File.new_for_path(dir).enumerate_children_async('standard::name,time::modified',
            Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, null, (folder, res) => {
                let enumerator;
                try {
                    enumerator = folder.enumerate_children_finish(res);
                } catch {
                    resolve([]); // no sessions for this folder yet
                    return;
                }
                enumerator.next_files_async(10000, GLib.PRIORITY_DEFAULT, null, (source, result) => {
                    try {
                        resolve(source.next_files_finish(result));
                    } catch {
                        resolve([]);
                    }
                });
            });
    });
}

// Titles by "id:updated": a session's title is read again only after it changed.
const titles = new Map();

/**
 * The newest `limit` sessions of the working directories `cwds`, newest first, as
 * {id, cwd, title, updated (ms)}; those whose id is in `skip` are left out, and so are
 * sessions with nothing in them to name. Only the ones that are returned are read.
 */
export async function listSessions(cwds, {limit = 30, skip = new Set()} = {}) {
    const perFolder = await Promise.all(cwds.map(async cwd => {
        const dir = GLib.build_filenamev([projectsDir(), projectDirName(cwd)]);
        return (await enumerate(dir))
            .filter(info => info.get_name().endsWith('.jsonl') && SESSION_ID.test(info.get_name().slice(0, -6)))
            .map(info => ({id: info.get_name().slice(0, -6), cwd, dir,
                updated: info.get_modification_date_time().to_unix() * 1000}));
    }));
    const newest = perFolder.flat().filter(s => !skip.has(s.id)).sort((a, b) => b.updated - a.updated).slice(0, limit);
    const named = await Promise.all(newest.map(async ({dir, ...session}) => {
        const key = `${session.id}:${session.updated}`;
        if (!titles.has(key)) {
            const file = GLib.build_filenamev([dir, `${session.id}.jsonl`]);
            // The start has the first prompt, the end the latest title.
            const {stdout} = await runCommand(['sh', '-c', `head -c ${HEAD_BYTES} "$1"; echo; tail -c ${TAIL_BYTES} "$1"`, 'sh', file]);
            titles.set(key, transcriptTitle(stdout));
        }
        return {...session, title: titles.get(key)};
    }));
    return named.filter(s => s.title);
}

function readFile(path) {
    return new Promise((resolve, reject) => {
        Gio.File.new_for_path(path).load_contents_async(null, (file, res) => {
            try {
                resolve(file.load_contents_finish(res)[1]);
            } catch (e) {
                reject(e);
            }
        });
    });
}

/** Reads a session: {items, title}. Rejects if its file can't be read. */
export async function loadSession(cwd, id) {
    let bytes = await readFile(sessionFile(cwd, id));
    if (bytes.length > MAX_TRANSCRIPT_BYTES)
        bytes = bytes.slice(bytes.length - MAX_TRANSCRIPT_BYTES);
    const text = new TextDecoder().decode(bytes);
    return {items: itemsFromTranscript(text), title: transcriptTitle(text)};
}

/**
 * Where a session can be continued from: the turn of the chat's user message number `userIndex` (0 = the
 * first) and the ids to resume at. Resolves to {before, after, next}: `before` is the entry that ends the turn
 * before the message, `after` the one that ends its own turn, and `next` the id of the user message after it
 * (the files as they were when it was sent are the files as the message's turn left them). Each is null where
 * there is nothing: `before` for the first message, `after` and `next` for the last. Rejects when the message
 * isn't in Claude Code's file.
 */
export async function turnPoints(cwd, id, userTexts, userIndex) {
    let bytes = await readFile(sessionFile(cwd, id));
    const cut = bytes.length > MAX_TRANSCRIPT_BYTES;
    if (cut)
        bytes = bytes.slice(bytes.length - MAX_TRANSCRIPT_BYTES);
    const {turns} = turnsFromTranscript(new TextDecoder().decode(bytes));
    const turn = matchTurns(turns, userTexts)[userIndex];
    if (!turn)
        throw new Error('this message is not in the conversation Claude Code has saved');
    // Only the end of a huge session is read: its first message in view is not the conversation's first.
    if (cut && turn.index === 0)
        throw new Error('this message is too far back in a very long conversation');
    const next = turns[turn.index + 1];
    return {before: turn.index > 0 ? turn.parentUuid : null, after: next?.parentUuid ?? null, next: next?.uuid ?? null};
}

/** When the session's file last changed (ms), or null if there is none. */
export function sessionUpdated(cwd, id) {
    return new Promise(resolve => {
        Gio.File.new_for_path(sessionFile(cwd, id)).query_info_async('time::modified', Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT, null, (file, res) => {
                try {
                    resolve(file.query_info_finish(res).get_modification_date_time().to_unix() * 1000);
                } catch {
                    resolve(null);
                }
            });
    });
}
