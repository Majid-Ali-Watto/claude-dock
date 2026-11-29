// Entry point. The behaviour is in lib/app.js; this file only runs it and can
// swap it for newer code.
//
// Reloading: GNOME Shell loads each module once and keeps it until logout (on
// Wayland there is no restart), so disabling and enabling the extension runs the
// old code. To pick up edited files, reload() copies the extension to a new folder
// and imports app.js from there: new paths are new modules, and everything it
// imports relative to itself is loaded again from the copy. The old modules stay in
// memory (a few hundred KB each time), which is fine for development.
//
// Only code is reloaded. The settings schema and metadata.json are read when
// the extension is enabled, and the stylesheets are reloaded by reload().
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import * as bundled from './lib/app.js';

const COPIES_DIR = GLib.build_filenamev([GLib.get_user_cache_dir(), 'claude-quick-ask', 'reload']);

// Files that stylesheet-dark.css and stylesheet-light.css @import.
const IMPORTED_STYLESHEETS = ['styles/base.css'];

// The code in use: what was loaded at login, then the latest copy. Module level,
// so it survives the extension being disabled and enabled.
let current = {module: bundled, dir: null};

export default class ClaudeQuickAskExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        // A new session starts from the installed files, so copies of earlier ones can go.
        if (current.dir === null)
            runQuietly(['rm', '-rf', COPIES_DIR]);
        this._start();
        // Settings' "Reload now" button, `/reload` and `make reload` all bump this counter.
        this._reloadRequestId = this._settings.connect('changed::reload-request', () => this.reload());
    }

    disable() {
        this._settings.disconnect(this._reloadRequestId);
        this._stop();
        this._settings = null;
    }

    /**
     * Loads the extension's code again from disk. Chats that are running are
     * stopped (they can be resumed); everything else carries on from the saved state.
     * Resolves when done; a failure is reported and leaves the running code in place.
     */
    async reload() {
        if (this._reloading || !this._settings)
            return;
        this._reloading = true;
        try {
            const dir = GLib.build_filenamev([COPIES_DIR, `${GLib.get_real_time()}`]);
            GLib.mkdir_with_parents(COPIES_DIR, 0o700);
            // -L: the installed folder is a link to the source folder during development.
            await runQuietly(['cp', '-rL', this.path, dir], true);
            const module = await import(`file://${dir}/lib/app.js`);
            await this._stop();
            const previous = current.dir;
            current = {module, dir};
            this._reloadStylesheet(dir);
            this._start();
            if (previous)
                runQuietly(['rm', '-rf', previous]);
            Main.notify('Claude Quick Ask', 'Reloaded the extension\'s code.');
        } catch (e) {
            console.error(`Claude Quick Ask: reload failed: ${e.message}\n${e.stack}`);
            Main.notifyError('Claude Quick Ask', `Could not reload: ${e.message}`);
        } finally {
            this._reloading = false;
        }
    }

    _start() {
        this._app = new current.module.QuickAskApp({
            uuid: this.uuid,
            settings: this._settings,
            path: current.dir ?? this.path,
            openPreferences: () => this.openPreferences(),
            reload: () => this.reload(),
        });
        this._app.enable();
    }

    _stop() {
        const app = this._app;
        this._app = null;
        return app?.disable();
    }

    // The Shell parsed the stylesheets once, when the extension was enabled. St also keeps
    // the files they @import: loading and unloading such a file drops it from that cache.
    _reloadStylesheet() {
        const stylesheet = Main.extensionManager.lookup(this.uuid)?.stylesheet;
        if (!stylesheet)
            return;
        const theme = St.ThemeContext.get_for_stage(global.stage).get_theme();
        for (const name of IMPORTED_STYLESHEETS) {
            const file = this.dir.resolve_relative_path(name);
            theme.load_stylesheet(file);
            theme.unload_stylesheet(file);
        }
        theme.unload_stylesheet(stylesheet);
        theme.load_stylesheet(stylesheet);
    }
}

// Runs a command without a window; resolves (or, with `check`, rejects on failure) when it ends.
function runQuietly(argv, check = false) {
    return new Promise((resolve, reject) => {
        try {
            const proc = Gio.Subprocess.new(argv, Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE);
            proc.wait_check_async(null, (p, res) => {
                try {
                    p.wait_check_finish(res);
                    resolve();
                } catch (e) {
                    if (check)
                        reject(new Error(`${argv[0]} failed: ${e.message}`));
                    else
                        resolve();
                }
            });
        } catch (e) {
            if (check)
                reject(e);
            else
                resolve();
        }
    });
}
