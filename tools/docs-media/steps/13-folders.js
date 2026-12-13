var GLib = imports.gi.GLib;
var I = Main.panel.statusArea['claude-dock@majid-ali-watto.github.io'];
var P = I._panel;
var Chat = P.active.constructor;
// Chats in other folders, so the list has something to show (no real paths).
['/tmp', '/usr/share'].forEach((cwd, i) => I._store.chats.push(new Chat({
    cwd, title: `Chat ${i}`, updated: Date.now() - (i + 1) * 3600e3, items: [{kind: 'user', text: 'x'}],
}, (ch, save, ev) => I._store._changed(ch, save, ev))));
P.showFolders(true);
'folders';
