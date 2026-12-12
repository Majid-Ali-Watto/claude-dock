// Preparing a pull request review: which branches are fetched and kept, where
// a pasted link's repository is read from (a clone in a temporary folder when
// it isn't on this computer), and the update of both branches before a review.
// Everything is an async subprocess; nothing here discards local work.
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import {projectDirName, projectDirNames, removeProjectDir} from './claude/sessions.js';
import {fileType, listFolder} from './files.js';
import {repoStatus, runCommand, runGit, switchBranch} from './git.js';

// Branches the review rules keep (fetched, and shown in the branch lists).
// A pattern ending in /* keeps everything under that prefix.
const KEPT_PATTERNS = ['main', 'master', 'develop', 'release/*', 'feature/*', 'hotfix/*', 'bugfix/*'];
const FETCH_TIMEOUT_MS = 120 * 1000;
const CLONE_TIMEOUT_MS = 15 * 60 * 1000;

// A repository can bring its own PR reviewer (in its .claude folder): the review uses it when there is one.
const PROJECT_REVIEWERS = [
    {kind: 'agent', name: 'pr-reviewer', file: '.claude/agents/pr-reviewer.md'},
    {kind: 'command', name: 'review-pr', file: '.claude/commands/review-pr.md'},
];

// Copies made for reviews live here. A copy stays while a chat works in it, so follow-up questions
// resume the review's session there; it is removed with its last chat, with Claude Code's sessions in it.
const SAFE_BRANCH = /^[\w./@+#-]+$/;

export const REVIEWS_ROOT = GLib.build_filenamev([GLib.get_user_cache_dir(), 'claude-dock', 'reviews']);

/** The repository's own PR reviewer ({kind, name}), or null if it has none. */
export async function projectReviewer(repo) {
    for (const reviewer of PROJECT_REVIEWERS) {
        if (await fileType(GLib.build_filenamev([repo, reviewer.file])) === Gio.FileType.REGULAR)
            return {kind: reviewer.kind, name: reviewer.name};
    }
    return null;
}

// What a repository configures Claude Code with: settings (hooks, permission rules), commands and agents (which
// can allow tools and run shell lines), skills, and MCP servers. `claude -p` has no folder-trust prompt, so a copy
// of someone else's repository must not apply them unasked.
const PROJECT_SETTINGS = ['.claude/', '.mcp.json'];

/** What of PROJECT_SETTINGS `repo` has (paths relative to it): it would apply to a session there. */
export async function projectSettings(repo) {
    const found = [];
    for (const file of PROJECT_SETTINGS) {
        if (await fileType(GLib.build_filenamev([repo, file.replace(/\/$/, '')])) !== null)
            found.push(file);
    }
    return found;
}

/** True if the review rules keep the branch `name` (`extra` are named by a link or chosen). */
export function keepsBranch(name, extra = []) {
    if (extra.includes(name))
        return true;
    return KEPT_PATTERNS.some(pattern => pattern.endsWith('/*')
        ? name.startsWith(pattern.slice(0, -1))
        : name === pattern);
}

/**
 * A GitHub pull request or compare link in `text`, or null:
 * {kind: 'pull', owner, repo, number, url} or {kind: 'compare', owner, repo, base, head, url}.
 * "compare/release/15...MAR-10" means base release/15, head MAR-10.
 */
export function parsePrLink(text) {
    const match = /https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/(?:pull\/(\d+)|compare\/([^\s?#]+?)\.{2,3}([^\s?#]+))/
        .exec(text ?? '');
    if (!match)
        return null;
    const [url, owner, repo, number, base, head] = match;
    if (number)
        return {kind: 'pull', owner, repo, number, url};
    const clean = name => name.replace(/[.,;:!?)\]]+$/, '');
    return {kind: 'compare', owner, repo, base: clean(base), head: clean(head), url};
}

/** The GitHub owner and repository of a remote URL (https, ssh, or an ssh host alias), or null. */
export function githubRepo(remote) {
    const match = /github[\w.-]*[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(remote ?? '');
    return match ? {owner: match[1], repo: match[2]} : null;
}

/** The branches of a pull request: {base, head}. Fails for a fork, whose branch isn't in this repository. */
export async function resolvePr(link) {
    if (!GLib.find_program_in_path('gh'))
        throw new Error('The GitHub CLI (gh) is needed to read a pull request link.');
    const {ok, stdout, stderr} = await runCommand(
        ['gh', 'pr', 'view', link.url, '--json', 'baseRefName,headRefName,isCrossRepository'], {timeoutMs: 60 * 1000});
    if (!ok)
        throw new Error(`Could not read the pull request: ${stderr || 'gh failed'}`);
    const pr = JSON.parse(stdout);
    if (pr.isCrossRepository)
        throw new Error('This pull request comes from a fork, so its branch is not in this repository.');
    return {base: pr.baseRefName, head: pr.headRefName};
}

/** A folder among `folders` that is a clean checkout of owner/repo on GitHub, or null. */
export async function findLocalCopy({owner, repo}, folders) {
    for (const folder of [...new Set(folders.filter(Boolean))]) {
        const remote = await runGit(folder, ['remote', 'get-url', 'origin']);
        const found = remote.ok ? githubRepo(remote.stdout.trim()) : null;
        if (!found || found.owner.toLowerCase() !== owner.toLowerCase() || found.repo.toLowerCase() !== repo.toLowerCase())
            continue;
        const status = await repoStatus(folder).catch(() => null);
        if (status && status.changes === 0)
            return folder;
    }
    return null;
}

/**
 * Fetches the branches the rules keep (and `extra`, which must exist on origin), and drops other
 * remote branches kept from earlier fetches. Resolves to {kept, heads}: the number of remote branches
 * kept, and the names of every branch origin has (so the Source list can offer all of them; the ones
 * not kept are downloaded when picked for a review).
 */
export async function fetchNeeded(cwd, extra = []) {
    const listed = await runGit(cwd, ['ls-remote', '--heads', 'origin'], FETCH_TIMEOUT_MS);
    if (!listed.ok)
        throw new Error(listed.stderr || 'could not reach origin');
    const onOrigin = listed.stdout.split('\n').filter(Boolean).map(line => line.split('\t')[1].replace('refs/heads/', ''));
    const missing = extra.find(name => !onOrigin.includes(name));
    if (missing)
        throw new Error(`${missing} is not on origin.`);
    // Only the names origin has: a pattern such as master, which this repository lacks, is not an error.
    const names = onOrigin.filter(name => keepsBranch(name, extra));
    if (names.length > 0) {
        const refspecs = names.map(name => `+refs/heads/${name}:refs/remotes/origin/${name}`);
        const fetched = await runGit(cwd, ['fetch', '--prune', 'origin', ...refspecs], FETCH_TIMEOUT_MS);
        if (!fetched.ok)
            throw new Error(fetched.stderr || 'git fetch failed');
    }
    const refs = await runGit(cwd, ['for-each-ref', '--format=%(refname)', 'refs/remotes/origin']);
    let kept = 0;
    for (const ref of refs.stdout.split('\n').filter(Boolean)) {
        const name = ref.slice('refs/remotes/origin/'.length);
        if (name === 'HEAD')
            continue;
        if (keepsBranch(name, extra))
            kept++;
        else
            await runGit(cwd, ['update-ref', '-d', ref]);
    }
    return {kept, heads: onOrigin};
}

/**
 * The number of the open pull request from `head` into `base` on GitHub, or null when there is none
 * (or `gh` is missing or not signed in, so there is no telling).
 */
export async function findPr(cwd, head, base) {
    if (!GLib.find_program_in_path('gh'))
        return null;
    const {ok, stdout} = await runCommand(['gh', 'pr', 'list', '--head', head, '--base', base, '--state', 'open',
        '--json', 'number', '--limit', '1'], {cwd, timeoutMs: 60 * 1000});
    if (!ok)
        return null;
    try {
        return JSON.parse(stdout)[0]?.number ?? null;
    } catch {
        return null;
    }
}

/**
 * Brings `base` and `head` up to date with origin, so a review reads the latest code, and
 * leaves `head` checked out. Only fast-forwards: a branch that has commits origin doesn't
 * have is reported, not overwritten. A branch that isn't on this computer is created.
 * Uncommitted changes stop it, unless they are on the branch that is already checked out.
 */
export async function prepareBranches(cwd, {base = null, head = null}) {
    const wanted = [...new Set([base, head].filter(Boolean))];
    // A name from a link or from origin goes into git's arguments, where a leading dash would be an option, and
    // into the message to Claude, which may copy it into a shell command: only ordinary characters.
    const bad = wanted.find(name => name.startsWith('-') || !SAFE_BRANCH.test(name));
    if (bad)
        throw new Error(`Refusing the branch name ${bad}: it ${bad.startsWith('-') ? 'starts with "-"'
            : 'has characters a shell would act on (only letters, digits and . _ / @ + # - are taken)'}.`);
    await fetchNeeded(cwd, wanted);
    const status = await repoStatus(cwd);
    if (head && head !== status.branch && status.changes > 0)
        throw new Error(`You have ${status.changes} file(s) with uncommitted changes. Commit or stash them before ` +
            `reviewing ${head}.`);
    // The checked-out branch is updated by pulling; the others by fetching into them (no checkout needed).
    if (status.branch && wanted.includes(status.branch))
        await fastForward(cwd, status.branch);
    for (const name of wanted) {
        if (name !== status.branch)
            await updateLocal(cwd, name);
    }
    if (head && head !== status.branch)
        await switchBranch(cwd, {name: head, remote: null});
}

async function fastForward(cwd, name) {
    const {ok, stderr} = await runGit(cwd, ['pull', '--ff-only', 'origin', name], FETCH_TIMEOUT_MS);
    if (!ok)
        throw new Error(`Could not update ${name} from origin: ${stderr || 'pull failed'}`);
}

async function updateLocal(cwd, name) {
    const {ok, stderr} = await runGit(cwd, ['fetch', 'origin', `refs/heads/${name}:refs/heads/${name}`], FETCH_TIMEOUT_MS);
    if (!ok) {
        const missing = /couldn't find remote ref/i.test(stderr);
        throw new Error(missing ? `${name} is not on origin.`
            : `Could not update ${name} from origin (it has commits origin doesn't): ${stderr}`);
    }
    // Remember where it comes from, so later pulls and the status line work.
    await runGit(cwd, ['branch', '--set-upstream-to', `origin/${name}`, name]);
}

/**
 * Makes the copy a pasted link's review reads: a clean checkout on this computer if there
 * is one, otherwise a clone in a temporary folder. Resolves to {cwd, base, head, temp}, where
 * `temp` is the folder to remove when the review is done (null for a checkout on this computer).
 */
export async function prepareLink(link, folders) {
    const {base, head} = link.kind === 'pull' ? await resolvePr(link) : link;
    const pr = link.kind === 'pull' ? Number(link.number) : null;
    const local = await findLocalCopy(link, folders);
    if (local) {
        await prepareBranches(local, {base, head});
        return {cwd: local, base, head, pr, temp: null};
    }
    GLib.mkdir_with_parents(REVIEWS_ROOT, 0o700);
    const temp = GLib.build_filenamev([REVIEWS_ROOT, `${link.owner}-${link.repo}-${GLib.get_real_time()}`]);
    try {
        await cloneRepo(link.owner, link.repo, temp);
        await prepareBranches(temp, {base, head});
    } catch (e) {
        await removeCopy(temp);
        throw e;
    }
    return {cwd: temp, base, head, pr, temp};
}

async function cloneRepo(owner, repo, dest) {
    if (!GLib.find_program_in_path('gh'))
        throw new Error(`${owner}/${repo} is not on this computer, and the GitHub CLI (gh) is needed to copy it.`);
    const {ok, stderr} = await runCommand(['gh', 'repo', 'clone', `${owner}/${repo}`, dest], {timeoutMs: CLONE_TIMEOUT_MS});
    if (!ok)
        throw new Error(`Could not copy ${owner}/${repo}: ${stderr || 'gh failed'}`);
}

/** Deletes one review copy and Claude Code's sessions in it. Refuses any path outside REVIEWS_ROOT. */
export async function removeCopy(path) {
    if (!isReviewCopy(path))
        throw new Error(`Not a review copy: ${path}`);
    await runCommand(['rm', '-rf', '--', path], {timeoutMs: 5 * 60 * 1000});
    await removeProjectDir(projectDirName(path));
}

/**
 * Deletes the review copies no folder in `inUse` points at, and Claude Code's sessions for every copy that
 * is gone (none of them is in use when the extension starts). `root` is REVIEWS_ROOT but in tests.
 */
export async function removeUnusedCopies(inUse, root = REVIEWS_ROOT) {
    const used = new Set(inUse);
    for (const name of await listFolder(root)) {
        const path = GLib.build_filenamev([root, name]);
        if (!used.has(path))
            await runCommand(['rm', '-rf', '--', path], {timeoutMs: 5 * 60 * 1000});
    }
    const prefix = projectDirName(`${root}/`);
    const usedNames = new Set([...used].filter(Boolean).map(projectDirName));
    for (const name of await projectDirNames()) {
        if (name.startsWith(prefix) && name.length > prefix.length && !usedNames.has(name))
            await removeProjectDir(name);
    }
}

/**
 * True for a folder that is a review copy: a folder directly in REVIEWS_ROOT, written plainly (no "..",
 * since the path may come from the saved history and is deleted with rm -rf).
 */
export function isReviewCopy(path, root = REVIEWS_ROOT) {
    if (typeof path !== 'string' || !path.startsWith(`${root}/`))
        return false;
    return GLib.canonicalize_filename(path, null) === path && GLib.path_get_dirname(path) === root;
}
