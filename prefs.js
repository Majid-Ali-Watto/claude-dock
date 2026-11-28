import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

// [stored value, label]. An empty value means "let Claude Code decide", using
// ~/.claude/settings.json like the terminal and VS Code do.
const MODELS = [
    ['', 'Claude Code default'],
    ['claude-opus-5-5', 'Opus 5.5'],
    ['claude-sonnet-5-5', 'Sonnet 5.5'],
    ['claude-haiku-5-5', 'Haiku 5.5'],
    ['claude-fable-5-2', 'Fable 5.2'],
];
const EFFORTS = [
    ['', 'Claude Code default'],
    ['low', 'Low'],
    ['medium', 'Medium'],
    ['high', 'High'],
    ['xhigh', 'Extra high'],
    ['max', 'Max'],
];
const PERMISSION_MODES = [
    ['auto', 'Auto: a safety check approves or blocks each action'],
    ['acceptEdits', 'Accept edits: file edits only, no commands'],
    ['manual', 'Manual: read-only, anything needing approval is blocked'],
    ['plan', 'Plan: read and plan only'],
];

export default class ClaudeQuickAskPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage();

        const modelGroup = new Adw.PreferencesGroup({
            title: 'Model',
            description: 'Requests go through the Claude Code CLI, signed in with the same account as ' +
                'Claude Code in the terminal and VS Code. "Claude Code default" follows ~/.claude/settings.json.',
        });
        modelGroup.add(comboRow(settings, 'model', 'Model', MODELS));
        modelGroup.add(comboRow(settings, 'effort', 'Effort', EFFORTS,
            'Higher is more thorough, but slower and uses more of your limits'));
        page.add(modelGroup);

        const agentGroup = new Adw.PreferencesGroup({
            title: 'Tasks',
            description: 'Claude can run commands such as git, gh and docker. ' +
                'The popup cannot answer permission prompts, so anything that would ask is blocked.',
        });
        agentGroup.add(comboRow(settings, 'permission-mode', 'Permission mode', PERMISSION_MODES));
        const folderRow = new Adw.EntryRow({title: 'Working folder (empty = home folder)'});
        settings.bind('working-directory', folderRow, 'text', Gio.SettingsBindFlags.DEFAULT);
        agentGroup.add(folderRow);
        page.add(agentGroup);

        window.add(page);
    }
}

/** A drop-down bound to a string setting. Keeps an unlisted saved value selectable. */
function comboRow(settings, key, title, choices, subtitle = '') {
    const current = settings.get_string(key);
    const options = choices.some(([value]) => value === current)
        ? choices : [...choices, [current, current]];
    const row = new Adw.ComboRow({
        title,
        subtitle,
        model: Gtk.StringList.new(options.map(([, label]) => label)),
        selected: options.findIndex(([value]) => value === current),
    });
    row.connect('notify::selected', () => {
        settings.set_string(key, options[row.selected][0]);
    });
    return row;
}
