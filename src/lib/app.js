// What the extension does while it is enabled: the panel button and the
// shortcuts. extension.js loads this file, and loads it again from a copy to
// pick up code changes without logging out (see there).
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {ClaudeDockIndicator} from './ui/indicator.js';

export class ClaudeDockApp {
    /** `reload()` reloads the extension's code; `openPreferences()` opens Settings. */
    constructor({uuid, settings, path, openPreferences, reload}) {
        this._uuid = uuid;
        this._settings = settings;
        this._path = path;
        this._openPreferences = openPreferences;
        this._reload = reload;
        this._indicator = null;
    }

    enable() {
        this._indicator = new ClaudeDockIndicator({
            settings: this._settings,
            openPreferences: this._openPreferences,
            reload: this._reload,
            path: this._path,
        });
        Main.panel.addToStatusArea(this._uuid, this._indicator);

        Main.wm.addKeybinding('toggle-shortcut', this._settings,
            Meta.KeyBindingFlags.NONE,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW,
            () => this._indicator.menu.toggle());
        Main.wm.addKeybinding('ask-selection-shortcut', this._settings,
            Meta.KeyBindingFlags.NONE,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW,
            () => this._indicator.askAboutSelection());
    }

    /** Resolves once the chats are written to disk, so a reload doesn't read them half saved. */
    disable() {
        Main.wm.removeKeybinding('toggle-shortcut');
        Main.wm.removeKeybinding('ask-selection-shortcut');
        const indicator = this._indicator;
        this._indicator = null;
        indicator.destroy();
        return indicator.saved;
    }
}
