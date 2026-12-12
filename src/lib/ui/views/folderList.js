// The list of folders shown in place of the conversation: the folder a new
// chat works in, or (for a review) the repository to review. It has "No
// folder", "Browse…" and the folders you used recently. Each folder has a
// button to open it in VS Code with a new Claude conversation.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {setTooltip} from '../widgets/tooltip.js';
import {iconButton} from '../widgets/widgets.js';

export class FolderList {
    /**
     * `onNoFolder` is the "No folder" row, `onOpenInVSCode(path)` the button on a folder, and
     * `icons` has the `vscode` icon. `onSelect(path)` and `onBrowse()` pick a folder.
     */
    constructor({onSelect, onBrowse, onNoFolder, onForget, onOpenInVSCode, icons}) {
        this._onSelect = onSelect;
        this._onForget = onForget;
        this._onBrowse = onBrowse;
        this._onNoFolder = onNoFolder;
        this._onOpenInVSCode = onOpenInVSCode;
        this._icons = icons;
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

    /**
     * `folders` are absolute paths, most recent first; `current` is the one in use. Options:
     * `noFolder` (the current chat has no folder) and `repos` (choosing a repository to review:
     * no "No folder" row, and a heading says what a pick does).
     */
    update(folders, current, {noFolder = false, repos = false} = {}) {
        this._box.destroy_all_children();
        if (repos) {
            const heading = new St.Label({
                text: 'Choose a repository to review. It opens as a new review chat.', style_class: 'qa-empty',
            });
            heading.clutter_text.line_wrap = true;
            this._box.add_child(heading);
        } else {
            this._box.add_child(this._row('No folder: just chat', 'user-available-symbolic', noFolder,
                () => this._onNoFolder(),
                'A plain conversation, for learning or asking anything: no folder, and Claude has no tools ' +
                '(it cannot read files or run commands), so replies are fast and use far fewer tokens.'));
        }
        this._box.add_child(this._row('Browse…', 'folder-open-symbolic', false, () => this._onBrowse(),
            repos ? 'Pick any git repository with the file chooser' : 'Pick any folder with the file chooser'));
        for (const path of folders) {
            const tooltip = repos
                ? `${path}\nReview this repository: a new review chat opens for it.`
                : `${path}\nClaude runs here: it reads files and runs commands in this folder. ` +
                  'A chat that has started keeps its folder, so choosing another one starts a new chat.';
            const row = this._row(path.replace(GLib.get_home_dir(), '~'), 'folder-symbolic',
                !noFolder && path === current, () => this._onSelect(path), tooltip);
            const forget = iconButton('window-close-symbolic', 'Remove from the list', () => this._onForget(path),
                'qa-row-button', 'Remove this folder from the list. The folder and its chats are kept; choosing the ' +
                'folder again puts it back.');
            row.add_child(forget);
            if (!repos) {
                const vscode = iconButton('text-x-generic-symbolic', 'Open in VS Code', () => this._onOpenInVSCode(path),
                    'qa-row-button', 'Open this folder in VS Code with a new Claude conversation in its panel.');
                vscode.child.gicon = this._icons.vscode;
                row.add_child(vscode);
            }
            this._box.add_child(row);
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
