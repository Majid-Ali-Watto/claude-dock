// /setup and the sign-in card: what Claude Dock needs (Claude Code, a sign-in, optional programs), told in
// the chat in view with a button for each thing to do about it. The installer and sign-in run in a
// terminal, and only when the user clicks.
import GLib from 'gi://GLib';

import {API_KEY_HELP, AUTH_METHODS, INSTALL_ARGV, checkSetup, describeSetup, needsAttention} from '../../claude/setup.js';
import {findTerminal, findVSCode, openInTerminal} from '../../commands/catalog.js';

export class SetupAssistant {
    /** `panel` is the ChatPanel whose chat in view gets the report. */
    constructor(panel) {
        this._panel = panel;
        this._checked = false;
    }

    /** Once per session (the popup's first showing): says so up front if Claude Code is missing or signed out. */
    checkOnce() {
        if (this._checked)
            return;
        this._checked = true;
        this.check({onlyProblems: true});
    }

    /** /setup: the report, or with "install" Claude Code's installer in a terminal. */
    async run(argument) {
        if (argument === 'install') {
            openInTerminal(GLib.get_home_dir(), INSTALL_ARGV);
            this._panel.host.release();
            this._panel.sayActions('The installer is running in a terminal: it installs Claude Code, then lets you ' +
                'choose how to sign in. When it has finished, check again.', [this._checkAgain()]);
            return;
        }
        await this.check();
    }

    /**
     * Looks at what the extension needs and tells the chat in view, with buttons for what to do about it.
     * With `onlyProblems`, says nothing when all is well.
     */
    async check({onlyProblems = false} = {}) {
        const panel = this._panel;
        let argv = null;
        let problem = null;
        try {
            argv = await panel.client.command({fresh: true});
        } catch (e) {
            // "Not found" is what the report says anyway; a bad Settings value is not.
            problem = e.notFound ? null : e.message;
        }
        const report = await checkSetup(argv, {hasVSCode: Boolean(findVSCode()), hasTerminal: Boolean(findTerminal())});
        if (panel.destroyed || (onlyProblems && !needsAttention(report)))
            return;
        const actions = [];
        if (!report.argv) {
            actions.push({label: 'Install Claude Code, then sign in', run: () => this.run('install'),
                tooltip: 'Runs Anthropic\'s installer in a terminal, then lets you choose how to sign in.'});
        } else if (report.signedIn === false) {
            for (const method of AUTH_METHODS) {
                actions.push({label: method.label, tooltip: method.tooltip, run: async () => {
                    await panel.inTerminal(method.args);
                    panel.sayActions('Finish signing in in the terminal, then check again.', [this._checkAgain()]);
                }});
            }
            actions.push({label: 'Use an API key or a cloud provider…', run: () => panel.say(API_KEY_HELP),
                tooltip: 'Shows how to give Claude Code an API key, or use Amazon Bedrock or Google Vertex AI.'});
        }
        if (needsAttention(report))
            actions.push(this._checkAgain());
        if (actions.length > 0)
            panel.sayActions(describeSetup(report, problem), actions);
        else
            panel.say(describeSetup(report, problem));
    }

    _checkAgain() {
        return {label: 'Check again', tooltip: 'Looks again after you have installed Claude Code or signed in.',
            run: () => this.check()};
    }
}
