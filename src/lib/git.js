// Git for the PR review: the branches of a repository, switching, and the
// review prompt. Everything runs as an async subprocess (never block the
// Shell), and nothing here can discard work: a branch is only switched to when
// git allows it. Fetching and updating branches are in review.js.
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

// A fetch over a slow network may take a while; anything else is local.
const LOCAL_TIMEOUT_MS = 20 * 1000;
const MAX_BRANCHES = 500;

const BRANCH_FORMAT = ['%(refname)', '%(refname:short)', '%(HEAD)', '%(upstream:short)', '%(upstream:track)',
    '%(committerdate:relative)', '%(subject)'].join('%09');

/**
 * Runs a program (git, gh) and resolves to {ok, stdout, stderr}; never rejects.
 * It never asks for a password (there is no terminal to type one in).
 */
export function runCommand(argv, {cwd = null, timeoutMs = LOCAL_TIMEOUT_MS, env = {}} = {}) {
    return new Promise(resolve => {
        let proc;
        try {
            const launcher = new Gio.SubprocessLauncher({
                flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
            });
            launcher.setenv('LC_ALL', 'C', true);
            launcher.setenv('GIT_TERMINAL_PROMPT', '0', true);
            launcher.setenv('GIT_OPTIONAL_LOCKS', '0', true);
            for (const [name, value] of Object.entries(env))
                launcher.setenv(name, value, true);
            if (cwd)
                launcher.set_cwd(cwd);
            proc = launcher.spawnv(argv);
        } catch (e) {
            resolve({ok: false, stdout: '', stderr: e.message});
            return;
        }
        const timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, timeoutMs, () => {
            proc.force_exit();
            return GLib.SOURCE_REMOVE;
        });
        proc.communicate_utf8_async(null, null, (p, res) => {
            GLib.source_remove(timeoutId);
            try {
                const [, stdout, stderr] = p.communicate_utf8_finish(res);
                resolve({ok: p.get_successful(), stdout: stdout ?? '', stderr: (stderr ?? '').trim()});
            } catch (e) {
                resolve({ok: false, stdout: '', stderr: e.message});
            }
        });
    });
}

/**
 * Runs git in `cwd`. Resolves to {ok, stdout, stderr}; never rejects. The repository's
 * fsmonitor command is not run (see CLAUDE.md, trust boundary).
 */
export function runGit(cwd, args, timeoutMs = LOCAL_TIMEOUT_MS) {
    return runCommand(['git', '-C', cwd, '-c', 'core.fsmonitor=false', ...args], {timeoutMs});
}

/** True if `cwd` is inside a git work tree. */
export async function isRepository(cwd) {
    const {ok, stdout} = await runGit(cwd, ['rev-parse', '--is-inside-work-tree']);
    return ok && stdout.trim() === 'true';
}

/**
 * The branches of the repository as {name, current, remote, upstream, track,
 * date, subject}: local ones (`remote` null) and remote ones (`remote` is
 * e.g. "origin"; `name` has it removed). `track` is git's "[ahead 1]" text.
 */
export async function listBranches(cwd) {
    const {ok, stdout, stderr} = await runGit(cwd, ['for-each-ref', `--format=${BRANCH_FORMAT}`,
        '--sort=-committerdate', 'refs/heads', 'refs/remotes']);
    if (!ok)
        throw new Error(stderr || 'git could not list the branches');
    return parseBranches(stdout);
}

/** Parses `for-each-ref` output made with BRANCH_FORMAT. */
export function parseBranches(output) {
    const branches = [];
    for (const line of output.split('\n')) {
        const [ref, short, head, upstream, track, date, ...subject] = line.split('\t');
        if (!ref)
            continue;
        if (ref.startsWith('refs/heads/')) {
            branches.push({
                name: ref.slice('refs/heads/'.length), current: head === '*', remote: null,
                upstream: upstream || null, track: track || '', date: date ?? '', subject: subject.join('\t'),
            });
        } else if (ref.startsWith('refs/remotes/')) {
            const [remote, ...rest] = ref.slice('refs/remotes/'.length).split('/');
            const name = rest.join('/');
            // refs/remotes/origin/HEAD only points at the remote's default branch.
            if (!name || name === 'HEAD' || !short)
                continue;
            branches.push({
                name, current: false, remote, upstream: null, track: '', date: date ?? '', subject: subject.join('\t'),
            });
        }
    }
    return branches.slice(0, MAX_BRANCHES);
}

/**
 * What to offer in a branch picker: every local branch (the current one
 * first, then the most recently used), then remote branches that have no
 * local one. {name, label, current, remote, detail}: `remote` is set when
 * choosing the branch has to create a local copy.
 */
export function branchChoices(branches) {
    const local = branches.filter(b => b.remote === null);
    const names = new Set(local.map(b => b.name));
    const choices = local.map(b => ({
        name: b.name, label: b.name, current: b.current, remote: null,
        detail: [b.track, b.date].filter(Boolean).join(' · '),
    }));
    choices.sort((a, b) => Number(b.current) - Number(a.current));
    const seen = new Set();
    for (const b of branches.filter(x => x.remote !== null)) {
        const key = `${b.remote}/${b.name}`;
        if (names.has(b.name) || seen.has(key))
            continue;
        seen.add(key);
        choices.push({name: b.name, label: key, current: false, remote: b.remote, detail: ['remote only', b.date].filter(Boolean).join(' · ')});
    }
    return choices;
}

/**
 * What the Source list offers: branchChoices(), then the branches origin has that are neither on this
 * computer nor fetched (`remoteHeads`, from the last Fetch), so every branch can be picked. Those
 * are downloaded when the review starts.
 */
export function sourceChoices(branches, remoteHeads = []) {
    const choices = branchChoices(branches);
    const known = new Set(choices.map(c => c.name));
    for (const name of [...remoteHeads].sort()) {
        if (!known.has(name))
            choices.push({name, label: `origin/${name}`, current: false, remote: 'origin', detail: 'on origin, not downloaded yet'});
    }
    return choices;
}

/**
 * The checked-out branch and its state: {branch, upstream, ahead, behind, changes, untracked}.
 * `branch` is null on a detached HEAD; `changes` counts files with uncommitted changes
 * (staged or not), `untracked` the files git doesn't know.
 */
export async function repoStatus(cwd) {
    const {ok, stdout, stderr} = await runGit(cwd, ['status', '--porcelain=v2', '--branch']);
    if (!ok)
        throw new Error(stderr || 'git status failed');
    return parseStatus(stdout);
}

/** Parses `git status --porcelain=v2 --branch`. */
export function parseStatus(output) {
    const status = {branch: null, upstream: null, ahead: 0, behind: 0, changes: 0, untracked: 0};
    for (const line of output.split('\n')) {
        if (line.startsWith('# branch.head ')) {
            const head = line.slice('# branch.head '.length);
            status.branch = head === '(detached)' ? null : head;
        } else if (line.startsWith('# branch.upstream ')) {
            status.upstream = line.slice('# branch.upstream '.length);
        } else if (line.startsWith('# branch.ab ')) {
            const [, ahead, behind] = line.match(/\+(\d+) -(\d+)/) ?? [];
            status.ahead = Number(ahead ?? 0);
            status.behind = Number(behind ?? 0);
        } else if (line.startsWith('? ')) {
            status.untracked++;
        } else if (line && !line.startsWith('#') && !line.startsWith('! ')) {
            status.changes++;
        }
    }
    return status;
}

/**
 * Switches to a branch from branchChoices(). A remote-only branch gets a local
 * branch that tracks it. Git refuses (and this throws) if local changes
 * would be overwritten; nothing is discarded.
 */
export async function switchBranch(cwd, choice) {
    if (choice.name.startsWith('-') || choice.remote?.startsWith('-'))
        throw new Error(`"${choice.name}" is not a branch name`);
    const args = choice.remote
        ? ['switch', '--track', `${choice.remote}/${choice.name}`]
        : ['switch', choice.name];
    const {ok, stderr} = await runGit(cwd, args);
    if (!ok)
        throw new Error(stderr || `could not switch to ${choice.name}`);
}

/**
 * The findings of a review without a pull request (see reviewPrompt's `noPr`): its numbered list as
 * [{number, text}], where `text` is the item's first line without Markdown marks. Lines indented under an item
 * belong to it; anything else ends the list, so a numbered list elsewhere in the reply (steps, say) is
 * only taken if it is the first one.
 */
export function reviewFindings(reply) {
    const findings = [];
    let inList = false;
    for (const line of (reply ?? '').split('\n')) {
        const item = /^(\d+)[.)]\s+(.+)/.exec(line);
        if (item && Number(item[1]) === findings.length + 1) {
            findings.push({number: findings.length + 1, text: item[2].replace(/\*\*|__|`/g, '').trim()});
            inList = true;
        } else if (inList && line.trim() !== '' && !/^\s/.test(line)) {
            break;
        }
    }
    return findings;
}

/**
 * The message that starts a review. Claude reviews the pull request on GitHub: it posts
 * comments where something needs changing, and approves otherwise. On a re-review it first
 * checks the earlier comments. `pr` is the pull request's number, when there is one. With `noPr`
 * there is no pull request yet: nothing is posted, and the problems are reported in the chat for
 * the user to fix, so a repository's own PR reviewer (which posts to one) is not used.
 */
export function reviewPrompt(branch, base, pr = null, reviewer = null, {noPr = false} = {}) {
    const target = pr ? `pull request #${pr}` : `branch ${branch}`;
    const range = base ? `${base}...${branch}` : branch;
    // Only what the pull request changes: the diff since the branch split from its base.
    const scope = `Scope: only the change in \`git diff ${range}\`. Do not report problems in code it doesn't touch.`;
    if (noPr) {
        return [
            `Review branch ${branch}${base ? ` into ${base}` : ''}. There is no pull request yet, so post nothing on GitHub. ${scope}`,
            `1. Read the change (\`git diff ${range}\`) and its commits (\`git log ${base ? `${base}..${branch}` : branch}\`).`,
            '2. Look for real problems only: bugs, unhandled cases, security issues, broken behaviour, missing tests.',
            '3. Report them here as a numbered list, most serious first. For each: `file:line`, what is wrong and ' +
            'why it matters, and how to fix it. If there is nothing to fix, say so in one line.',
            'Do not change files, commit or push: I will ask when I want the fixes made.',
        ].join('\n');
    }
    // The repository's own reviewer does the whole job (posting, re-review, approval), so it gets the target only.
    if (reviewer?.kind === 'command')
        return `/${reviewer.name} ${pr ?? branch}`;
    if (reviewer?.kind === 'agent') {
        return `Review ${target} with this repository's \`${reviewer.name}\` agent (subagent_type ` +
            `\`${reviewer.name}\`). ${scope} It posts its comments and verdict; report them briefly. ` +
            'Do not post again, change files or merge.';
    }
    const find = pr ? `Pull request: #${pr}.`
        : `Pull request: \`gh pr view ${branch} --json number\`. If there is none, post nothing.`;
    return [
        `Review ${target}${base ? ` into ${base}` : ''}. ${scope}`,
        `1. ${find}`,
        '2. If you reviewed it before: check each earlier comment (`gh api graphql`, isResolved) against the code now.',
        `3. Review the diff. For a pull request, run the \`code-review\` skill with arguments \`high ${pr ?? '<number>'} --comment\` ` +
        'and let it post; if it is unavailable, post each problem as an inline comment yourself. Without a pull ' +
        'request, list the problems here.',
        '4. Unresolved earlier comments: one `gh pr review <number> --comment`. Nothing to fix and all earlier ' +
        'comments resolved: `gh pr review <number> --approve` with one line.',
        'Do not change files or merge.',
    ].join('\n');
}
