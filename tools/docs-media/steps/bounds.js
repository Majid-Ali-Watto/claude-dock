var I = Main.panel.statusArea['claude-dock@majid-ali-watto.github.io'];
var P = I._panel;
var [x, y] = I.menu.actor.get_transformed_position();
var [w, h] = I.menu.actor.get_transformed_size();
var [ix, iy] = I.get_transformed_position();
var [iw, ih] = I.get_transformed_size();
var toolbar = P.composer._sendButton.get_parent();
var [tx, ty] = toolbar.get_transformed_position();
var [tw, th] = toolbar.get_transformed_size();
// Logged so compose.py can read the bounds (one line per screenshot, in order).
log(`QA-BOUNDS ${JSON.stringify({menu: I.menu.isOpen ? [x, y, w, h].map(Math.round) : null, icon: [ix, iy, iw, ih].map(Math.round), toolbar: [tx, ty, tw, th].map(Math.round)})}`);
'bounds';
