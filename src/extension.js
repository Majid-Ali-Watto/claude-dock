// Entry point: adds the panel indicator and the keyboard shortcut.
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {QuickAskIndicator} from './lib/ui/indicator.js';

export default class ClaudeQuickAskExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._indicator = new QuickAskIndicator({
            settings: this._settings,
            openPreferences: () => this.openPreferences(),
            path: this.path,
        });
        Main.panel.addToStatusArea(this.uuid, this._indicator);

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
        this._indicator?.destroy();
        this._indicator = null;
        this._settings = null;
    }
}
