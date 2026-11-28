import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {EFFORTS, MODELS, PERMISSION_MODES} from './lib/choices.js';

export default class ClaudeQuickAskPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage();

        const modelGroup = new Adw.PreferencesGroup({
            title: 'Model',
            description: 'Requests go through the Claude Code CLI, signed in with the same account as ' +
                'Claude Code in the terminal and VS Code. "Claude Code default" follows ~/.claude/settings.json.',
        });
        modelGroup.add(comboRow(settings, 'model', 'Model', MODELS, '',
            'The default for new chats. "Latest" picks the newest of that family; Fable is the most ' +
            'capable, Haiku the fastest. The model chip in the popup (or /model) changes it for one chat.'));
        modelGroup.add(comboRow(settings, 'effort', 'Effort', EFFORTS,
            'Higher is more thorough, but slower and uses more of your limits',
            'The default for new chats: how much Claude thinks before answering. The effort chip in the popup ' +
            '(or /effort) changes it for one chat.'));
        page.add(modelGroup);

        const agentGroup = new Adw.PreferencesGroup({
            title: 'Tasks',
            description: 'Claude can run commands such as git, gh and docker. ' +
                'When the permission mode doesn\'t allow an action, the popup asks you with Allow and Deny buttons.',
        });
        agentGroup.add(comboRow(settings, 'permission-mode', 'Permission mode', PERMISSION_MODES, '',
            'The default for new chats: what Claude may do without asking. "Ask first" is the safest; Auto lets ' +
            'Claude Code\'s safety check approve commands and edits for you. The mode chip in the popup ' +
            'changes it for one chat.'));
        const quickRow = new Adw.SwitchRow({
            title: 'Quick questions',
            subtitle: 'No tools, MCP servers or skills: about 15x smaller requests, but Claude ' +
                'cannot read files or run commands. Same as the Quick button in the popup.',
        });
        quickRow.tooltip_text = 'Good for quick questions that don\'t need your files. Turn it off when ' +
            'Claude should read code, run git or edit files.';
        settings.bind('quick-mode', quickRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        agentGroup.add(quickRow);
        const folderRow = new Adw.EntryRow({
            title: 'Working folder (empty = home folder)',
            tooltip_text: 'Where new chats run Claude Code: it reads files and runs commands there, @ suggests ' +
                'files from it, and its CLAUDE.md and .claude/settings.json apply. Use only folders you trust. ' +
                'The folder in the popup\'s header changes it for one chat.',
        });
        settings.bind('working-directory', folderRow, 'text', Gio.SettingsBindFlags.DEFAULT);
        agentGroup.add(folderRow);
        page.add(agentGroup);

        window.add(page);
    }
}

/** A drop-down bound to a string setting. Keeps an unlisted saved value selectable. */
function comboRow(settings, key, title, choices, subtitle = '', tooltip = '') {
    const current = settings.get_string(key);
    const options = choices.some(([value]) => value === current)
        ? choices : [...choices, [current, current]];
    const row = new Adw.ComboRow({
        title,
        subtitle,
        tooltip_text: tooltip || null,
        model: Gtk.StringList.new(options.map(([, label]) => label)),
        selected: options.findIndex(([value]) => value === current),
    });
    row.connect('notify::selected', () => {
        settings.set_string(key, options[row.selected][0]);
    });
    return row;
}
