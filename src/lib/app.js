// What the extension does while it is enabled: the panel button and the shortcuts.
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {ClaudeDockIndicator} from './ui/indicator.js';

export class ClaudeDockApp {
    /** `openPreferences()` opens Settings. */
    constructor({uuid, settings, path, openPreferences}) {
        this._uuid = uuid;
        this._settings = settings;
        this._path = path;
        this._openPreferences = openPreferences;
        this._indicator = null;
    }

    enable() {
        this._indicator = new ClaudeDockIndicator({
            settings: this._settings,
            openPreferences: this._openPreferences,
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

    disable() {
        Main.wm.removeKeybinding('toggle-shortcut');
        Main.wm.removeKeybinding('ask-selection-shortcut');
        this._indicator.destroy();
        this._indicator = null;
    }
}
