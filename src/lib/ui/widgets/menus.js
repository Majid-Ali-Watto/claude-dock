// Popup menus on top of the dock's own popup (the share menu, the text context menu).
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

let openContextMenu = null; // the one menu on screen: {menu, anchor, owner}

function closeContextMenu() {
    if (!openContextMenu)
        return;
    const {menu, anchor} = openContextMenu;
    openContextMenu = null;
    menu.destroy();
    anchor.destroy();
}

/**
 * A real popup menu on top of the dock's own, opened with its top-left corner at (x, y).
 * `entries` are [label, run, enabled = true]; `owner` is the actor it belongs to (the menu goes
 * with it when it is destroyed).
 */
export function popupMenu(x, y, owner, entries) {
    closeContextMenu();
    // The menu points at a 1-pixel actor at that spot.
    const anchor = new St.Widget({x, y, width: 1, height: 1});
    Main.uiGroup.add_child(anchor);
    const menu = new PopupMenu.PopupMenu(anchor, 0.0, St.Side.TOP);
    Main.uiGroup.add_child(menu.actor);
    menu.actor.hide();
    const manager = new PopupMenu.PopupMenuManager(anchor);
    manager.addMenu(menu);
    for (const [label, run, enabled = true] of entries)
        menu.addAction(label, run).setSensitive(enabled);
    openContextMenu = {menu, anchor, owner};
    menu.connect('open-state-changed', (_menu, open) => {
        // Destroyed after the click that closed it has been handled.
        if (!open)
            GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                if (openContextMenu?.menu === menu)
                    closeContextMenu();
                return GLib.SOURCE_REMOVE;
            });
    });
    menu.open();
}

/** A menu just under `button`, whose entries are as in `popupMenu`. */
export function menuUnder(button, entries) {
    const [x, y] = button.get_transformed_position();
    popupMenu(x, y + button.height, button, entries);
}

/** Closes the menu on screen if it belongs to `owner` (which is going away). */
export function closeMenuOf(owner) {
    if (openContextMenu?.owner === owner)
        closeContextMenu();
}
