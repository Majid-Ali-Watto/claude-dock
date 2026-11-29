var I = Main.panel.statusArea['claude-quick-ask@learning.local'];
var P = I._panel;
// Folded again: one row.
P._planView._open = false;
P._planView.update(I._planUsage);
P._entry.set_text('/');
P._entry.clutter_text.set_cursor_position(-1);
'slash';
