var I = Main.panel.statusArea['claude-quick-ask@learning.local'];
var P = I._panel;
I.menu.open();
// The usage strip unfolded: each limit with its reset time and a bar.
P._planView._open = true;
P._planView.update(I._planUsage);
'open';
