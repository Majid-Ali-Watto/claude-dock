var I = Main.panel.statusArea['claude-quick-ask@learning.local'];
var P = I._panel;
P._suggestions.hide();
P._entry.set_text('Explain @src/extension.js: how does the shortcut open the popup?');
P._entry.clutter_text.set_cursor_position(-1);
'typed';
