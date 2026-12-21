// The list of chats shown in place of the conversation when the title in the
// header is clicked: running and past chats, newest first, with a search box
// and a rename button on each row. Below them are the sessions Claude Code has
// for the same folders (made in VS Code or the terminal) that aren't chats here yet.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {formatTokens} from '../format.js';
import {setTooltip} from '../widgets/tooltip.js';
import {iconButton} from '../widgets/widgets.js';

// How visible a row's buttons are until the pointer is over it.
const RESTING_OPACITY = 100;
// How long typing must pause before the sessions' transcripts are searched.
const SEARCH_DELAY_MS = 300;

export class ChatList {
    /** `searchSessions(sessions, text)` resolves to the ids of the sessions whose transcript has `text`. */
    constructor({onSelect, onSelectSession, onDelete, onRename, onOpenInVSCode, onShare, onFork, onPin, vscodeIcon,
        searchSessions}) {
        this._onSelect = onSelect;
        this._onSelectSession = onSelectSession;
        this._searchSessions = searchSessions;
        this._sessions = [];
        this._contentHits = new Set(); // sessions whose transcript has the search text
        this._searchTimer = 0;
        this._onOpenInVSCode = onOpenInVSCode;
        this._vscodeIcon = vscodeIcon;
        this._onDelete = onDelete;
        this._onRename = onRename;
        this._onShare = onShare;
        this._onFork = onFork;
        this._onPin = onPin;
        this._chats = [];
        this._activeId = null;
        // A row being renamed or asking to confirm a delete: updates wait until it is done,
        // since rebuilding the rows would throw away what is typed there.
        this._editing = false;
        this._renderPending = false;
        this._box = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'qa-list',
            x_expand: true,
        });
        const scroll = new St.ScrollView({
            style_class: 'qa-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            x_expand: true,
            y_expand: true,
        });
        scroll.set_child(this._box);

        // The search box outlives the rows, which are rebuilt on every update.
        this._search = new St.Entry({
            hint_text: 'Search chats…', style_class: 'qa-search', can_focus: true, x_expand: true,
        });
        setTooltip(this._search, 'Search your chats, and the Claude Code conversations listed under them, by title ' +
            'or by anything said in them. Enter opens the first match.');
        this._search.clutter_text.connect('text-changed', () => {
            this._contentHits = new Set();
            this._render();
            this._searchContents();
        });
        this._search.clutter_text.connect('activate', () => {
            const [first] = this._matches();
            const [firstSession] = this._sessionMatches();
            if (first)
                this._onSelect(first);
            else if (firstSession)
                this._onSelectSession(firstSession);
        });
        this.actor = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true, y_expand: true});
        this.actor.add_child(this._search);
        this.actor.add_child(scroll);
        this.actor.connect('destroy', () => {
            if (this._searchTimer)
                GLib.source_remove(this._searchTimer);
            this._searchTimer = 0;
        });
    }

    // Searches the listed sessions' transcripts too, once typing pauses (their text isn't loaded here).
    _searchContents() {
        if (this._searchTimer)
            GLib.source_remove(this._searchTimer);
        this._searchTimer = 0;
        const query = this._query();
        if (!query || this._sessions.length === 0)
            return;
        this._searchTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SEARCH_DELAY_MS, () => {
            this._searchTimer = 0;
            this._searchSessions(this._sessions, query).then(hits => {
                if (query !== this._query())
                    return; // typed on meanwhile
                this._contentHits = hits;
                this._render();
            }).catch(e => console.warn(`Claude Dock: ${e.message}`));
            return GLib.SOURCE_REMOVE;
        });
    }

    _query() {
        return this._search.get_text().trim().toLowerCase();
    }

    /** `sessions` are Claude Code's, as {id, cwd, title, updated}: see sessions.js. */
    update(chats, activeId, sessions = this._sessions) {
        const newSessions = sessions !== this._sessions;
        this._chats = chats;
        this._activeId = activeId;
        this._sessions = sessions;
        this._render();
        if (newSessions)
            this._searchContents(); // they came after the search was typed
    }

    /** Clears the search and puts the cursor in it. */
    focusSearch() {
        this._search.set_text('');
        this._search.grab_key_focus();
    }

    _matches() {
        const query = this._search.get_text().trim().toLowerCase();
        // Blank chats are listed only while they hold unsent text.
        return this._chats.filter(c => !c.empty || c.draft.trim())
            .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updated - a.updated)
            .filter(c => !query || chatTitle(c).toLowerCase().includes(query) ||
                c.prompts.some(p => p.toLowerCase().includes(query)) ||
                c.items.some(i => typeof i.text === 'string' && i.text.toLowerCase().includes(query)) ||
                c.draft.toLowerCase().includes(query));
    }

    _sessionMatches() {
        const query = this._query();
        return this._sessions.filter(s => !query || s.title.toLowerCase().includes(query) || this._contentHits.has(s.id));
    }

    _render() {
        if (this._editing) {
            this._renderPending = true;
            return;
        }
        this._renderPending = false;
        this._box.destroy_all_children();
        const shown = this._matches();
        const sessions = this._sessionMatches();
        if (shown.length === 0 && sessions.length === 0) {
            const searching = this._search.get_text().trim() !== '';
            this._box.add_child(new St.Label({
                text: searching ? 'No chat matches.' : 'No chats yet.', style_class: 'qa-empty',
            }));
            return;
        }
        for (const chat of shown)
            this._box.add_child(this._row(chat, chat.id === this._activeId));
        if (sessions.length > 0) {
            const heading = new St.Label({text: 'From Claude Code (VS Code, terminal)', style_class: 'qa-manage-heading qa-list-heading'});
            setTooltip(heading, 'Conversations Claude Code has for the folders you use here. Open one to read it ' +
                'and carry on; it stays the same session, so VS Code and the terminal keep seeing it.');
            this._box.add_child(heading);
            for (const session of sessions)
                this._box.add_child(this._sessionRow(session));
        }
    }

    _sessionRow(session) {
        const content = new St.BoxLayout({style_class: 'qa-list-content', x_expand: true});
        const title = new St.Label({text: session.title, x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        content.add_child(title);
        const folder = new St.Label({
            text: GLib.path_get_basename(session.cwd), style_class: 'qa-list-time qa-list-folder', y_align: Clutter.ActorAlign.CENTER,
        });
        folder.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        content.add_child(folder);
        content.add_child(new St.Label({
            text: relativeTime(session.updated), style_class: 'qa-list-time', y_align: Clutter.ActorAlign.CENTER,
        }));
        const open = new St.Button({style_class: 'qa-list-open', child: content, x_expand: true, can_focus: true});
        open.connect('clicked', () => this._onSelectSession(session));
        setTooltip(open, `${session.title}\nFolder: ${session.cwd}\nOpen this Claude Code conversation here and continue it.`);
        const row = new St.BoxLayout({style_class: 'qa-list-row', x_expand: true});
        row.add_child(open);
        return row;
    }

    // Swaps the row's title for a text box; Enter keeps the new name, Escape or leaving cancels.
    _startRename(chat, row, open) {
        const entry = new St.Entry({text: chat.title ?? '', style_class: 'qa-rename', x_expand: true, can_focus: true});
        this._editing = true;
        open.hide();
        row.insert_child_at_index(entry, 0);
        entry.grab_key_focus();
        entry.clutter_text.set_selection(0, -1);
        let done = false;
        const finish = save => {
            if (done)
                return;
            done = true;
            this._editing = false;
            const title = entry.get_text().trim();
            if (save && title)
                this._onRename(chat, title);
            else
                this._render();
        };
        entry.clutter_text.connect('activate', () => finish(true));
        entry.clutter_text.connect('key-focus-out', () => finish(false));
        entry.clutter_text.connect('key-press-event', (_actor, event) => {
            if (event.get_key_symbol() !== Clutter.KEY_Escape)
                return Clutter.EVENT_PROPAGATE;
            finish(false);
            return Clutter.EVENT_STOP; // not the popup's own Escape
        });
    }

    // Swaps the row's buttons for "Delete?  Delete  Cancel"; Escape or leaving cancels.
    _confirmDelete(chat, row, actions) {
        this._editing = true;
        actions.hide();
        const ask = new St.BoxLayout({style_class: 'qa-list-actions'});
        ask.add_child(new St.Label({
            text: chat.running ? 'Stop and delete?' : 'Delete?', style_class: 'qa-list-time', y_align: Clutter.ActorAlign.CENTER,
        }));
        const button = (label, tooltip, onClicked) => {
            const b = new St.Button({label, style_class: 'qa-chip', can_focus: true, accessible_name: label});
            setTooltip(b, tooltip);
            b.connect('clicked', onClicked);
            ask.add_child(b);
            return b;
        };
        let done = false;
        const finish = remove => {
            if (done)
                return;
            done = true;
            this._editing = false;
            if (remove) {
                this._onDelete(chat);
            } else {
                ask.destroy();
                actions.show();
                if (this._renderPending)
                    this._render();
            }
        };
        const yes = button('Delete', chat.review ? 'Delete this chat, its Claude Code session and its temporary copy.'
            : 'Delete this chat from the list.', () => finish(true));
        button('Cancel', 'Keep this chat.', () => finish(false));
        ask.connect('key-press-event', (_actor, event) => {
            if (event.get_key_symbol() !== Clutter.KEY_Escape)
                return Clutter.EVENT_PROPAGATE;
            finish(false);
            return Clutter.EVENT_STOP;
        });
        ask.connect('notify::mapped', () => {
            if (!ask.mapped)
                finish(false);
        });
        row.add_child(ask);
        yes.grab_key_focus();
    }

    _row(chat, active) {
        const row = new St.BoxLayout({style_class: 'qa-list-row', x_expand: true});
        if (active)
            row.add_style_pseudo_class('checked');

        const content = new St.BoxLayout({style_class: 'qa-list-content', x_expand: true});
        content.add_child(new St.Label({
            text: '●',
            style_class: chat.running ? 'qa-list-dot qa-list-running' : 'qa-list-dot',
            y_align: Clutter.ActorAlign.CENTER,
        }));
        const title = new St.Label({
            text: chatTitle(chat), x_expand: true, y_align: Clutter.ActorAlign.CENTER,
        });
        title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        content.add_child(title);
        const {inputTokens = 0, cachedTokens = 0, outputTokens = 0} = chat.totals ?? {};
        if (inputTokens + outputTokens > 0) {
            content.add_child(new St.Label({
                text: formatTokens(inputTokens + outputTokens), style_class: 'qa-list-time', y_align: Clutter.ActorAlign.CENTER,
            }));
        }
        content.add_child(new St.Label({
            text: chat.running ? 'running' : relativeTime(chat.updated),
            style_class: 'qa-list-time',
            y_align: Clutter.ActorAlign.CENTER,
        }));
        const open = new St.Button({style_class: 'qa-list-open', child: content, x_expand: true, can_focus: true});
        open.connect('clicked', () => this._onSelect(chat));
        setTooltip(open, `${chatTitle(chat)}\n${chat.running ? 'Claude is still working on it. ' : ''}` +
            `Folder: ${chat.cwd}\nLast active ${GLib.DateTime.new_from_unix_local(Math.floor(chat.updated / 1000))
                .format('%c')}. Click to open it and continue the conversation.` +
            (inputTokens + outputTokens > 0 ? `\nTokens used here: ${formatTokens(inputTokens)} in ` +
                `(${formatTokens(cachedTokens)} from cache), ${formatTokens(outputTokens)} out.` : ''));
        row.add_child(open);

        // Small, and dim until the pointer is over the row, so the title keeps the space.
        const small = (icon, name, onClicked, tooltip) => {
            const button = iconButton(icon, name, onClicked, 'qa-list-action', tooltip);
            button.child.icon_size = 12;
            // Seen in full while the keyboard is on them, not only under the pointer.
            button.connect('key-focus-in', () => show());
            button.connect('key-focus-out', () => show());
            return button;
        };
        const pin = small(chat.pinned ? 'starred-symbolic' : 'non-starred-symbolic', chat.pinned ? 'Unpin chat' : 'Pin chat',
            () => this._onPin(chat), chat.pinned ? 'Unpin this chat: it goes back to its place by date.'
                : 'Pin this chat to the top of the list.');
        row.add_child(pin);

        const actions = new St.BoxLayout({style_class: 'qa-list-actions'});
        actions.add_child(small('document-edit-symbolic', 'Rename chat', () => this._startRename(chat, row, open),
            'Rename this chat'));
        const share = small('send-to-symbolic', 'Share chat', () => this._onShare(chat, share),
            'Share this chat: copy it as Markdown for another person or any AI, or save it as a file.');
        actions.add_child(share);
        actions.add_child(small('edit-copy-symbolic', 'Fork chat', () => this._onFork(chat),
            'Fork this chat: a new chat that starts as a copy of this conversation, so you can try another ' +
            'direction without changing this one. Claude Code keeps it as its own session. (To fork from an ' +
            'earlier message, use the buttons on that message.)'));
        const vscode = small('text-x-generic-symbolic', 'Open in VS Code', () => this._onOpenInVSCode(chat),
            'Continue this chat in VS Code: its folder opens there and its session resumes in ' +
            'the Claude panel. If Claude is still working in it, it is interrupted first (nothing is lost).');
        vscode.child.gicon = this._vscodeIcon;
        actions.add_child(vscode);
        actions.add_child(small('user-trash-symbolic', 'Delete chat', () => this._confirmDelete(chat, row, actions),
            chat.review ? 'Delete this review chat (it stops it if running). Its Claude Code session, and its ' +
                'temporary copy of the repository if it has one, are deleted too.'
                : 'Delete this chat from the list (it stops it if running). Claude Code keeps its own ' +
                'copy of the session, which `claude --resume` can still open.'));
        row.add_child(actions);

        const show = () => {
            const near = row.hover || [pin, ...actions.get_children()].some(b => b.has_key_focus());
            actions.opacity = near ? 255 : RESTING_OPACITY;
            pin.opacity = chat.pinned || near ? 255 : RESTING_OPACITY;
        };
        row.reactive = true;
        row.track_hover = true;
        row.connect('notify::hover', show);
        show();
        return row;
    }
}

function chatTitle(chat) {
    if (chat.title)
        return chat.title;
    return chat.draft.trim() ? `Draft: ${chat.draft.trim().split('\n')[0].slice(0, 60)}` : 'Untitled chat';
}

function relativeTime(ms) {
    const minutes = Math.floor((Date.now() - ms) / 60000);
    if (minutes < 1)
        return 'now';
    if (minutes < 60)
        return `${minutes}m`;
    if (minutes < 24 * 60)
        return `${Math.floor(minutes / 60)}h`;
    if (minutes < 7 * 24 * 60)
        return `${Math.floor(minutes / (24 * 60))}d`;
    return GLib.DateTime.new_from_unix_local(Math.floor(ms / 1000)).format('%b %e').replace('  ', ' ');
}
