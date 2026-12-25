// Pull-request reviews in the popup: the review bar shows above any chat whose folder is a git
// repository; it picks the Source and Target branches, updates them and starts the review in a chat.
// A pasted pull request or compare link starts one too (see startLinkReview). The git work is in
// git.js and review.js; this keeps the state the bar shows. Review chats are throwaway: one idle for a
// week goes, and a deleted one takes its Claude Code session and its copy of the repository with it.

import {branchChoices, isRepository, listBranches, repoStatus, reviewFindings, reviewPrompt, sourceChoices} from '../../git.js';
import {removeSession} from '../../claude/sessions.js';
import {fetchNeeded, findPr, isReviewCopy, prepareBranches, prepareLink, projectReviewer, projectSettings, removeCopy, removeUnusedCopies}
    from '../../review.js';
import {BranchList} from './branchList.js';
import {ReviewBar} from './reviewBar.js';
import {copyText} from '../clipboard.js';

// A review chat with no activity for this long is deleted (unless pinned, running or in view).
const REVIEW_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
// More findings than this get no button of their own (the card would be a wall of buttons).
const MAX_FIX_BUTTONS = 8;

export class ReviewController {
    /** `panel` is the ChatPanel the bar and the branch list are shown in. */
    constructor(panel) {
        this._panel = panel;
        // The repository of the chat in view, its branch choices, the Source (branch with the changes;
        // null = the checked-out one) and Target (`base`: the branch they go into), the branches origin had at
        // the last Fetch, status and a running operation.
        this._state = {path: undefined, repo: null, status: null, branches: [], choices: [], source: null, base: null,
            remoteHeads: [], busy: null, message: null, request: 0};
        this._branchPurpose = null;
        this.branchList = new BranchList({onPick: (choice, purpose) => this._pickBranch(choice, purpose)});
        this.bar = new ReviewBar({
            onRepo: () => panel.showFolders(panel.bodyName !== 'folders', 'repo'),
            onSource: () => this._showBranches('source'),
            onTarget: () => this._showBranches('target'),
            onFetch: () => this._run('Fetching…', async () => {
                const {kept, heads} = await fetchNeeded(this._state.repo);
                this._state.remoteHeads = heads;
                return `Fetched. ${heads.length} branches on origin are in Source; ${kept} are downloaded.`;
            }),
            onReview: () => this.start(),
        });
    }

    /** The git repository of the chat in view, or null. */
    get repo() {
        return this._state.repo;
    }

    /** The folder in view is `path` (null: none): the bar shows if it is a git repository. */
    follow(path) {
        if (path !== this._state.path)
            this._setRepo(path);
        this._updateBar();
    }

    /** A new review chat in the repository at `path`, which becomes the remembered review repository. */
    async selectRepo(path) {
        const panel = this._panel;
        if (!await isRepository(path)) {
            panel.say(`${path} is not a git repository.`);
            return;
        }
        panel.store.rememberReviewRepo(path);
        panel.switchTo(panel.newChat({cwd: path, review: true}));
        panel.composer.focus();
    }

    /**
     * Updates Source and Target (fast-forward only), checks the Source out, then starts the review in a chat of
     * its own: on the pull request if there is one, otherwise reported in the chat.
     */
    start() {
        const panel = this._panel;
        const state = this._state;
        const head = state.source ?? state.status?.branch;
        if (!state.repo || state.busy)
            return;
        if (!head) {
            panel.say('Choose the Source branch first: the one with the changes.');
            return;
        }
        if (!state.base) {
            panel.say('Choose the Target branch first: the one the changes go into.');
            return;
        }
        const base = state.base.replace(/^origin\//, '');
        if (head === base) {
            state.message = {text: 'Source and Target are the same branch: choose two different ones.', error: true};
            this._updateBar();
            return;
        }
        const repo = state.repo;
        const chat = panel.active.empty && !panel.active.running
            ? panel.active : panel.newChat({cwd: repo, review: true});
        if (chat !== panel.active)
            panel.switchTo(chat);
        chat.review = true;
        chat.title = `Review: ${head} → ${base}`;
        this._run(`Updating ${base} and ${head}…`, async () => {
            await prepareBranches(repo, {base, head});
            return 'Both branches are up to date.';
        }).then(async ok => {
            if (!ok || panel.destroyed)
                return;
            const pr = await findPr(repo, head, base);
            const message = reviewPrompt(head, base, pr, pr ? await projectReviewer(repo) : null, {noPr: pr === null});
            if (pr === null)
                chat.note('There is no open pull request for these branches yet, so nothing is posted on GitHub: ' +
                    'the problems are listed here for you to fix.');
            await panel.send(chat, message, []);
            this._offerNextSteps(chat, {head, base, pr});
        });
    }

    /**
     * A pasted pull request or compare link: the branches are prepared (the repository is copied to a
     * temporary folder when it isn't on this computer), then the review is sent. That copy stays for
     * follow-up questions, which resume the review's session in it, until the chat is deleted.
     */
    async startLinkReview(prompt, link, attachments) {
        const panel = this._panel;
        const store = panel.store;
        const chat = panel.active.empty ? panel.active : panel.newChat({review: true});
        if (chat !== panel.active)
            panel.switchTo(chat);
        chat.review = true;
        chat.note(`Preparing the review of ${link.url}: its branches are updated first.`);
        let prepared;
        try {
            prepared = await prepareLink(link, [store.reviewRepo, ...store.folders]);
        } catch (e) {
            chat.note(`Could not prepare the review: ${e.message}`);
            return;
        }
        const {cwd, base, head, temp} = prepared;
        if (temp && !await this._trustCopy(chat, link, cwd)) {
            await removeCopy(cwd).catch(e => console.warn(`Claude Dock: ${e.message}`));
            chat.note('Review cancelled: the copy was deleted and nothing was sent to Claude.');
            return;
        }
        // A compare link has no pull request number; there may still be one for these branches.
        const pr = prepared.pr ?? await findPr(cwd, head, base);
        if (!temp) {
            store.rememberFolder(cwd);
            store.rememberReviewRepo(cwd);
        }
        chat.title = `Review: ${head} → ${base}`;
        chat.cwd = cwd;
        panel.refresh();
        const reviewer = pr ? await projectReviewer(cwd) : null;
        let message = reviewPrompt(head, base, pr, reviewer, {noPr: pr === null});
        // A repository's own command takes only the target as its argument, so nothing is added to it.
        if (prompt && !message.startsWith('/'))
            message += `\n\nThe message with the link: ${prompt}`;
        await panel.send(chat, message, attachments);
        this._offerNextSteps(chat, {head, base, pr});
    }

    /**
     * A fresh copy of a repository that brings its own Claude Code settings (hooks and MCP servers run commands
     * here; permission rules skip the approvals) is used only if the user trusts it, as Claude Code itself would ask.
     * Resolves to whether to go on.
     */
    async _trustCopy(chat, link, cwd) {
        const files = await projectSettings(cwd);
        if (files.length === 0 || this._panel.destroyed)
            return files.length === 0;
        return new Promise(resolve => {
            let card = null;
            const answer = trusted => {
                const asked = card;
                card = null; // before destroy(), whose handler would otherwise answer "no"
                asked?.destroy();
                resolve(trusted);
            };
            card = chat.view.addActions(`${link.owner}/${link.repo} has its own Claude Code setup ` +
                `(${files.join(', ')}). Its hooks, MCP servers and commands can run programs on this computer as soon ` +
                'as Claude starts in it, and allow tools without asking. Review it only if you trust this repository.', [
                {label: 'Trust it and review', tooltip: 'Use the repository\'s settings and start the review.',
                    run: () => answer(true)},
                {label: 'Cancel', tooltip: 'Delete the copy and send nothing.', run: () => answer(false)},
            ]);
            // Closing or reloading the extension leaves the question unanswered: that is a no.
            card.connect('destroy', () => {
                if (card)
                    answer(false);
            });
        });
    }

    /**
     * A chat was deleted. A review takes its Claude Code session with it, and a chat in a review copy
     * takes the copy; either stays while another chat (a fork that hasn't sent yet) still uses it.
     */
    async chatRemoved(chat) {
        const others = this._panel.store.chats ?? [];
        const {cwd, sessionId} = chat;
        const session = chat.review && cwd && sessionId && !others.some(c => c.sessionId === sessionId);
        const copy = isReviewCopy(cwd) && !others.some(c => c.cwd === cwd);
        if (!session && !copy)
            return;
        await chat.whenIdle();
        if (copy)
            await removeCopy(cwd); // with every session in it
        else
            await removeSession(cwd, sessionId);
    }

    /** Deletes the review chats idle for a week (with their sessions and copies), except pinned ones and the one in view. */
    async expire() {
        const panel = this._panel;
        const store = panel.store;
        const cutoff = Date.now() - REVIEW_KEEP_MS;
        const old = (store.chats ?? []).filter(c =>
            c.review && !c.pinned && !c.running && c !== panel.active && c.updated < cutoff);
        if (old.length === 0)
            return;
        for (const chat of old)
            store.remove(chat);
        store.save();
        store.touch();
        for (const chat of old)
            await this.chatRemoved(chat).catch(e => console.warn(`Claude Dock: ${e.message}`));
    }

    /**
     * When the extension starts, with the saved chats loaded: old reviews go, and so do review copies no
     * chat uses (left by a crash, a reload or the history's cap) with Claude Code's sessions in them.
     * Not while a damaged history is kept: its chats may use them.
     */
    async cleanUp() {
        await this.expire();
        if (!this._panel.destroyed && !this._panel.store.historyDamaged)
            await removeUnusedCopies(this._panel.store.chats.map(c => c.cwd));
    }

    destroy() {
        this.branchList.actor.destroy();
    }

    _updateBar() {
        const {repo, status, source, base, busy, message} = this._state;
        this.bar.update({repo, status, source: source ?? status?.branch ?? null, target: base, busy, message});
    }

    _setRepo(path) {
        const state = this._state;
        Object.assign(state, {path, repo: null, status: null, branches: [], choices: [], source: null, base: null,
            remoteHeads: [], message: null, request: state.request + 1});
        if (path)
            this._resolveRepo(path);
    }

    async _resolveRepo(path) {
        const repo = await isRepository(path);
        if (this._panel.destroyed || this._state.path !== path || !repo)
            return;
        this._state.repo = path;
        this._panel.refresh(); // the welcome's starters depend on whether this is a repository
        this._refreshRepo();
    }

    // Reads the repository: its checked-out branch and how it stands, and all its branches.
    async _refreshRepo() {
        const state = this._state;
        const repo = state.repo;
        if (!repo) {
            this._updateBar();
            return;
        }
        const request = ++state.request;
        try {
            const [status, branches] = await Promise.all([repoStatus(repo), listBranches(repo)]);
            if (request !== state.request || this._panel.destroyed)
                return;
            Object.assign(state, {status, branches, choices: branchChoices(branches)});
        } catch (e) {
            if (request !== state.request || this._panel.destroyed)
                return;
            Object.assign(state, {status: null, choices: []});
            state.message = {text: e.message, error: true};
        }
        this._updateBar();
    }

    // Runs a git operation with a "busy" label, shows how it went, and reads the repository again.
    // Resolves to whether it succeeded.
    async _run(label, operation) {
        const state = this._state;
        if (state.busy || !state.repo)
            return false;
        state.busy = label;
        state.message = null;
        this._updateBar();
        let ok = true;
        try {
            state.message = {text: (await operation()) ?? 'Done.', error: false};
        } catch (e) {
            ok = false;
            state.message = {text: e.message, error: true};
        }
        state.busy = null;
        if (this._panel.destroyed)
            return ok;
        await this._refreshRepo();
        return ok;
    }

    // The branch list: the Source (the branch with the changes) or the Target (the one they go into).
    _showBranches(purpose) {
        const panel = this._panel;
        if (panel.bodyName === 'branches' && this._branchPurpose === purpose) {
            panel.showBody('chat');
            return;
        }
        const {branches = [], status, source, base, remoteHeads} = this._state;
        this._branchPurpose = purpose;
        if (purpose === 'source') {
            // Every branch on origin once Fetch has listed them; the ones not downloaded yet come down at Review.
            this.branchList.update(sourceChoices(branches, remoteHeads)
                .map(c => ({label: c.label, detail: c.detail, value: c, remote: c.remote})), 'source', source ?? status?.branch);
        } else {
            const refs = [...new Set(branches.map(b => b.remote ? `${b.remote}/${b.name}` : b.name))];
            this.branchList.update(refs.map(ref => ({label: ref, detail: '', value: ref})), 'target', base);
        }
        panel.showBody('branches');
    }

    // Choosing only records the choice: Review updates the branches and checks the Source out.
    _pickBranch(item, purpose) {
        const state = this._state;
        this._panel.showBody('chat');
        if (purpose === 'target')
            state.base = item.value;
        else
            state.source = item.value.name;
        state.message = null;
        this._updateBar();
    }

    // After a review: what the user is likely to do next, as buttons under the findings.
    _offerNextSteps(chat, {head, base, pr}) {
        const panel = this._panel;
        if (panel.destroyed || !chat.lastReply)
            return;
        const actions = [
            {label: 'Fix these issues', tooltip: 'Asks Claude to fix the problems it just listed, in this chat. With the ' +
                'default permission mode it asks before changing a file, and it does not commit or push.',
            run: () => panel.send(chat, 'Now fix the problems you listed in this review, starting with the most serious. ' +
                `Work in the checked-out branch (${head}), make the smallest change that fixes each one, and run the ` +
                'project\'s tests if it has any. Do not commit or push: tell me what you changed.', [])},
            {label: 'Open in VS Code', tooltip: 'Opens this repository in VS Code and continues this conversation in ' +
                'its Claude panel, to fix things there.',
            run: () => panel.actions.openInVSCode(chat)},
            {label: 'Copy the review', tooltip: 'Copies Claude\'s findings as text, for a message or a ticket.',
                run: () => copyText(chat.lastReply)},
            {label: 'Review again', tooltip: 'Updates both branches and reviews them again, for example after fixing.',
                run: () => this.start()},
        ];
        if (pr === null) {
            actions.splice(2, 0, {label: 'Create a pull request', tooltip: 'Asks Claude to open a pull request from the ' +
                'Source into the Target with `gh pr create`. It shows you the title and description first.',
            run: () => panel.send(chat, `Create a pull request from ${head} into ${base} with \`gh pr create --base ${base} ` +
                `--head ${head}\`. Write a clear title and description from the changes and this review. Show me the ` +
                'title and description before you create it, and push the branch first if it is not on origin.', [])});
        }
        chat.view.addActions(pr === null
            ? 'The review is above. What next? Nothing has been posted or changed.'
            : 'The review is above (and posted on the pull request). What next?', actions);
        if (pr === null)
            this._offerFixes(chat, head);
    }

    // One button per finding of a review without a pull request, to fix them one at a time.
    // Parsed from the reply rather than asked for as JSON: --json-schema adds a tool, so the follow-ups
    // (which don't carry it) would change the tool list and re-cache the whole review.
    _offerFixes(chat, head) {
        const findings = reviewFindings(chat.lastReply).slice(0, MAX_FIX_BUTTONS);
        if (findings.length < 2)
            return; // one finding: "Fix these issues" is that button
        chat.view.addActions('Or fix one at a time:', findings.map(({number, text}) => ({
            label: `Fix ${number}`,
            tooltip: `Asks Claude to fix only this one, in this chat:\n${number}. ${text}`,
            run: () => this._panel.send(chat, `Fix only problem ${number} from your review ("${text.slice(0, 200)}"). ` +
                `Work in the checked-out branch (${head}), make the smallest change that fixes it, and run the ` +
                'project\'s tests if it has any. Do not commit or push: tell me what you changed.', []),
        })));
    }
}
