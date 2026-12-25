import GLib from 'gi://GLib';
import {ChatHistory} from '../src/lib/chat/history.js';
import {equal, ok} from './assert.js';

const read = path => new TextDecoder().decode(GLib.file_get_contents(path)[1]);

/** Runs `test(dir, file)` with a data folder whose history.json holds `text` (none when null). */
async function withHistory(text, test) {
    const dir = GLib.dir_make_tmp('claude-dock-history-XXXXXX');
    const file = GLib.build_filenamev([dir, 'history.json']);
    if (text !== null)
        GLib.file_set_contents(file, text);
    try {
        await test(dir, file);
    } finally {
        GLib.spawn_sync(null, ['rm', '-rf', dir], null, GLib.SpawnFlags.SEARCH_PATH, null);
    }
}

export async function savedChatsAreReadBack() {
    await withHistory(null, async dir => {
        const history = new ChatHistory(dir);
        const first = await history.load();
        ok(first.chats.length === 0 && !first.damaged && !history.hasDamaged(), 'no file yet is not a problem');
        history.save([{id: 'a', updated: 1}], {folders: ['/x']});
        await history.whenSaved();
        const {chats, folders, damaged} = await new ChatHistory(dir).load();
        equal([chats.map(c => c.id), folders, damaged], [['a'], ['/x'], undefined], 'read back');
    });
}

export async function aDamagedHistoryIsSetAsideNotOverwritten() {
    for (const text of ['{"version":1,"chats":[{"id":"a"', '', 'null', '{"chats":5}']) {
        // eslint-disable-next-line no-await-in-loop
        await withHistory(text, async (dir, file) => {
            const history = new ChatHistory(dir);
            const {chats, damaged} = await history.load();
            equal(chats, [], 'starts empty');
            history.save([{id: 'new', updated: 1}]);
            await history.whenSaved();
            equal(read(damaged), text, 'the damaged file is kept as it was');
            ok(new ChatHistory(dir).hasDamaged(), 'which later starts know too');
            equal(JSON.parse(read(file)).chats[0].id, 'new', 'and new chats are saved');
        });
    }
}
