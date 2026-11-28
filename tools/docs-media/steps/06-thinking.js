var I = Main.panel.statusArea['claude-quick-ask@learning.local'];
var c = I._active;
I._suggestions.hide();
I._entry.set_text('');
c.title = 'Explain @src/extension.js: how does the shortcut open the popup?';
c._record({kind: 'user', text: c.title, attachments: []});
c.view.setStatus('Thinking');
I._refresh();
'thinking';
