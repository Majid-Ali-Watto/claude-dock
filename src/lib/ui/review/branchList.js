// The list of branches shown in place of the conversation in the review
// window: the Source (the branch with the changes) or the Target (the one they
// go into). A search box filters it (repositories can have hundreds).
import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {setTooltip} from '../widgets/tooltip.js';

export class BranchList {
    /** `onPick(item, purpose)` runs when a row is clicked. */
    constructor({onPick}) {
        this._onPick = onPick;
        this._items = [];
        this._purpose = 'source';
        this._selected = null;
        this._box = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'qa-list', x_expand: true});
        const scroll = new St.ScrollView({
            style_class: 'qa-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            x_expand: true,
            y_expand: true,
        });
        scroll.set_child(this._box);
        this._search = new St.Entry({hint_text: 'Search branches…', style_class: 'qa-search', can_focus: true, x_expand: true});
        setTooltip(this._search, 'Filter the branches by name. Enter picks the first match.');
        this._search.clutter_text.connect('text-changed', () => this._render());
        this._search.clutter_text.connect('activate', () => {
            const [first] = this._matches();
            if (first)
                this._onPick(first, this._purpose);
        });
        this._title = new St.Label({style_class: 'qa-manage-heading'});
        this.actor = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true, y_expand: true});
        this.actor.add_child(this._title);
        this.actor.add_child(this._search);
        this.actor.add_child(scroll);
    }

    /**
     * `items` are {label, detail, value}; `selected` is the label that is in use.
     * `purpose` is 'source' (the branch to review) or 'target' (the one it goes into).
     */
    update(items, purpose, selected) {
        this._items = items;
        this._purpose = purpose;
        this._title.text = purpose === 'source'
            ? 'Source: the branch with the changes to review'
            : 'Target: the branch the changes go into';
        this._selected = selected;
        this._render();
    }

    focusSearch() {
        this._search.set_text('');
        this._search.grab_key_focus();
    }

    _matches() {
        const query = this._search.get_text().trim().toLowerCase();
        return this._items.filter(i => !query || i.label.toLowerCase().includes(query));
    }

    _render() {
        this._box.destroy_all_children();
        const shown = this._matches();
        if (shown.length === 0) {
            this._box.add_child(new St.Label({
                text: this._items.length === 0 ? 'No branches yet. Try Fetch.' : 'No branch matches.', style_class: 'qa-empty',
            }));
            return;
        }
        for (const item of shown) {
            const row = new St.BoxLayout({style_class: 'qa-list-row', x_expand: true});
            if (item.label === this._selected)
                row.add_style_pseudo_class('checked');
            const content = new St.BoxLayout({style_class: 'qa-list-content', x_expand: true});
            content.add_child(new St.Icon({icon_name: item.label === this._selected ? 'object-select-symbolic' : 'media-record-symbolic',
                icon_size: 14, y_align: Clutter.ActorAlign.CENTER}));
            const label = new St.Label({text: item.label, style_class: 'qa-list-path', x_expand: true, y_align: Clutter.ActorAlign.CENTER});
            label.clutter_text.ellipsize = Pango.EllipsizeMode.MIDDLE;
            content.add_child(label);
            content.add_child(new St.Label({text: item.detail, style_class: 'qa-list-time', y_align: Clutter.ActorAlign.CENTER}));
            const button = new St.Button({style_class: 'qa-list-open', child: content, x_expand: true, can_focus: true});
            button.connect('clicked', () => this._onPick(item, this._purpose));
            setTooltip(button, this._purpose === 'target'
                ? `Review the changes going into ${item.label}.`
                : `${item.label}${item.detail ? `\n${item.detail}` : ''}\nReview this branch. Pressing Review checks it out` +
                  `${item.remote ? ' (a local branch that follows it is created)' : ''} after updating it from origin. ` +
                  'Git refuses if you have uncommitted changes to tracked files.');
            row.add_child(button);
            this._box.add_child(row);
        }
    }
}
