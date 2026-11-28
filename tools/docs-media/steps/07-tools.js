var I = Main.panel.statusArea['claude-quick-ask@learning.local'];
var c = I._active;
c._record({kind: 'tool', id: 't1', name: 'Read', detail: 'src/extension.js', state: 'done'});
c.view.finishTool('t1', false);
c._record({kind: 'tool', id: 't2', name: 'Grep', detail: 'menu.toggle', state: null});
'tools';
