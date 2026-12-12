// The / commands the popup handles itself (`runs: 'local'` in commands/catalog.js): Claude Code's print
// mode refuses them, or they are about the popup (its chats, folders and settings).
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import St from 'gi://St';

import {effortLabel, modeLabel, modelLabel} from '../../choices.js';
import {COMMANDS, memoryFiles, resolveFolder} from '../../commands/catalog.js';
import {COMMAND_VALUES} from '../../commands/completions.js';
import {formatContext, formatTokens} from '../format.js';

// Commands that take one of a list of values, and the chat option they set.
const OPTION_COMMANDS = {model: 'model', effort: 'effort', mode: 'permissionMode', permissions: 'permissionMode'};

/**
 * Runs `/name argument` in `panel` (a ChatPanel), for the chat in view. Returns a promise for the
 * commands that finish asynchronously.
 */
export function runLocalCommand(panel, name, argument) {
    const chat = panel.active;
    const cwd = panel.chatCwd();
    switch (name) {
    case 'clear':
    case 'new':
        panel.startChat();
        return;
    case 'resume':
        panel.showList(true);
        return;
    case 'settings':
        panel.openPreferences();
        return;
    case 'exit':
        panel.host.close();
        return;
    case 'reload':
        panel.host.close();
        return panel.reload();
    case 'stop':
        chat.stop();
        return;
    case 'quick':
        setQuickMode(panel, argument);
        return;
    case 'terminal':
        return panel.inTerminal(chat.sessionId ? ['--resume', chat.sessionId] : []);
    case 'setup':
        return panel.setup.run(argument);
    case 'copy':
        if (!chat.lastReply) {
            panel.say('There is no reply to copy yet.');
            return;
        }
        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, chat.lastReply);
        panel.say('Copied the last reply.');
        return;
    case 'export':
        return panel.actions.share(chat, 'copy');
    case 'rename':
        if (!argument) {
            panel.composer.openCommand('rename');
            return;
        }
        panel.rename(chat, argument);
        return;
    case 'vscode':
        return panel.actions.openInVSCode();
    case 'folder':
        if (argument === 'none') {
            panel.useNoFolder();
            return;
        }
        if (!argument)
            return panel.showFolders(true);
        return chooseFolder(panel, argument, cwd);
    case 'add-dir':
        if (!argument) {
            panel.composer.openCommand('add-dir');
            return;
        }
        return addDir(panel, chat, argument, cwd);
    case 'memory':
        return openMemory(panel, cwd);
    case 'status':
        panel.say(statusReport(panel, chat, cwd));
        return;
    case 'help':
        panel.say(['Commands (others come from Claude Code and your skills):',
            ...COMMANDS.map(c => `/${c.name}  ${c.description}`)].join('\n'));
        return;
    case 'mcp':
    case 'plugin':
    case 'plugins':
    case 'skills':
        panel.showManage(name === 'mcp' ? 'mcp' : name === 'skills' ? 'skills' : 'plugins');
        return;
    }

    // model, effort, mode and permissions take a value: without one, list the choices.
    if (!argument) {
        panel.composer.openCommand(name);
        return;
    }
    const stored = argument === 'default' ? '' : argument;
    const known = COMMAND_VALUES[name].some(([v]) => v === stored);
    // Any model ID is allowed, so newer models work before this list knows them.
    if (!known && name !== 'model') {
        panel.composer.openCommand(name); // not a valid choice: show the list again
        return;
    }
    panel.setOption(OPTION_COMMANDS[name] ?? name, stored);
}

// /quick [on|off]: without an argument it switches.
function setQuickMode(panel, argument) {
    const on = argument ? argument === 'on' : !panel.settings.get_boolean('quick-mode');
    panel.settings.set_boolean('quick-mode', on);
    panel.say(on
        ? 'Quick mode is on: messages go without tools, MCP servers and skills, so they use far ' +
          'fewer tokens. Claude can not read files or run commands; small text files you attach ' +
          'are sent inline.'
        : 'Quick mode is off: Claude can use its tools again.');
}

async function chooseFolder(panel, argument, cwd) {
    const dir = await resolveFolder(argument, cwd);
    if (!dir) {
        panel.say(`${argument} is not a folder.`);
        return;
    }
    panel.useFolder(dir);
    panel.say(`Claude works in ${dir}.`);
}

async function addDir(panel, chat, argument, cwd) {
    const dir = await resolveFolder(argument, cwd);
    if (!dir) {
        panel.say(`${argument} is not a folder.`);
        return;
    }
    if (!chat.extraDirs.includes(dir))
        chat.extraDirs.push(dir);
    panel.say(`Claude can now use ${dir} in this chat.`);
}

async function openMemory(panel, cwd) {
    const files = await memoryFiles(cwd);
    if (files.length === 0) {
        panel.say('There is no CLAUDE.md for this folder yet. Run /init to create one.');
        return;
    }
    for (const file of files)
        Gio.AppInfo.launch_default_for_uri(GLib.filename_to_uri(file, null), null);
    panel.host.release();
}

// /status: the chat's settings, folder, session and what it has used.
function statusReport(panel, chat, cwd) {
    return [
        `Model: ${modelLabel(panel.option('model') || chat.model) || 'Claude Code default'}`,
        `Effort: ${effortLabel(panel.option('effort'))}`,
        `Permission mode: ${modeLabel(panel.option('permissionMode'))}`,
        `Quick mode: ${panel.settings.get_boolean('quick-mode') ? 'on (no tools)' : 'off'}`,
        chat.noFolder ? 'Folder: none (a plain conversation without tools)' : `Folder: ${cwd}`,
        ...chat.extraDirs.map(dir => `Also allowed: ${dir}`),
        `Session: ${chat.sessionId ?? 'starts with the first message'}`,
        `Context: ${formatContext(chat.context) || 'no requests yet'}`,
        `Used in this chat: ${formatTokens(chat.totals.inputTokens)} tokens in ` +
            `(${formatTokens(chat.totals.cachedTokens)} from cache), ` +
            `${formatTokens(chat.totals.outputTokens)} out`,
        `At API list prices: $${chat.totals.costUSD.toFixed(4)} ` +
            '(on a subscription it counts against your plan limits instead)',
    ].join('\n');
}
