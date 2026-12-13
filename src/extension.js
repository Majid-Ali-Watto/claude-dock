// Entry point. The behaviour is in lib/app.js; this file only starts and stops it.
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {ClaudeDockApp} from './lib/app.js';

export default class ClaudeDockExtension extends Extension {
    enable() {
        this._app = new ClaudeDockApp({
            uuid: this.uuid,
            settings: this.getSettings(),
            path: this.path,
            openPreferences: () => this.openPreferences(),
        });
        this._app.enable();
    }

    disable() {
        this._app.disable();
        this._app = null;
    }
}
