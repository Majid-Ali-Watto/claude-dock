var I = Main.panel.statusArea['claude-quick-ask@learning.local'];
var [x, y] = I.menu.actor.get_transformed_position();
var [w, h] = I.menu.actor.get_transformed_size();
var [ix, iy] = I.get_transformed_position();
var [iw, ih] = I.get_transformed_size();
// Logged so compose.py can read the bounds (one line per screenshot, in order).
log(`QA-BOUNDS ${JSON.stringify({menu: I.menu.isOpen ? [x, y, w, h].map(Math.round) : null, icon: [ix, iy, iw, ih].map(Math.round)})}`);
'bounds';
