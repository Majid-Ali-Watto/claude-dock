// The strip above a chat in a git repository: the repository, the checked-out
// branch and how it stands against its upstream, Fetch, the branch to compare
// with ("vs") and Review. It only shows state and reports clicks; ChatPanel
// does the git work. Hidden in chats that are not in a repository.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {chipButton, setTooltip} from './widgets.js';

export class ReviewBar {
    constructor({onRepo, onBranch, onBase, onFetch, onReview}) {
        this.actor = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'qa-review-bar', x_expand: true});

        const top = new St.BoxLayout({style_class: 'qa-review-row'});
        this._repo = chipButton('Repository', onRepo);
        this._repo.style_class = 'qa-chip qa-review-repo';
        top.add_child(this._repo);
        top.add_child(new St.Widget({x_expand: true}));
        this._fetch = chipButton('Fetch', onFetch, 'Fetch: download the branches the review rules keep (main, master, ' +
            'develop, release/*, feature/*, hotfix/*, bugfix/*) and the ones in a link. Other remote branches ' +
            'fetched earlier are dropped. Your own branches are not changed.');
        this._fetch.label = 'Fetch';
        top.add_child(this._fetch);
        this.actor.add_child(top);

        const bottom = new St.BoxLayout({style_class: 'qa-review-row'});
        this._branch = chipButton('Branch', onBranch);
        this._branch.style_class = 'qa-chip qa-review-branch';
        bottom.add_child(this._branch);
        this._state = new St.Label({style_class: 'qa-review-state', y_align: Clutter.ActorAlign.CENTER, x_expand: true});
        this._state.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        bottom.add_child(this._state);
        this._base = chipButton('Compare with', onBase);
        bottom.add_child(this._base);
        this._review = chipButton('Review', onReview);
        this._review.style_class = 'qa-chip qa-review-start';
        this._review.label = 'Review';
        bottom.add_child(this._review);
        this.actor.add_child(bottom);

        this._message = new St.Label({style_class: 'qa-review-message'});
        this._message.clutter_text.line_wrap = true;
        this._message.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        this._message.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        this.actor.add_child(this._message);
    }

    /**
     * `repo` is the repository path (or null: the bar is hidden), `status` what repoStatus() returned
     * (or null), `base` the branch to compare with (or null), `busy` text for a running operation,
     * `message` {text, error}.
     */
    update({repo, status, base, busy, message}) {
        this.actor.visible = Boolean(repo);
        const ready = Boolean(repo) && !busy;
        const on = (button, enabled) => {
            button.reactive = enabled;
            button.opacity = enabled ? 255 : 102;
        };

        this._repo.label = repo ? GLib.path_get_basename(repo) : 'Choose a repository…';
        setTooltip(this._repo, repo ? `${repo}\nThe repository of this chat. Click to review another one.`
            : 'Choose the git repository to review.');

        const branch = status?.branch ?? (status ? 'detached HEAD' : '—');
        this._branch.label = `${branch} ▾`;
        setTooltip(this._branch, 'The branch checked out in the repository. Click to see the branches and check ' +
            'another one out. Fetch first to see the newest remote branches.');
        on(this._branch, ready && Boolean(status));

        this._base.label = base ? `vs ${base} ▾` : 'vs… ▾';
        setTooltip(this._base, 'The branch to compare with: usually the one the pull request merges into. It comes ' +
            'from the link, or choose it here. Review updates both branches before it starts.');
        on(this._base, ready && Boolean(status));

        on(this._fetch, ready);
        on(this._review, ready && Boolean(status?.branch) && Boolean(base));
        setTooltip(this._review, !base ? 'Choose the branch to compare with first (vs).'
            : 'Review: both branches are updated from origin first (fast-forward only). Claude then reviews the pull ' +
              'request on GitHub: it posts comments where something needs changing, or approves it. On a re-review it ' +
              'checks the earlier comments first. It runs in a chat of its own and changes no files.');

        const parts = [];
        if (busy) {
            parts.push(busy);
        } else if (status) {
            if (status.upstream)
                parts.push(status.ahead || status.behind ? `↑${status.ahead} ↓${status.behind}` : 'up to date');
            else
                parts.push('no upstream');
            if (status.changes > 0)
                parts.push(`${status.changes} changed`);
        }
        this._state.text = parts.join(' · ');
        setTooltip(this._state, status
            ? `${status.upstream ? `${status.upstream}: ${status.ahead} commit(s) ahead, ${status.behind} behind. ` : ''}` +
              `${status.changes} file(s) with uncommitted changes${status.untracked ? `, ${status.untracked} untracked` : ''}.`
            : '');

        this._message.text = message?.text ?? '';
        this._message.visible = Boolean(message?.text);
        if (message?.error)
            this._message.add_style_class_name('qa-review-error');
        else
            this._message.remove_style_class_name('qa-review-error');
    }
}
