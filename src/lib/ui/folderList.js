// The list of folders shown in place of the conversation when the folder in
// the header is clicked: "Browse…" and the folders you used recently.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {setTooltip} from './widgets.js';

export class FolderList {
    constructor({onSelect, onBrowse}) {
        this._onSelect = onSelect;
        this._onBrowse = onBrowse;
        this._box = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'qa-list',
            x_expand: true,
        });
        this.actor = new St.ScrollView({
            style_class: 'qa-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            x_expand: true,
            y_expand: true,
        });
        this.actor.set_child(this._box);
    }

    /** `folders` are absolute paths, most recent first; `current` is the one in use. */
    update(folders, current) {
        this._box.destroy_all_children();
        this._box.add_child(this._row('Browse…', 'folder-open-symbolic', false, () => this._onBrowse(),
            'Pick any folder with the file chooser'));
        for (const path of folders) {
            this._box.add_child(this._row(path.replace(GLib.get_home_dir(), '~'), 'folder-symbolic',
                path === current, () => this._onSelect(path),
                `${path}\nClaude runs here: it reads files and runs commands in this folder. ` +
                'A chat that has started keeps its folder, so choosing another one starts a new chat.'));
        }
    }

    _row(text, iconName, active, onClick, tooltip) {
        const row = new St.BoxLayout({style_class: 'qa-list-row', x_expand: true});
        if (active)
            row.add_style_pseudo_class('checked');
        const content = new St.BoxLayout({style_class: 'qa-list-content', x_expand: true});
        content.add_child(new St.Icon({icon_name: iconName, icon_size: 16, y_align: Clutter.ActorAlign.CENTER}));
        const label = new St.Label({
            text, style_class: iconName === 'folder-symbolic' ? 'qa-list-path' : '',
            x_expand: true, y_align: Clutter.ActorAlign.CENTER,
        });
        label.clutter_text.ellipsize = Pango.EllipsizeMode.START;
        content.add_child(label);
        const button = new St.Button({style_class: 'qa-list-open', child: content, x_expand: true, can_focus: true});
        button.connect('clicked', onClick);
        setTooltip(button, tooltip);
        row.add_child(button);
        return row;
    }
}
