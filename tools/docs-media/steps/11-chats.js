var I = Main.panel.statusArea['claude-dock@majid-ali-watto.github.io'];
var P = I._panel;
var Chat = P.active.constructor;
var minutes = n => Date.now() - n * 60000;
var add = (title, updated, running) => {
    var chat = new Chat({cwd: '@ROOT@', title, updated, items: [{kind: 'user', text: title}]},
        (ch, save) => I._store._changed(ch, save));
    if (running)
        chat._cancellable = new imports.gi.Gio.Cancellable();
    I._store.chats.push(chat);
};
add('Write release notes for v1.2', minutes(0), true);
add('Why does the build fail on CI?', minutes(42), false);
add('Summarise this PDF', minutes(60 * 5), false);
add('Docker compose for postgres + redis', minutes(60 * 30), false);
P.showList(true);
'chats';
