var I = Main.panel.statusArea['claude-dock@learning.local'];
var P = I._panel;
// Folded again: one row.
P._planView._open = false;
P._planView.update(I._planUsage);
P.composer.setText('/');
'slash';
