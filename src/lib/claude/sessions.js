// Claude Code's own session files, shared by the CLI, the VS Code extension and
// this popup: ~/.claude/projects/<folder>/<session id>.jsonl, one folder per
// working directory. A chat made here is such a session (so `claude --resume`
// and VS Code show it), and a session made there can be opened here: its
// transcript becomes the chat's items, and its id is resumed as usual.
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import {listFolder} from '../files.js';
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

/** Claude Code's own folder: $CLAUDE_CONFIG_DIR, else ~/.claude. */
export function configDir() {
    return GLib.getenv('CLAUDE_CONFIG_DIR') || GLib.build_filenamev([GLib.get_home_dir(), '.claude']);
}

function projectsDir() {
    return GLib.build_filenamev([configDir(), 'projects']);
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
    // Each change of a session adds a key: keep only the ones just listed.
    const listed = new Set(newest.map(s => `${s.id}:${s.updated}`));
    for (const key of titles.keys()) {
        if (!listed.has(key))
            titles.delete(key);
    }
    return named.filter(s => s.title);
}

/**
 * The ids of `sessions` ({id, cwd}, as listed above) whose transcript contains `text`, case ignored.
 * grep reads the files outside the Shell, so a long transcript costs it nothing.
 */
export async function searchSessions(sessions, text) {
    if (!text || sessions.length === 0)
        return new Set();
    const files = new Map(sessions.map(s => [sessionFile(s.cwd, s.id), s.id]));
    const {stdout} = await runCommand(['grep', '-l', '-i', '-F', '-e', text, '--', ...files.keys()]);
    return new Set(stdout.split('\n').filter(path => files.has(path)).map(path => files.get(path)));
}

// Reads the last MAX_TRANSCRIPT_BYTES of a session file (a long session can be hundreds of MB, which must
// not all pass through the Shell's memory): {bytes, cut}, where `cut` says the start was left out.
function readTail(path) {
    const file = Gio.File.new_for_path(path);
    const call = (start, finish) => new Promise((resolve, reject) => {
        start((source, res) => {
            try {
                resolve(finish(source, res));
            } catch (e) {
                reject(e);
            }
        });
    });
    return (async () => {
        const stream = await call(cb => file.read_async(GLib.PRIORITY_DEFAULT, null, cb), (f, res) => f.read_finish(res));
        try {
            const size = (await call(cb => stream.query_info_async('standard::size', GLib.PRIORITY_DEFAULT, null, cb),
                (st, res) => st.query_info_finish(res))).get_size();
            const cut = size > MAX_TRANSCRIPT_BYTES;
            if (cut)
                stream.seek(size - MAX_TRANSCRIPT_BYTES, GLib.SeekType.SET, null); // an lseek: no waiting
            const chunks = [];
            let length = 0;
            for (;;) {
                // eslint-disable-next-line no-await-in-loop
                const chunk = await call(cb => stream.read_bytes_async(1024 * 1024, GLib.PRIORITY_DEFAULT, null, cb),
                    (st, res) => st.read_bytes_finish(res).toArray());
                if (chunk.length === 0 || length >= MAX_TRANSCRIPT_BYTES)
                    break;
                chunks.push(chunk);
                length += chunk.length;
            }
            const bytes = new Uint8Array(Math.min(length, MAX_TRANSCRIPT_BYTES));
            let offset = 0;
            for (const chunk of chunks) {
                const part = chunk.subarray(0, bytes.length - offset);
                bytes.set(part, offset);
                offset += part.length;
            }
            return {bytes, cut};
        } finally {
            stream.close_async(GLib.PRIORITY_DEFAULT, null, null);
        }
    })();
}

/** Reads a session: {items}. Rejects if its file can't be read. */
export async function loadSession(cwd, id) {
    const {bytes} = await readTail(sessionFile(cwd, id));
    return {items: itemsFromTranscript(new TextDecoder().decode(bytes))};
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
    const {bytes, cut} = await readTail(sessionFile(cwd, id));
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

/**
 * Deletes what Claude Code keeps for session `id` of the folder `cwd`: its transcript, the folder beside it
 * (subagent transcripts, saved tool output), its environment and its file checkpoints. Only an id of Claude
 * Code's form is accepted, so no path is ever built from anything else.
 */
export async function removeSession(cwd, id) {
    await removeSessionFiles(projectDirName(cwd), id);
}

async function removeSessionFiles(dirName, id) {
    if (!SESSION_ID.test(id ?? ''))
        throw new Error(`Not a session id: ${id}`);
    const project = GLib.build_filenamev([projectsDir(), dirName]);
    const {ok, stderr} = await runCommand(['rm', '-rf', '--',
        GLib.build_filenamev([project, `${id}.jsonl`]), GLib.build_filenamev([project, id]),
        GLib.build_filenamev([configDir(), 'session-env', id]), GLib.build_filenamev([configDir(), 'file-history', id])]);
    if (!ok)
        throw new Error(`Could not delete session ${id}: ${stderr}`);
}

/** The names of Claude Code's project folders (one per working directory, named by projectDirName). */
export function projectDirNames() {
    return listFolder(projectsDir());
}

/**
 * Deletes Claude Code's project folder `dirName` and every session in it, for a working directory that
 * is gone. The name must be a single folder name (projectDirName never makes anything else).
 */
export async function removeProjectDir(dirName) {
    if (!/^[a-zA-Z0-9-]+$/.test(dirName ?? '') || /^-*$/.test(dirName))
        throw new Error(`Not a project folder: ${dirName}`);
    const project = GLib.build_filenamev([projectsDir(), dirName]);
    for (const name of await listFolder(project)) {
        const id = name.replace(/\.jsonl$/, '');
        if (name.endsWith('.jsonl') && SESSION_ID.test(id))
            await removeSessionFiles(dirName, id);
    }
    await runCommand(['rm', '-rf', '--', project]);
}
