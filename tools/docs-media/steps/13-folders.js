var GLib = imports.gi.GLib;
var I = Main.panel.statusArea['claude-quick-ask@learning.local'];
var Chat = I._active.constructor;
// Chats in other folders, so the list has something to show (no real paths).
['/tmp', '/usr/share'].forEach((cwd, i) => I._chats.push(new Chat({
    cwd, title: `Chat ${i}`, updated: Date.now() - (i + 1) * 3600e3, items: [{kind: 'user', text: 'x'}],
}, (ch, save, ev) => I._chatChanged(ch, save, ev))));
I._showFolders(true);
'folders';
