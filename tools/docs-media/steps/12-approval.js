// Claude asks before writing a file; the buttons are live but nothing is sent anywhere.
var I = Main.panel.statusArea['claude-quick-ask@learning.local'];
I._settings.set_boolean('quick-mode', false);
I._switchTo(I._newChat('@ROOT@'));
var c = I._active;
c.title = 'Add a CHANGELOG';
c._record({kind: 'user', text: 'Add a CHANGELOG.md for version 1.2', attachments: []});
c._record({kind: 'tool', id: 't1', name: 'Read', detail: 'README.md', state: 'done'});
c.view.finishTool('t1', false);
c._record({kind: 'permission', id: 'p1', tool: 'Write', detail: 'CHANGELOG.md', state: 'pending'});
c.view.setStatus('Waiting for your answer');
I._refresh();
'approval';
