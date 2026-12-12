// The strip above a chat in a git repository: the repository and Fetch, then
// the two branches of a review as "Source → Target" (the branch with the changes,
// and the one they go into) and Review. It only shows state and reports clicks;
// ChatPanel does the git work. Hidden in chats that are not in a repository.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {setTooltip} from '../widgets/tooltip.js';
import {chipButton, setEnabled} from '../widgets/widgets.js';

export class ReviewBar {
    constructor({onRepo, onSource, onTarget, onFetch, onReview}) {
        this.actor = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'qa-review-bar', x_expand: true});

        const top = new St.BoxLayout({style_class: 'qa-review-row'});
        this._repo = chipButton('Repository', onRepo);
        this._repo.style_class = 'qa-chip qa-review-repo';
        top.add_child(this._repo);
        // How the checked-out branch stands against its upstream.
        this._state = new St.Label({style_class: 'qa-review-state', y_align: Clutter.ActorAlign.CENTER, x_expand: true});
        this._state.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        top.add_child(this._state);
        this._fetch = chipButton('Fetch', onFetch, 'Fetch: asks origin for its branches. All of them appear in Source; the ' +
            'ones the review rules keep (main, master, develop, release/*, feature/*, hotfix/*, bugfix/*) are downloaded ' +
            'and appear in Target. A Source branch that isn\'t downloaded yet is downloaded when you press Review. ' +
            'Your own branches are not changed.');
        this._fetch.label = 'Fetch';
        top.add_child(this._fetch);
        this.actor.add_child(top);

        // Source → Target: the branch with the changes, and the one they go into.
        const bottom = new St.BoxLayout({style_class: 'qa-review-row'});
        this._source = chipButton('Source', onSource);
        this._source.style_class = 'qa-chip qa-review-branch';
        bottom.add_child(this._source);
        bottom.add_child(new St.Label({text: '→', style_class: 'qa-review-arrow', y_align: Clutter.ActorAlign.CENTER}));
        this._target = chipButton('Target', onTarget);
        this._target.style_class = 'qa-chip qa-review-branch';
        bottom.add_child(this._target);
        // Long branch names end in "…" (the chips have a maximum width).
        for (const chip of [this._repo, this._source, this._target]) {
            chip.label = ' ';
            const label = chip.get_child(); // an St.Label, or in newer Shells a Clutter.Text
            (label.clutter_text ?? label).ellipsize = Pango.EllipsizeMode.END;
        }
        bottom.add_child(new St.Widget({x_expand: true}));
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
     * (or null), `source` the branch to review and `target` the one it goes into (either may be null),
     * `busy` text for a running operation, `message` {text, error}.
     */
    update({repo, status, source, target, busy, message}) {
        this.actor.visible = Boolean(repo);
        const ready = Boolean(repo) && !busy;
        const on = setEnabled;

        this._repo.label = repo ? GLib.path_get_basename(repo) : 'Choose a repository…';
        setTooltip(this._repo, repo ? `${repo}\nThe repository of this chat. Click to review another one.`
            : 'Choose the git repository to review.');

        this._source.label = `Source: ${source ?? '—'} ▾`;
        setTooltip(this._source, 'Source: the branch with the changes to review (the one a pull request comes from). ' +
            'It starts as the branch checked out here; click to pick another. After Fetch, every branch on origin is listed. ' +
            'Review checks it out.');
        on(this._source, ready && Boolean(status));

        this._target.label = `Target: ${target ?? 'choose'} ▾`;
        setTooltip(this._target, 'Target: the branch the changes go into (the one a pull request merges into), such as ' +
            'main or release/15. It comes from the link, or choose it here. Only the difference between Source and ' +
            'Target is reviewed.');
        on(this._target, ready && Boolean(status));

        on(this._fetch, ready);
        on(this._review, ready && Boolean(source) && Boolean(target));
        setTooltip(this._review, !target ? 'Choose the Target branch first.'
            : 'Review: Source and Target are updated from origin first (fast-forward only) and Source is checked out. ' +
              'With an open pull request for them, Claude posts its comments there, or approves it. Without one, it ' +
              'lists the problems here, and you can then have them fixed, review again, open a pull request or ' +
              'continue in VS Code. It changes no files until you ask.');

        const parts = [];
        if (busy) {
            parts.push(busy);
        } else if (status) {
            parts.push(`on ${status.branch ?? 'detached HEAD'}`);
            if (status.upstream)
                parts.push(status.ahead || status.behind ? `↑${status.ahead} ↓${status.behind}` : 'up to date');
            else
                parts.push('no upstream');
            if (status.changes > 0)
                parts.push(`${status.changes} changed`);
        }
        this._state.text = parts.join(' · ');
        setTooltip(this._state, status
            ? `Checked out now: ${status.branch ?? 'no branch (detached HEAD)'}. ` +
              `${status.upstream ? `${status.upstream}: ${status.ahead} commit(s) ahead, ${status.behind} behind. ` : ''}` +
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
