// The "+" menu in the popup: where the next chat goes. It is shown in place of
// the conversation. Three choices: the same folder (or repository, or no folder)
// as the chat in view, another folder, or a repository to review.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {setTooltip} from '../widgets/tooltip.js';

export class NewChatList {
    /** `reviewIcon` is the review icon (a Gio.Icon). The callbacks run when a row is clicked. */
    constructor({onSameFolder, onOtherFolder, onReview, onRememberedReview, reviewIcon}) {
        this._onSameFolder = onSameFolder;
        this._onOtherFolder = onOtherFolder;
        this._onReview = onReview;
        this._onRememberedReview = onRememberedReview;
        this._reviewIcon = reviewIcon;
        this.actor = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL, style_class: 'qa-list', x_expand: true, y_expand: true,
        });
    }

    /**
     * `same` is {title, detail, tooltip} for the first row: the folder (or repository) of the chat in view.
     * `remembered` is the repository last reviewed (or null): it gets a row of its own, first.
     */
    update(same, remembered = null) {
        this.actor.destroy_all_children();
        this._row(same.title, same.detail, 'list-add-symbolic', null, () => this._onSameFolder(), same.tooltip);
        if (remembered) {
            this._row(`Review ${remembered.replace(GLib.get_home_dir(), '~')}`, 'Last reviewed: start a review here',
                null, this._reviewIcon, () => this._onRememberedReview(remembered),
                `${remembered}\nThe repository you reviewed last. A new review chat opens for it.`);
        }
        this._row('New chat in another folder…', 'Pick a folder you have used, or browse for one',
            'folder-open-symbolic', null, () => this._onOtherFolder(),
            'Choose another folder: the new chat works there. The chat in view stays in the chat list.');
        this._row('Review a repository…', 'Pick the branches, fetch, then review',
            null, this._reviewIcon, () => this._onReview(),
            'Review a repository: pick one, and a new review chat opens for it. In it you choose the branch, ' +
            'fetch and pull the latest code, and have Claude review the changes. Each review is a chat of its own.');
    }

    _row(title, detail, iconName, gicon, onClick, tooltip) {
        const content = new St.BoxLayout({style_class: 'qa-list-content', x_expand: true});
        const icon = gicon ? new St.Icon({gicon, icon_size: 16}) : new St.Icon({icon_name: iconName, icon_size: 16});
        icon.y_align = Clutter.ActorAlign.CENTER;
        content.add_child(icon);
        const text = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        const label = new St.Label({text: title});
        label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        text.add_child(label);
        if (detail) {
            const sub = new St.Label({text: detail, style_class: 'qa-list-path'});
            sub.clutter_text.ellipsize = Pango.EllipsizeMode.MIDDLE;
            text.add_child(sub);
        }
        content.add_child(text);
        const button = new St.Button({style_class: 'qa-list-open qa-new-row', child: content, x_expand: true, can_focus: true});
        button.connect('clicked', onClick);
        setTooltip(button, tooltip);
        const row = new St.BoxLayout({style_class: 'qa-list-row', x_expand: true});
        row.add_child(button);
        this.actor.add_child(row);
    }
}
