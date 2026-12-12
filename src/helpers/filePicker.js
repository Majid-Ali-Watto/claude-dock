// Shows the GTK file chooser (the folder chooser with --folder) and prints
// the chosen paths as one JSON list. GNOME Shell cannot show GTK dialogs itself,
// so attachments.js runs this as a separate process:
//   gjs -m filePicker.js [--folder]
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import System from 'system';

const folder = System.programArgs.includes('--folder');

Gtk.init();
const loop = GLib.MainLoop.new(null, false);
const dialog = new Gtk.FileDialog({
    title: folder ? 'Choose the folder Claude works in' : 'Attach files for Claude',
    modal: true,
});
const done = () => loop.quit();
if (folder) {
    dialog.select_folder(null, null, (d, res) => {
        try {
            const path = d.select_folder_finish(res).get_path();
            if (path)
                print(JSON.stringify([path]));
        } catch {
            // Cancelled: print nothing.
        }
        done();
    });
} else {
    dialog.open_multiple(null, null, (d, res) => {
        try {
            const files = d.open_multiple_finish(res);
            const paths = [];
            for (let i = 0; i < files.get_n_items(); i++) {
                const path = files.get_item(i).get_path();
                if (path)
                    paths.push(path);
            }
            // As one JSON list, since a file name may contain a newline.
            print(JSON.stringify(paths));
        } catch {
            // Cancelled: print nothing.
        }
        done();
    });
}
loop.run();
