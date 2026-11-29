// Claude asks before writing a file; the buttons are live but nothing is sent anywhere.
var I = Main.panel.statusArea['claude-quick-ask@learning.local'];
var P = I._panel;
I._settings.set_boolean('quick-mode', false);
P._switchTo(P._newChat({cwd: '@ROOT@'}));
var c = P._active;
c.title = 'Add a CHANGELOG';
c._record({kind: 'user', text: 'Add a CHANGELOG.md for version 1.2', attachments: []});
c._record({kind: 'tool', id: 't1', name: 'Read', detail: 'README.md', state: 'done'});
c.view.finishTool('t1', false);
c._record({kind: 'permission', id: 'p1', tool: 'Write', detail: 'CHANGELOG.md', state: 'pending',
    body: [{kind: 'add', text: '# Changelog'}, {kind: 'add', text: ''}, {kind: 'add', text: '## 1.2'}, {kind: 'add', text: '- Chats are shared with Claude Code'}]});
c.view.setStatus('Waiting for your answer');
P._refresh();
'approval';
