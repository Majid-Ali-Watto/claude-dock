import Adw from 'gi://Adw';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {EFFORTS, MODELS, PERMISSION_MODES} from './lib/choices.js';

export default class ClaudeDockPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage();

        const cliGroup = new Adw.PreferencesGroup({
            title: 'Claude Code',
            description: 'The extension runs the Claude Code CLI. It finds `claude` on its own (PATH, the usual ' +
                'install folders for the native installer, npm, nvm, Homebrew, … and your shell\'s PATH). ' +
                'Type /setup in the popup to check the installation or install it.',
        });
        const commandRow = new Adw.EntryRow({
            title: 'Claude command (empty = find it automatically)',
            tooltip_text: 'Use when Claude Code is somewhere the search doesn\'t look, or runs through a wrapper: ' +
                'a path such as /opt/tools/claude, or a command such as `distrobox enter dev -- claude`. ' +
                'It is run as written, followed by the extension\'s arguments.',
        });
        settings.bind('claude-command', commandRow, 'text', Gio.SettingsBindFlags.DEFAULT);
        cliGroup.add(commandRow);
        page.add(cliGroup);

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
        // A folder that isn't there is marked at once, not found out at the next message. (This is the
        // preferences process, so a quick look at the disk is fine here.)
        const checkFolder = () => {
            const text = folderRow.text.trim();
            const path = text === '~' || text.startsWith('~/') ? GLib.get_home_dir() + text.slice(1) : text;
            if (text && !GLib.file_test(GLib.canonicalize_filename(path, GLib.get_home_dir()), GLib.FileTest.IS_DIR))
                folderRow.add_css_class('error');
            else
                folderRow.remove_css_class('error');
        };
        folderRow.connect('notify::text', checkFolder);
        checkFolder();
        agentGroup.add(folderRow);
        page.add(agentGroup);

        page.add(this._extensionGroup(settings));
        window.add(page);
    }

    // Turning the extension off and on, and reloading its code after edits.
    _extensionGroup(settings) {
        const shell = new Gio.Settings({schema_id: 'org.gnome.shell'});
        const group = new Adw.PreferencesGroup({
            title: 'Extension',
            description: 'Turn Claude Dock off and on, or load its code again after editing it.',
        });

        // On means: listed as enabled, not listed as disabled, and user extensions not switched off.
        const isOn = () => shell.get_strv('enabled-extensions').includes(this.uuid) &&
            !shell.get_strv('disabled-extensions').includes(this.uuid) &&
            !shell.get_boolean('disable-user-extensions');
        const onRow = new Adw.SwitchRow({
            title: 'Extension enabled',
            subtitle: 'Off removes the panel button and the shortcuts and stops running chats (they can be ' +
                'resumed). Your chats and settings are kept.',
            tooltip_text: 'The same as the switch in the Extensions app, or `gnome-extensions enable|disable`.',
            active: isOn(),
        });
        const reloadRow = new Adw.ActionRow({
            title: 'Reload the code',
            subtitle: 'Loads the extension\'s files again without logging out (also /reload in the popup, ' +
                'or `make reload`). Running chats are stopped. Changes to the settings schema and ' +
                'metadata.json still need the extension turned off and on, or a new login.',
            tooltip_text: 'For development: after editing the extension\'s files, this makes the running ' +
                'Shell use them. It does nothing while the extension is off.',
        });
        const reloadButton = new Gtk.Button({label: 'Reload now', valign: Gtk.Align.CENTER});
        reloadButton.connect('clicked', () => settings.set_uint('reload-request', settings.get_uint('reload-request') + 1));
        reloadRow.add_suffix(reloadButton);
        reloadRow.activatable_widget = reloadButton;

        let changing = false;
        const refresh = () => {
            changing = true;
            onRow.active = isOn();
            changing = false;
            reloadRow.sensitive = onRow.active;
        };
        onRow.connect('notify::active', () => {
            if (changing)
                return;
            // gnome-extensions asks the Shell, which updates enabled-extensions (and so this switch).
            try {
                Gio.Subprocess.new(['gnome-extensions', onRow.active ? 'enable' : 'disable', this.uuid],
                    Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE);
            } catch (e) {
                console.error(`Could not run gnome-extensions: ${e.message}`);
                refresh();
            }
            reloadRow.sensitive = onRow.active;
        });
        for (const key of ['enabled-extensions', 'disabled-extensions', 'disable-user-extensions'])
            shell.connect(`changed::${key}`, refresh);
        reloadRow.sensitive = onRow.active;
        group.add(onRow);
        group.add(reloadRow);
        return group;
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
