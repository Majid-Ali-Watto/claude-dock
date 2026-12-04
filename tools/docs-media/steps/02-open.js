var I = Main.panel.statusArea['claude-dock@learning.local'];
var P = I._panel;
I.menu.open();
// The usage strip unfolded: each limit with its percentage, reset time and a thin bar.
P._planView._open = true;
P._planView.update(I._planUsage);
'open';
