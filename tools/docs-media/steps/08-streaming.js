var I = Main.panel.statusArea['claude-quick-ask@learning.local'];
var c = I._active;
c.items.at(-1).state = 'done';
c.view.finishTool('t2', false);
c._record({kind: 'text', text: '`extension.js` is the entry point. In **enable()** it'});
'streaming';
