// What can be done with a whole chat from the popup: fork it (from a message, optionally putting the
// files back), rewind it, share it, or move it to VS Code.
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {CHAT_ONLY_DIR} from '../../chat/chat.js';
import {shareFileName, shareMarkdown} from '../../chat/share.js';
import {modelLabel} from '../../choices.js';
import {openInVSCode} from '../../commands/catalog.js';
import {writeText} from '../../files.js';
import {menuUnder} from '../widgets/menus.js';

// Put in VS Code's message box when a chat that was working is moved there (you press Enter to send).
const CONTINUE_PROMPT = 'This chat was moved to VS Code while you were working. Continue the task you were on.';

// Tools whose effects a rewind does not undo.
const CHANGING_TOOLS = ['Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'Bash'];

export class ChatActions {
    /** `panel` is the ChatPanel the chats are shown in. */
    constructor(panel) {
        this._panel = panel;
        this._opening = false; // a chat is being moved to VS Code
    }

    /**
     * A new chat that starts as a copy of `chat`, or only of the conversation up to the user message `item` and
     * Claude's answer to it: Claude Code forks the session when the copy gets its first message.
     */
    async fork(chat, item = null) {
        const panel = this._panel;
        await chat.ensureLoaded();
        if (panel.destroyed)
            return;
        if (!chat.sessionId || !chat.cwd || !chat.sessionKnown) {
            panel.say('Nothing to fork yet: this chat has no conversation saved by Claude Code. Send a message first.');
            return;
        }
        if (chat.running) {
            panel.say('Claude is still working in this chat. Wait for it to finish (or stop it), then fork it.');
            return;
        }
        let resumeAt = null;
        if (item) {
            try {
                resumeAt = (await chat.turnPoints(item)).after;
            } catch (e) {
                panel.say(`Can't fork from this message: ${e.message}.`);
                return;
            }
        }
        if (panel.destroyed)
            return;
        const copy = panel.newChat(chat.forkFields(item, resumeAt));
        panel.store.save();
        panel.switchTo(copy);
    }

    /**
     * Fork from the user message `item`, and put the files back as that message's turn left them (Claude Code
     * restores them from its checkpoints). Asks first: it overwrites files, and the fork is made only if that worked.
     */
    async forkAndRewind(chat, item) {
        const panel = this._panel;
        await chat.ensureLoaded();
        if (panel.destroyed)
            return;
        if (chat.running) {
            panel.say('Claude is still working in this chat. Wait for it to finish (or stop it), then fork and rewind.');
            return;
        }
        let points;
        try {
            points = await chat.turnPoints(item);
        } catch (e) {
            panel.say(`Can't fork and rewind from this message: ${e.message}.`);
            return;
        }
        if (!points.next) {
            // The last message: the files are already as its turn left them.
            await this.fork(chat, item);
            panel.say('That was the last message, so your files already are as it left them: this is just a fork.');
            return;
        }
        const card = panel.sayActions('Fork here and put your files back as they were after Claude answered this ' +
            'message? Claude Code restores the files it created or edited with its edit tools since then (and ' +
            'removes the ones it created). Your own later changes to those files are overwritten, and changes ' +
            'made by commands Claude ran are not undone.', [
            {label: 'Fork and restore files', tooltip: 'Restore the files, then open the fork in a new chat.',
                run: async () => {
                    card.destroy();
                    if (chat.running) {
                        panel.say('Claude started working in this chat meanwhile. Nothing was changed.');
                        return;
                    }
                    try {
                        await panel.client.rewindFiles({workingDirectory: chat.cwd, sessionId: chat.sessionId, messageId: points.next});
                    } catch (e) {
                        panel.say(`Claude Code could not restore the files, so nothing was forked: ${e.message}` +
                            (/checkpoint/i.test(e.message) ? ' Claude Code keeps file checkpoints only for work done ' +
                                'after this feature was added here, or in the terminal or VS Code.' : ''));
                        return;
                    }
                    await this.fork(chat, item);
                    panel.say('Your files are back as they were after this answer, and this chat continues from there.');
                }},
            {label: 'Cancel', tooltip: 'Change nothing.', run: () => card.destroy()},
        ]);
    }

    /** Goes back to before the user message `item`, which returns to the box to change and send again. */
    async rewind(chat, item) {
        const panel = this._panel;
        if (chat.running) {
            panel.say('Claude is still working in this chat. Stop it first (or wait), then rewind.');
            return;
        }
        let points;
        try {
            points = await chat.turnPoints(item);
        } catch (e) {
            panel.say(`Can't rewind to this message: ${e.message}.`);
            return;
        }
        if (panel.destroyed || chat.running)
            return;
        const isActive = panel.active === chat;
        const removed = chat.items.slice(chat.items.indexOf(item));
        const edited = removed.some(i => i.kind === 'tool' && CHANGING_TOOLS.includes(i.name));
        const text = [item.text, (isActive ? panel.composer.text : chat.draft).trim()].filter(Boolean).join('\n\n');
        const attached = (item.attachments ?? []).length > 0;
        chat.rewindTo(item, points.before);
        chat.draft = text;
        if (isActive) {
            panel.showBody('chat');
            panel.composer.setText(text);
            panel.composer.focus();
        }
        panel.say('Rewound to before that message; it is in the box to change and send again.' +
            (attached ? ' Its attachments are not restored: attach them again.' : '') +
            (edited ? ' Files or commands from the removed part are not undone.' : '') +
            ' Claude Code still has the longer conversation (see "From Claude Code" in the chat list).');
        panel.store.save();
    }

    /** The share choices under `button`: the chat as Markdown on the clipboard (with or without what Claude ran) or a file. */
    shareMenu(chat, button) {
        menuUnder(button, [
            ['Copy for an AI (with commands and output)', () => this.share(chat, 'copy')],
            ['Copy the messages only', () => this.share(chat, 'messages')],
            ['Save as a Markdown file', () => this.share(chat, 'save')],
        ]);
    }

    /** Shares `chat`: `how` is 'copy', 'messages' or 'save' (see shareMenu). */
    async share(chat, how) {
        try {
            await chat.ensureLoaded(); // a chat opened from the list may still be in Claude Code's file
            if (chat.empty) {
                Main.notify('Claude Dock', 'This chat is empty, so there is nothing to share.');
                return;
            }
            const text = shareMarkdown(chat, {
                tools: how !== 'messages',
                folder: chat.noFolder ? null : this._panel.chatCwd(chat),
                model: modelLabel(chat.options?.model || chat.model),
                sessionId: chat.sessionId,
            });
            if (how === 'save') {
                const dir = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOWNLOAD) ?? GLib.get_home_dir();
                const path = GLib.build_filenamev([dir, shareFileName(chat)]);
                await writeText(path, text);
                Main.notify('Claude Dock', `Saved the chat to ${path.replace(GLib.get_home_dir(), '~')}`);
                return;
            }
            St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, text);
            Main.notify('Claude Dock', how === 'copy'
                ? 'Copied the chat as Markdown. Paste it into any AI to continue there.'
                : 'Copied the messages as Markdown.');
        } catch (e) {
            Main.notifyError('Claude Dock', `Could not share the chat: ${e.message}`);
        }
    }

    /**
     * Moves a chat (the one in view by default) to VS Code, in that chat's own folder and session. A chat
     * that is still working is interrupted first and waited for: while it runs it owns its session, and
     * resuming the session elsewhere would mix two writers. Interrupting loses nothing; Claude Code saves
     * what it has, and the resumed session knows where it stopped.
     */
    async openInVSCode(chat = this._panel.active) {
        const panel = this._panel;
        if (this._opening)
            return;
        const wasWorking = chat.running;
        // What goes in VS Code's message box: "continue" for a chat that was working,
        // otherwise the text typed for it and not sent, which moves along.
        const isActive = chat === panel.active;
        const typed = (isActive ? panel.composer.text : chat.draft).trim();
        this._opening = true;
        try {
            if (wasWorking) {
                chat.note('Interrupting Claude so this chat can move to VS Code…');
                chat.stop();
                await chat.whenIdle();
            }
            panel.host.release();
            if (chat.noFolder)
                GLib.mkdir_with_parents(CHAT_ONLY_DIR, 0o700);
            await openInVSCode({
                cwd: panel.chatCwd(chat),
                extraDirs: chat.extraDirs,
                sessionId: chat.sessionId,
                prompt: wasWorking ? CONTINUE_PROMPT : typed,
            });
            if (!wasWorking && typed) {
                if (isActive)
                    panel.composer.setText('');
                chat.draft = '';
            }
            if (!chat.empty)
                chat.note('Opened in VS Code. Work in one place at a time: this chat and VS Code share one session.');
        } catch (e) {
            Main.notifyError('Claude Dock', `Could not open VS Code: ${e.message}`);
        } finally {
            this._opening = false;
        }
    }

    /** Opens a folder in VS Code with a new Claude conversation there (the folder list's VS Code button). */
    async openFolderInVSCode(path) {
        if (this._opening)
            return;
        this._opening = true;
        try {
            this._panel.host.release();
            await openInVSCode({cwd: path});
        } catch (e) {
            Main.notifyError('Claude Dock', `Could not open VS Code: ${e.message}`);
        } finally {
            this._opening = false;
        }
    }
}
