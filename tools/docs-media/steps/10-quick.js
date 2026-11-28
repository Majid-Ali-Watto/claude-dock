var I = Main.panel.statusArea['claude-quick-ask@learning.local'];
var c = I._active;
I._settings.set_boolean('quick-mode', true);
c._record({kind: 'user', text: 'Can I change the shortcut?', attachments: []});
c._record({kind: 'text', text: 'Yes: set **toggle-shortcut** with gsettings, e.g. `[\'<Super><Alt>a\']`.'});
c._record({kind: 'end', usage: {inputTokens: 4630, cachedTokens: 4402, outputTokens: 31, quick: true}});
c.context = {tokens: 4661, window: 1000000};
I._refresh();
'quick';
