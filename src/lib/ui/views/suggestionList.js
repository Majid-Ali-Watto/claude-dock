// The "/" and "@" suggestion list shown above the message box.
import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {setTooltip} from '../widgets/tooltip.js';

export class SuggestionList {
    constructor(onAccept) {
        this._onAccept = onAccept;
        this._items = [];
        this._selected = 0;
        this._box = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'qa-suggestions'});
        this.actor = new St.ScrollView({
            style_class: 'qa-suggestions-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            x_expand: true,
            visible: false,
        });
        this.actor.set_child(this._box);
    }

    get visible() {
        return this.actor.visible;
    }

    show(items) {
        this._items = items;
        this._selected = 0;
        this._box.destroy_all_children();
        items.forEach((item, i) => this._box.add_child(this._row(item, i)));
        this.actor.visible = items.length > 0;
        this._highlight();
    }

    hide() {
        this.show([]);
    }

    move(delta) {
        if (this._items.length === 0)
            return;
        this._selected = (this._selected + delta + this._items.length) % this._items.length;
        this._highlight();
    }

    /** Accepts the highlighted suggestion; `viaEnter` lets it send the message. */
    accept(viaEnter) {
        const item = this._items[this._selected];
        if (item)
            this._onAccept(item, viaEnter);
    }

    _row(item, index) {
        const content = new St.BoxLayout({style_class: 'qa-suggestion-content', x_expand: true});
        const label = new St.Label({text: item.label, style_class: 'qa-suggestion-label', y_align: Clutter.ActorAlign.CENTER});
        label.clutter_text.ellipsize = Pango.EllipsizeMode.START;
        content.add_child(label);
        if (item.detail) {
            const detail = new St.Label({
                text: item.detail, style_class: 'qa-suggestion-detail', x_expand: true,
                x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.CENTER,
            });
            detail.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            content.add_child(detail);
        }
        const button = new St.Button({style_class: 'qa-suggestion', child: content, x_expand: true});
        setTooltip(button, item.detail ? `${item.label}\n${item.detail}` : item.label);
        button.connect('clicked', () => {
            this._selected = index;
            this.accept(false);
        });
        return button;
    }

    _highlight() {
        this._box.get_children().forEach((row, i) => {
            if (i === this._selected) {
                row.add_style_pseudo_class('selected');
                // Keep the highlighted row in view.
                const adj = this.actor.vadjustment;
                const y = row.y;
                if (y < adj.value)
                    adj.value = y;
                else if (y + row.height > adj.value + adj.page_size)
                    adj.value = y + row.height - adj.page_size;
            } else {
                row.remove_style_pseudo_class('selected');
            }
        });
    }
}
