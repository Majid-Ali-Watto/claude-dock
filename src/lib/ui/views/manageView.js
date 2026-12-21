// MCP servers, plugins, skills and agents, in place of the conversation (/mcp, /plugin,
// /skills, /agents or the header's puzzle button): what the Claude Code extension for VS
// Code lets you manage, so nobody has to leave the popup; also, read only, its memory
// files, hooks and running sessions. The work is done by Claude Code's own commands
// (lib/claude/manage.js); this file is the screens.
//
// Each screen says in plain words what the thing is, keeps the "add" form out of
// the way until asked for, shows each item as a card with a status dot, and asks
// before anything is removed.
import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import GLib from 'gi://GLib';

import {
    agentsDir, createAgent, createSkill, listAgentsIn, listAvailablePlugins, listHooks, listMcp, listPlugins, listRunning,
    listSkillsIn, mcpAddArgs, outcome, runClaude, searchPlugins, skillsDir,
} from '../../claude/manage.js';
import {configDir} from '../../claude/sessions.js';
import {memoryFiles} from '../../commands/catalog.js';
import {formatAgo} from '../format.js';
import {setTooltip} from '../widgets/tooltip.js';
import {ChipRow, chipButton, wrappedLabel} from '../widgets/widgets.js';

const TABS = [
    ['mcp', 'MCP', 'MCP servers: the outside tools and data Claude Code can use (add, check, remove).'],
    ['plugins', 'Plugins', 'Plugins: bundles of commands, agents and skills from marketplaces (find, install, turn on or off).'],
    ['skills', 'Skills', 'Skills: instructions Claude Code loads when a task needs them (see and create your own).'],
    ['agents', 'Agents', 'Subagents: helpers with their own instructions that Claude can hand a task to (see and create your own).'],
    ['memory', 'Memory', 'Memory: the CLAUDE.md files Claude Code reads in this folder (open them to read or edit).'],
    ['hooks', 'Hooks', 'Hooks: commands Claude Code runs by itself at certain moments in this folder (see what runs).'],
    ['running', 'Running', 'Running: Claude Code sessions working now in terminals or in the background.'],
];
const INTRO = {
    mcp: 'MCP servers give Claude extra tools and data, such as your docs, GitHub or a browser. ' +
        'Add one here and Claude Code uses it everywhere: this popup, the terminal and VS Code.',
    plugins: 'Plugins add skills, commands and tools made by others. Search by name or topic, and install with one click.',
    skills: 'Skills teach Claude how you like things done. Claude uses one by itself when it fits, ' +
        'or you can run it by typing / and its name.',
    agents: 'Subagents are helpers Claude can give part of a task to, such as a reviewer or a test runner. Each works ' +
        'in a context of its own and reports back, so your conversation stays short.',
    memory: 'Claude Code reads these CLAUDE.md files at the start of every conversation in this folder: your own ' +
        'for every project, then each folder\'s from the top down. Keep them short; every line costs tokens.',
    hooks: 'Hooks run commands by themselves when Claude starts, uses a tool or finishes. These are the ones in your ' +
        'settings and this folder\'s (plugins can add more). Read them before working in a folder you don\'t know.',
    running: 'Claude Code sessions running now on this computer, in a terminal or in the background. ' +
        'This list only shows them: talk to one where it runs, or in the agent view.',
};
// Servers worth trying first. They only fill in the form; nothing is added until you press Add.
const MCP_SUGGESTIONS = [
    ['Context7 (library docs)', 'context7', 'https://mcp.context7.com/mcp'],
    ['Sentry (errors)', 'sentry', 'https://mcp.sentry.dev/mcp'],
    ['Playwright (browser)', 'playwright', 'npx @playwright/mcp@latest'],
];
const MCP_STATUS = {
    connected: ['ok', 'Connected'],
    'needs-auth': ['warn', 'Needs sign-in'],
    pending: ['warn', 'Waiting for your approval in Claude Code'],
    failed: ['bad', 'Not working: it could not connect'],
    unknown: ['off', 'Status unknown'],
};
const MAX_SUBTITLE = 120;

// Text that would be read as an option by the commands it is passed to.
const looksLikeOption = text => text.startsWith('-');

const short = text => (text.length > MAX_SUBTITLE ? `${text.slice(0, MAX_SUBTITLE)}…` : text);

export class ManageView {
    /**
     * `getArgv()` resolves to the Claude command, `getCwd()` is the active chat's folder, `getSkillNames()`
     * the skills Claude Code reported (plugin skills among them), `openTerminal(argv)` runs Claude in a
     * terminal and `openFile(path)` opens a file in the default app.
     */
    constructor({getArgv, getCwd, getSkillNames, openTerminal, openFile}) {
        this._getArgv = getArgv;
        this._getCwd = getCwd;
        this._getSkillNames = getSkillNames;
        this._openTerminal = openTerminal;
        this._openFile = openFile;
        this._tab = 'mcp';
        this._scope = 'user'; // for adding an MCP server or a skill: 'user' or 'project'
        this._available = null; // the plugin catalog, once loaded
        this._installed = new Set(); // ids of the installed plugins, as last listed
        this._busy = false; // a change is running: buttons wait
        this._token = 0; // changes with each screen, so a slow answer for an old one is dropped

        this.actor = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'qa-manage', x_expand: true, y_expand: true});
        // Scrolls sideways if the tabs don't fit.
        const tabs = new ChipRow();
        tabs.actor.add_style_class_name('qa-manage-tabs');
        this._tabButtons = new Map();
        for (const [id, label, tooltip] of TABS) {
            const button = chipButton(label, () => this.show(id), tooltip);
            button.label = label;
            this._tabButtons.set(id, button);
        }
        tabs.set([...this._tabButtons.values()]);
        this._intro = wrappedLabel('', 'qa-manage-intro');
        this._top = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'qa-manage-top', x_expand: true});
        this._form = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'qa-card qa-form', x_expand: true});
        this._status = wrappedLabel('', 'qa-manage-status');
        this._list = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'qa-manage-list', x_expand: true});
        const scroll = new St.ScrollView({
            style_class: 'qa-scroll', hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC,
            x_expand: true, y_expand: true,
        });
        scroll.set_child(this._list);
        for (const child of [tabs.actor, this._intro, this._top, this._form, this._status, scroll])
            this.actor.add_child(child);
    }

    /** Shows `tab` (an id from TABS) and loads it. */
    show(tab = this._tab) {
        this._tab = tab;
        const token = ++this._token;
        for (const [id, button] of this._tabButtons) {
            if (id === tab)
                button.add_style_pseudo_class('checked');
            else
                button.remove_style_pseudo_class('checked');
        }
        this._intro.text = INTRO[tab];
        this._top.destroy_all_children();
        this._form.destroy_all_children();
        this._form.hide();
        this._list.destroy_all_children();
        this._setStatus('');
        ({
            mcp: () => this._showMcp(token), plugins: () => this._showPlugins(token), skills: () => this._showSkills(token),
            agents: () => this._showAgents(token), memory: () => this._showMemory(token), hooks: () => this._showHooks(token),
            running: () => this._showRunning(token),
        })[tab]();
    }

    // Building blocks

    // A line under the tabs: `kind` ('working', 'error' or '') picks its colour.
    _setStatus(text, kind = '') {
        this._status.text = text;
        this._status.visible = text !== '';
        this._status.style_class = `qa-manage-status ${kind ? `qa-manage-${kind}` : ''}`;
    }

    // A labelled text box in the add form.
    // Enter in the last one submits (`onActivate`); in the others it moves on. Escape closes the form.
    _field(label, hint, tooltip, onActivate = null) {
        this._form.add_child(new St.Label({text: label, style_class: 'qa-field-label'}));
        const entry = new St.Entry({hint_text: hint, style_class: 'qa-search', can_focus: true, x_expand: true});
        setTooltip(entry, tooltip);
        entry.clutter_text.connect('activate', () => {
            if (onActivate) {
                onActivate();
                return;
            }
            const entries = this._formEntries();
            entries[entries.indexOf(entry) + 1]?.grab_key_focus();
        });
        // Not the popup's own Escape, which would close it and lose what is typed.
        entry.clutter_text.connect('key-press-event', (_actor, event) => {
            if (event.get_key_symbol() !== Clutter.KEY_Escape)
                return Clutter.EVENT_PROPAGATE;
            this._form.hide();
            return Clutter.EVENT_STOP;
        });
        this._form.add_child(entry);
        return entry;
    }

    _formEntries() {
        return this._form.get_children().filter(child => child instanceof St.Entry);
    }

    // A row of chips in the add form.
    _chipRow(...children) {
        const row = new St.BoxLayout({style_class: 'qa-manage-row', x_expand: true});
        for (const child of children)
            row.add_child(child);
        this._form.add_child(row);
        return row;
    }

    _button(label, run, tooltip, extraClass = '') {
        const button = chipButton(label, () => {
            if (!this._busy)
                run();
        }, tooltip);
        button.label = label;
        if (extraClass)
            button.add_style_class_name(extraClass);
        return button;
    }

    // The button at the top that opens or closes the add form (`build` fills the form the first time).
    _addToggle(label, build) {
        let built = false;
        const row = new St.BoxLayout({style_class: 'qa-manage-row', x_expand: true});
        row.add_child(this._button(label, () => {
            if (!built) {
                build();
                built = true;
            }
            this._form.visible = !this._form.visible;
            if (this._form.visible)
                this._formEntries()[0]?.grab_key_focus();
        }, 'Opens a short form. Nothing is added until you press the button in it.', 'qa-primary'));
        this._top.add_child(row);
    }

    // Two chips to choose where something is saved: for every project, or only for this folder.
    _scopeChips(tooltipUser, tooltipProject) {
        const row = new St.BoxLayout({style_class: 'qa-manage-row qa-scope'});
        const chips = {};
        const sync = () => {
            for (const [scope, chip] of Object.entries(chips)) {
                if (scope === this._scope)
                    chip.add_style_pseudo_class('checked');
                else
                    chip.remove_style_pseudo_class('checked');
            }
        };
        for (const [scope, label, tooltip] of [['user', 'All my projects', tooltipUser], ['project', 'This folder only', tooltipProject]]) {
            chips[scope] = this._button(label, () => {
                this._scope = scope;
                sync();
            }, tooltip);
            row.add_child(chips[scope]);
        }
        sync();
        return row;
    }

    // One item: a status dot (`dot` is ok, warn, bad or off, or null for none), a title, a smaller line
    // under it and buttons. A button with `confirm` asks that question first.
    _card({dot = null, title, subtitle = '', actions = [], tooltip = ''}) {
        const card = new St.BoxLayout({style_class: 'qa-card', x_expand: true});
        if (dot)
            card.add_child(new St.Widget({style_class: `qa-dot qa-dot-${dot}`, y_align: Clutter.ActorAlign.CENTER}));
        const text = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'qa-card-text', x_expand: true,
            y_align: Clutter.ActorAlign.CENTER});
        const name = new St.Label({text: title, style_class: 'qa-card-title'});
        name.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        text.add_child(name);
        if (subtitle) {
            const detail = new St.Label({text: short(subtitle), style_class: 'qa-card-subtitle'});
            detail.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            text.add_child(detail);
        }
        setTooltip(text, tooltip || (subtitle ? `${title}\n${subtitle}` : title));
        card.add_child(text);
        const buttons = new St.BoxLayout({style_class: 'qa-manage-row', y_align: Clutter.ActorAlign.CENTER});
        const showButtons = () => {
            buttons.destroy_all_children();
            for (const action of actions)
                buttons.add_child(this._button(action.label, () => (action.confirm ? ask(action) : action.run()), action.tooltip));
        };
        const ask = action => {
            buttons.destroy_all_children();
            buttons.add_child(new St.Label({text: action.confirm, style_class: 'qa-card-subtitle', y_align: Clutter.ActorAlign.CENTER}));
            buttons.add_child(this._button(action.label, action.run, 'Yes, go ahead.', 'qa-primary'));
            buttons.add_child(this._button('Cancel', showButtons, 'Keep it.'));
        };
        showButtons();
        card.add_child(buttons);
        this._list.add_child(card);
        return buttons;
    }

    _heading(text) {
        this._list.add_child(new St.Label({text, style_class: 'qa-manage-heading'}));
    }

    // Nothing to list: say why and what to do.
    _empty(text) {
        this._list.add_child(wrappedLabel(text, 'qa-empty'));
    }

    // Runs a change to Claude Code's setup with a progress line, then shows how it went above the refreshed list.
    // A failed change keeps an open form as it was, so what was typed in it can be corrected.
    async _change(working, task) {
        this._busy = true;
        const dimmed = [this._list, this._top, this._form];
        dimmed.forEach(actor => (actor.opacity = 120)); // its buttons do nothing meanwhile
        this._setStatus(working, 'working');
        let message;
        let failed = false;
        try {
            message = await task();
        } catch (e) {
            message = e.message;
            failed = true;
        }
        this._busy = false;
        dimmed.forEach(actor => (actor.opacity = 255));
        if (!failed || !this._form.visible)
            this.show();
        this._setStatus(message, failed ? 'error' : '');
    }

    // Runs `claude <args>` as a change; the screen then shows `done`, or the command's last line of output.
    _claude(working, args, done) {
        return this._change(working, async () => {
            const result = await runClaude(await this._getArgv(), args, {cwd: this._getCwd()});
            if (!result.ok)
                throw new Error(outcome(result, 'Claude Code reported an error'));
            return done ?? outcome(result, 'Done.');
        });
    }

    // MCP servers

    _showMcp(token) {
        this._addToggle('+ Add a server', () => {
            const name = this._field('Name', 'for example: docs', 'A short name for the server. Claude sees it in its list of tools.');
            const target = this._field('Link or command', 'https://… or npx -y some-server',
                'A link adds a server that runs elsewhere. A command starts one on this computer, such as ' +
                '"npx -y @modelcontextprotocol/server-filesystem /path". It only runs when Claude needs it.', () => add());
            const add = () => {
                const [serverName, command] = [name.get_text().trim(), target.get_text().trim()];
                if (!serverName || !command) {
                    this._setStatus('Fill in the name and the link or command.', 'error');
                    return;
                }
                if (looksLikeOption(command)) {
                    this._setStatus('A command or link can\'t start with "-".', 'error');
                    return;
                }
                let args;
                try {
                    args = mcpAddArgs({name: serverName, target: command, scope: this._scope});
                } catch (e) {
                    this._setStatus(e.message, 'error');
                    return;
                }
                this._claude(`Adding ${serverName}…`, args, `Added ${serverName}. If it needs you to sign in, it says so below.`);
            };
            this._form.add_child(new St.Label({text: 'Not sure? Try one:', style_class: 'qa-field-label'}));
            this._chipRow(...MCP_SUGGESTIONS.map(([label, serverName, command]) => this._button(label, () => {
                name.set_text(serverName);
                target.set_text(command);
            }, `Fills in the form for ${serverName}. Review it, then press Add.`)));
            this._form.add_child(new St.Label({text: 'Available to', style_class: 'qa-field-label'}));
            this._chipRow(this._scopeChips('Saved in your Claude Code settings: every project can use it.',
                'Saved in this folder\'s .mcp.json, which its team can share.'));
            this._chipRow(this._button('Add server', add, 'Adds the server to Claude Code.', 'qa-primary'));
        });
        this._load(token, 'Checking your servers…', async () => listMcp(await this._getArgv(), this._getCwd()), servers => {
            if (servers.length === 0) {
                this._empty('No MCP servers yet. Press “+ Add a server” to connect one.');
                return;
            }
            const attention = servers.filter(s => s.status !== 'connected');
            this._heading(attention.length === 0
                ? `${servers.length} connected`
                : `${servers.length} servers · ${attention.length} need${attention.length === 1 ? 's' : ''} attention`);
            for (const server of [...attention, ...servers.filter(s => s.status === 'connected')]) {
                const [dot, say] = MCP_STATUS[server.status];
                const managed = server.name.startsWith('claude.ai ');
                const actions = [];
                if (server.status === 'needs-auth') {
                    actions.push({label: 'Sign in', tooltip: 'Opens a terminal where you sign in to this server (usually in your browser).',
                        run: () => this._openTerminal(['mcp', 'login', server.name]).catch(e => this._setStatus(e.message, 'error'))});
                }
                if (!managed) {
                    actions.push({label: 'Remove', tooltip: 'Stops Claude Code from using this server.',
                        confirm: `Remove ${server.name}?`,
                        run: () => this._claude(`Removing ${server.name}…`, ['mcp', 'remove', server.name], `Removed ${server.name}.`)});
                }
                this._card({dot, title: server.name, subtitle: `${say} · ${server.target}`, actions,
                    tooltip: `${server.name}\n${say}\n${server.target}${managed ? '\nManaged in your claude.ai account (Settings → Connectors).' : ''}`});
            }
        });
    }

    // Plugins

    _showPlugins(token) {
        const search = new St.Entry({
            hint_text: 'Search plugins (try: github, python, testing) and press Enter', style_class: 'qa-search',
            can_focus: true, x_expand: true,
        });
        setTooltip(search, 'Searches the plugins your marketplaces offer, by name and description.');
        search.clutter_text.connect('activate', () => this._searchPlugins(search.get_text().trim()));
        this._top.add_child(search);
        this._addToggle('+ Add a marketplace', () => {
            const source = this._field('Marketplace', 'owner/repo or a link',
                'A marketplace is a catalog of plugins, for example anthropics/claude-plugins-official.', () => add());
            const add = () => {
                const value = source.get_text().trim();
                if (!value || looksLikeOption(value)) {
                    this._setStatus(value ? 'A marketplace can\'t start with "-".'
                        : 'Type a marketplace, such as anthropics/claude-plugins-official.', 'error');
                    return;
                }
                this._available = null;
                this._claude('Adding the marketplace…', ['plugin', 'marketplace', 'add', value],
                    'Marketplace added. Search above to find its plugins.');
            };
            this._chipRow(this._button('Add marketplace', add, 'Adds the catalog so its plugins can be searched.', 'qa-primary'));
        });
        this._load(token, 'Loading your plugins…', async () => listPlugins(await this._getArgv()), installed => {
            this._installed = new Set(installed.map(p => p.id));
            const builtin = installed.filter(p => p.id.endsWith('@builtin'));
            const own = installed.filter(p => !p.id.endsWith('@builtin'));
            if (own.length === 0)
                this._empty('No plugins installed yet. Search above to find some.');
            else
                this._heading('Installed');
            for (const plugin of own) {
                const [name, source] = plugin.id.split('@');
                const editable = ['user', 'project', 'local'].includes(plugin.scope);
                const actions = !editable ? [] : [
                    {label: plugin.enabled ? 'Turn off' : 'Turn on',
                        tooltip: plugin.enabled ? 'Keeps the plugin but stops Claude from using it.' : 'Lets Claude use the plugin again.',
                        run: () => this._claude(`${plugin.enabled ? 'Turning off' : 'Turning on'} ${name}…`,
                            ['plugin', plugin.enabled ? 'disable' : 'enable', '--scope', plugin.scope, plugin.id],
                            `${name} is ${plugin.enabled ? 'off' : 'on'}.`)},
                    {label: 'Uninstall', tooltip: 'Removes the plugin. You can install it again later.',
                        confirm: `Uninstall ${name}?`,
                        run: () => this._claude(`Removing ${name}…`, ['plugin', 'uninstall', '--scope', plugin.scope, plugin.id],
                            `Uninstalled ${name}.`)},
                ];
                this._card({dot: plugin.enabled ? 'ok' : 'off', title: name,
                    subtitle: `${plugin.enabled ? 'On' : 'Turned off'}${source ? ` · from ${source}` : ''}`, actions});
            }
            if (builtin.length > 0) {
                this._heading('Built into Claude Code');
                for (const plugin of builtin) {
                    this._card({dot: plugin.enabled ? 'ok' : 'off', title: plugin.id.split('@')[0].replace(/^cc-plugin-/, ''),
                        subtitle: 'Part of Claude Code; nothing to do here'});
                }
            }
        });
    }

    async _searchPlugins(query) {
        if (!query) {
            this.show('plugins');
            return;
        }
        const token = ++this._token;
        this._list.destroy_all_children();
        try {
            if (!this._available) {
                this._setStatus('Loading the plugin catalog (a few seconds the first time)…', 'working');
                this._available = await listAvailablePlugins(await this._getArgv());
            }
        } catch (e) {
            if (token === this._token)
                this._setStatus(e.message, 'error');
            return;
        }
        if (token !== this._token)
            return;
        this._setStatus('');
        // An id comes from a marketplace (anyone's), and goes to the CLI as an argument: no options.
        const found = searchPlugins(this._available, query).filter(p => !looksLikeOption(p.pluginId));
        this._heading(found.length === 0 ? `Nothing found for “${query}”` : `Results for “${query}”`);
        if (found.length === 0)
            this._empty('Try a shorter or different word, such as the language or tool you use.');
        for (const plugin of found) {
            const have = this._installed.has(plugin.pluginId);
            const buttons = this._card({title: plugin.name, subtitle: plugin.description ?? '',
                tooltip: `${plugin.name}\n${plugin.description ?? ''}`,
                actions: have ? [] : [{
                    label: 'Install', tooltip: `Install ${plugin.name} for all your projects.`,
                    run: () => this._claude(`Installing ${plugin.name}…`, ['plugin', 'install', plugin.pluginId],
                        `Installed ${plugin.name}. Start a new chat to use it.`),
                }]});
            if (have)
                buttons.add_child(new St.Label({text: 'Installed', style_class: 'qa-card-subtitle'}));
        }
    }

    // Skills

    // The "+ New …" form of skills and agents: a name, when Claude should use it, and where it is saved.
    // `create({name, description, scope, cwd})` writes the file and resolves to its path, which then opens.
    _newFileForm({kind, nameHint, nameTooltip, whenHint, folder, create}) {
        this._addToggle(`+ New ${kind}`, () => {
            const name = this._field('Name', nameHint, nameTooltip);
            const description = this._field('When should Claude use it?', whenHint,
                `Claude reads this to decide when the ${kind} applies, so be specific.`, () => submit());
            const submit = async () => {
                const fileName = name.get_text().trim();
                if (!fileName) {
                    this._setStatus(`Give the ${kind} a name.`, 'error');
                    return;
                }
                try {
                    const path = await create({
                        name: fileName, description: description.get_text().trim() || `Describe when to use this ${kind}.`,
                        scope: this._scope, cwd: this._getCwd(),
                    });
                    this._openFile(path);
                    this.show();
                    this._setStatus(`Created ${fileName}. Its file just opened: write what Claude should do, then save.`);
                } catch (e) {
                    this._setStatus(e.message, 'error');
                }
            };
            this._form.add_child(new St.Label({text: 'Available to', style_class: 'qa-field-label'}));
            this._chipRow(this._scopeChips(`Saved in ${GLib.build_filenamev([configDir(), folder])}: every project can use it.`,
                `Saved in this folder's .claude/${folder}, which its team can share.`));
            this._chipRow(this._button(`Create ${kind}`, submit, `Creates the ${kind} and opens its file for you to write.`,
                'qa-primary'));
        });
    }

    _showSkills(token) {
        this._newFileForm({kind: 'skill', nameHint: 'for example: commit-helper',
            nameTooltip: 'Lowercase letters, digits and dashes. You run it with /name.',
            whenHint: 'for example: when I ask for a commit message', folder: 'skills', create: createSkill});
        this._load(token, 'Loading your skills…', async () => {
            const cwd = this._getCwd();
            return {
                personal: await listSkillsIn(skillsDir('user', cwd)),
                project: await listSkillsIn(skillsDir('project', cwd)),
            };
        }, ({personal, project}) => {
            const edit = skill => [{label: 'Edit', tooltip: 'Opens this skill\'s SKILL.md to read or change it.',
                run: () => this._openFile(skill.path)}];
            const own = new Set([...personal, ...project].map(s => s.name));
            const fromPlugins = this._getSkillNames().filter(s => !own.has(s));
            if (personal.length > 0) {
                this._heading('Yours, for all projects');
                personal.forEach(s => this._card({title: s.name, subtitle: s.description, actions: edit(s)}));
            }
            if (project.length > 0) {
                this._heading('In this folder');
                project.forEach(s => this._card({title: s.name, subtitle: s.description, actions: edit(s)}));
            }
            if (fromPlugins.length > 0) {
                this._heading('From plugins and Claude Code');
                fromPlugins.forEach(s => this._card({title: s, subtitle: `Run it by typing /${s}`}));
            }
            if (personal.length + project.length + fromPlugins.length === 0)
                this._empty('No skills yet. Press “+ New skill” to write one, or install a plugin that has some.');
        });
    }

    // Agents

    _showAgents(token) {
        this._newFileForm({kind: 'agent', nameHint: 'for example: test-runner',
            nameTooltip: 'Lowercase letters, digits and dashes. Ask for it by name ("use the test-runner agent").',
            whenHint: 'for example: after code changes, to run the tests and report failures', folder: 'agents',
            create: createAgent});
        this._load(token, 'Loading your agents…', async () => {
            const cwd = this._getCwd();
            return {personal: await listAgentsIn(agentsDir('user', cwd)), project: await listAgentsIn(agentsDir('project', cwd))};
        }, ({personal, project}) => {
            const edit = agent => [{label: 'Edit', tooltip: 'Opens this agent\'s file to read or change it.',
                run: () => this._openFile(agent.path)}];
            for (const [heading, agents] of [['Yours, for all projects', personal], ['In this folder', project]]) {
                if (agents.length === 0)
                    continue;
                this._heading(heading);
                agents.forEach(a => this._card({title: a.name, subtitle: a.description, actions: edit(a)}));
            }
            if (personal.length + project.length === 0)
                this._empty('No agents of your own yet. Press “+ New agent” to write one; plugins can add some too.');
        });
    }

    // Memory

    _showMemory(token) {
        const cwd = this._getCwd();
        const userFile = GLib.build_filenamev([configDir(), 'CLAUDE.md']);
        this._load(token, 'Looking for CLAUDE.md files…', () => memoryFiles(cwd), files => {
            if (files.length === 0) {
                this._empty('No CLAUDE.md here yet. Type /init in a chat in this folder and Claude writes one from the code.');
                return;
            }
            for (const path of files) {
                const dir = GLib.path_get_dirname(path).replace(/\/\.claude$/, '');
                const title = path === userFile ? 'Yours, for all projects'
                    : dir === cwd ? `This folder${path.endsWith('.local.md') ? ', only you' : ''}` : `Folder above: ${dir}`;
                this._card({title, subtitle: path, actions: [{label: 'Open', tooltip: 'Opens the file to read or edit it.',
                    run: () => this._openFile(path)}]});
            }
        });
    }

    // Hooks

    _showHooks(token) {
        this._load(token, 'Reading your settings…', () => listHooks(this._getCwd()), hooks => {
            if (hooks.length === 0) {
                this._empty('No hooks in your settings or this folder\'s. Type /hooks to add one (it opens a terminal).');
                return;
            }
            this._heading(`${hooks.length} hook${hooks.length === 1 ? '' : 's'} · to change them, type /hooks`);
            for (const hook of hooks) {
                // The whole command is in the tooltip: nobody should judge a command they can only see part of.
                this._card({dot: 'warn', title: `${hook.event}${hook.matcher ? ` · ${hook.matcher}` : ''}`,
                    subtitle: `${hook.source}: ${hook.command}`,
                    tooltip: `${hook.event}${hook.matcher ? ` (when: ${hook.matcher})` : ''}\n${hook.type}: ${hook.command}\n` +
                        `In ${hook.path}`,
                    actions: [{label: 'Open', tooltip: 'Opens the settings file it is in.', run: () => this._openFile(hook.path)}]});
            }
        });
    }

    // Running sessions

    _showRunning(token) {
        const row = new St.BoxLayout({style_class: 'qa-manage-row', x_expand: true});
        row.add_child(this._button('Open the agent view', () => this._openTerminal(['agents'])
            .catch(e => this._setStatus(e.message, 'error')),
        'Opens Claude Code\'s agent view in a terminal: talk to background sessions, start or stop them.'));
        row.add_child(this._button('Refresh', () => this.show('running'), 'Lists them again.'));
        this._top.add_child(row);
        this._load(token, 'Looking for running sessions…', async () => listRunning(await this._getArgv()), sessions => {
            if (sessions.length === 0) {
                this._empty('No Claude Code session is running in a terminal or in the background right now.');
                return;
            }
            for (const s of sessions) {
                const busy = s.status === 'busy';
                const title = s.name || GLib.path_get_basename(s.cwd);
                const subtitle = `${busy ? 'Working' : s.status || 'Waiting'} · ${s.kind || 'session'}` +
                    `${s.startedAt ? ` · started ${formatAgo(s.startedAt)}` : ''} · ${s.cwd}`;
                this._card({dot: busy ? 'ok' : 'off', title, subtitle,
                    tooltip: `${title}\n${subtitle}${s.sessionId ? `\nSession ${s.sessionId}` : ''}`});
            }
        });
    }

    // Loads a screen's list, then shows it unless another screen was opened meanwhile.
    async _load(token, loading, load, render) {
        this._empty(loading);
        let data;
        try {
            data = await load();
        } catch (e) {
            if (token === this._token) {
                this._list.destroy_all_children();
                this._setStatus(e.message, 'error');
            }
            return;
        }
        if (token !== this._token)
            return;
        this._list.destroy_all_children();
        render(data);
    }
}
