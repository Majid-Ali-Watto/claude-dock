// The panel button and its popup. What is inside the popup is a ChatPanel
// (panel.js); the chats are in a ChatStore. This file owns the Claude icon in
// the panel (busy and "unseen reply" dots) and notifications.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gio from 'gi://Gio';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as Config from 'resource:///org/gnome/shell/misc/config.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {ClaudeClient} from '../claude/client.js';
import {PlanUsage} from '../claude/planUsage.js';
import {cleanUpPastes} from '../chat/attachments.js';
import {ChatStore} from '../chat/store.js';
import {replyPreview} from './format.js';
import {ChatPanel} from './panel/panel.js';
import {findClaudeLogos} from './claudeIcon.js';

// A GObject type name can be registered once. The same file loaded again from a copy
// (extension.js, reload) has another path, so the name carries a hash of it.
const TYPE_NAME = `ClaudeDockIndicator_${GLib.compute_checksum_for_string(GLib.ChecksumType.MD5, import.meta.url, -1).slice(0, 8)}`;

export const ClaudeDockIndicator = GObject.registerClass({GTypeName: TYPE_NAME},
class ClaudeDockIndicator extends PanelMenu.Button {
    /** `path` is the extension's folder, for its icons. */
    _init({settings, openPreferences, reload, path}) {
        super._init(0.0, 'Claude Dock');
        this._settings = settings;
        this._client = new ClaudeClient(settings);
        this._store = new ChatStore();
        this._logos = null; // Claude logos, once found (see claudeIcon.js)
        this._unseenReply = false; // a chat finished while it was not on screen
        this._source = null; // notification source, created when first needed
        this._destroyed = false;

        // A "-symbolic" SVG is recoloured to match the panel, like theme icons.
        const iconFile = name => Gio.icon_new_for_string(GLib.build_filenamev([path, 'icons', name]));
        this._fallbackIcon = iconFile('claude-dock-symbolic.svg');
        this._icons = {
            send: iconFile('send-symbolic.svg'),
            stop: iconFile('stop-symbolic.svg'),
            vscode: iconFile('vscode-symbolic.svg'),
            review: iconFile('review-symbolic.svg'),
        };
        this._openPreferences = openPreferences;
        this._reload = reload;
        this.saved = Promise.resolve(); // set by destroy(): resolves when chats are on disk
        this._icon = new St.Icon({
            gicon: this._fallbackIcon,
            style_class: 'system-status-icon',
        });
        // The 5-hour limit's use, shown only when it is nearly or fully used (see _updateBadge).
        this._badge = new St.Label({style_class: 'qa-panel-badge', y_align: Clutter.ActorAlign.CENTER, visible: false});
        const content = new St.BoxLayout();
        content.add_child(this._icon);
        content.add_child(this._badge);
        this.add_child(content);
        findClaudeLogos().then(logos => {
            if (this._destroyed)
                return;
            this._logos = logos;
            this._updateIcon();
        }).catch(e => console.warn(`Claude Dock: no Claude logo: ${e.message}`));

        this._planUsage = new PlanUsage(this._client, usage => {
            if (this._destroyed)
                return; // a refresh that was running ended after destroy
            this._panel.updatePlan(usage);
            this._updateBadge();
        });

        const menu = this.menu;
        this._panel = new ChatPanel({
            store: this._store,
            settings: this._settings,
            client: this._client,
            planUsage: this._planUsage,
            host: {
                release: () => this.menu.close(),
                reclaim: () => this.menu.open(),
                hide: () => this.menu.close(),
                close: () => this.menu.close(),
                get isActive() {
                    return menu.isOpen;
                },
            },
            icons: this._icons,
            openPreferences: this._openPreferences,
            reload: this._reload,
        });
        const item = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false, style_class: 'qa-item'});
        item.add_child(this._panel.actor);
        this.menu.addMenuItem(item);

        this._unsubscribe = this._store.subscribe((chat, finished, event) => this._chatChanged(chat, finished, event));
        this._store.load()
            .then(() => this._store.chats && this._panel.review.cleanUp())
            .then(() => cleanUpPastes())
            .catch(e => console.warn(`Claude Dock: ${e.message}`));

        this.menu.connect('open-state-changed', (_menu, open) => {
            if (open) {
                this._unseenReply = false;
                this._updateIcon();
                this._panel.onShown();
            } else {
                this._panel.onHidden();
            }
        });
    }

    /** For the "ask about the selection" shortcut: see ChatPanel.askAboutSelection. */
    askAboutSelection() {
        this._panel.askAboutSelection();
    }

    // A chat changed (`chat` is null when the list of chats changed): the panel icon, and
    // a notification if nobody is looking at the chat.
    _chatChanged(chat, finished, event) {
        if (chat) {
            const unwatched = !this._panel.isShowing(chat);
            if (event === 'permission' && unwatched) {
                const {id, tool, detail} = chat.pendingPermission;
                this._unseenReply = !this.menu.isOpen;
                // Allow is offered only when the notification shows the whole action exactly as Claude asked
                // for it: nobody should approve a command they could only see part of.
                const shown = replyPreview(detail ?? '', 160);
                const actions = [{label: 'Deny', run: () => chat.decide(id, false)}];
                if (shown === (detail ?? '') && shown !== '')
                    actions.unshift({label: 'Allow', run: () => chat.decide(id, true)});
                this._notify(chat, 'Claude needs your answer', `${chat.title}: ${tool}${shown ? ` ${shown}` : ''}`, actions);
            }
            if (finished && unwatched) {
                this._unseenReply = !this.menu.isOpen;
                this._notify(chat, chat.title || 'Claude replied', replyPreview(chat.lastReply) || 'Claude has finished.');
            }
        }
        this._updateIcon();
    }

    // A desktop notification that opens `chat` when clicked. `actions` ([{label, run}]) become its buttons.
    _notify(chat, title, body, actions = []) {
        // Shell 45 builds sources and notifications from positional arguments, and its notifications can't
        // carry our icon or open the chat: a plain notification is shown instead.
        if (Number.parseInt(Config.PACKAGE_VERSION, 10) < 46) {
            Main.notify(title, body);
            return;
        }
        if (!this._source) {
            this._source = new MessageTray.Source({title: 'Claude Dock', icon: this._logos?.idle ?? this._fallbackIcon});
            this._source.connect('destroy', () => {
                this._source = null;
            });
            Main.messageTray.add(this._source);
        }
        const notification = new MessageTray.Notification({source: this._source, title, body});
        notification.connect('activated', () => this._openChat(chat));
        for (const {label, run} of actions)
            notification.addAction(label, run);
        this._source.addNotification(notification);
    }

    // Warns in the panel, without opening the popup, that the session limit is nearly used up.
    _updateBadge() {
        const session = this._planUsage.windows.find(w => w.id === 'session');
        const high = session && (session.limited || session.percent >= 80);
        this._badge.visible = Boolean(high);
        if (!high)
            return;
        this._badge.text = session.limited ? 'limit' : `${session.percent}%`;
        this._badge.remove_style_class_name('qa-bar-warn');
        this._badge.remove_style_class_name('qa-bar-full');
        this._badge.add_style_class_name(session.limited || session.percent >= 95 ? 'qa-bar-full' : 'qa-bar-warn');
    }

    _openChat(chat) {
        if (this._destroyed || !this._store.chats.includes(chat))
            return;
        this._panel.showChat(chat);
        this.menu.open();
    }

    // The Claude logo with a blue dot while Claude works and an orange dot for
    // a reply you haven't seen; without the logo, the sparkle turns orange.
    _updateIcon() {
        if (this._destroyed)
            return;
        const running = this._store.chats.some(c => c.running);
        if (this._logos) {
            const state = running ? 'pending' : this._unseenReply ? 'done' : 'idle';
            this._icon.gicon = this._logos[state];
            return;
        }
        this._icon.gicon = this._fallbackIcon;
        if (running)
            this._icon.add_style_class_name('qa-busy');
        else
            this._icon.remove_style_class_name('qa-busy');
    }

    destroy() {
        this._destroyed = true;
        this._planUsage.destroy();
        this._unsubscribe();
        this._panel.destroy();
        this.saved = this._store.destroy();
        this._source?.destroy();
        this._client = null;
        super.destroy();
    }
});
