import GLib from 'gi://GLib';

import {runCommand, runGit} from '../src/lib/git.js';
import {findLocalCopy, fetchNeeded, githubRepo, keepsBranch, parsePrLink, prepareBranches, projectReviewer, removeCopy}
    from '../src/lib/review.js';
import {equal, ok} from './assert.js';

export function keepsTheReviewRulesBranches() {
    for (const name of ['main', 'master', 'develop', 'release/15', 'feature/login', 'hotfix/1', 'bugfix/x'])
        ok(keepsBranch(name), `${name} is kept`);
    for (const name of ['MAR-10', 'releasefoo', 'wip/thing', 'feature']) // "feature" alone is not "feature/*"
        equal(keepsBranch(name), false, `${name} is dropped`);
    ok(keepsBranch('MAR-10', ['MAR-10']), 'a branch named by a link is kept');
}

export function readsPrLinks() {
    equal(parsePrLink('review https://github.com/acme/app/pull/42, please').number, '42', 'pull number');
    const compare = parsePrLink('look at https://github.com/acme/app/compare/release/15...MAR-10.');
    equal([compare.kind, compare.owner, compare.repo, compare.base, compare.head], ['compare', 'acme', 'app', 'release/15', 'MAR-10'],
        'compare: base...head, trailing dot dropped');
    equal(parsePrLink('https://github.com/acme/app/compare/main..feat').head, 'feat', 'two dots');
    equal(parsePrLink('no link here'), null, 'no link');
    equal(parsePrLink('https://gitlab.com/a/b/merge_requests/1'), null, 'other hosts are not read');
}

export function readsGithubRemotes() {
    for (const url of ['https://github.com/acme/app.git', 'git@github.com:acme/app.git', 'git@github-personal:acme/app',
        'ssh://git@github.com/acme/app/'])
        equal(githubRepo(url), {owner: 'acme', repo: 'app'}, url);
    equal(githubRepo('https://gitlab.com/acme/app.git'), null, 'not GitHub');
}

// Runs git in a throwaway repository with an origin: branches, fetch rules and the update before a review.
export async function fetchesOnlyKeptBranchesAndUpdatesBothBeforeAReview() {
    const root = GLib.dir_make_tmp('qa-review-XXXXXX');
    const git = (cwd, ...args) => runGit(cwd, ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
    const must = async (cwd, ...args) => {
        const r = await git(cwd, ...args);
        ok(r.ok, `git ${args.join(' ')}: ${r.stderr}`);
        return r.stdout.trim();
    };
    try {
        const origin = `${root}/origin.git`;
        const src = `${root}/src`;
        const b = `${root}/b`;
        await must(root, 'init', '--bare', '-b', 'main', origin);
        await runCommand(['git', 'init', '-q', '-b', 'main', src]);
        await must(src, 'commit', '--allow-empty', '-m', 'main 1');
        for (const branch of ['release/15', 'MAR-10', 'other/x']) {
            await must(src, 'switch', '-q', '-c', branch, 'main');
            await must(src, 'commit', '--allow-empty', '-m', `${branch} 1`);
        }
        await must(src, 'switch', '-q', 'main');
        await must(src, 'remote', 'add', 'origin', origin);
        await must(src, 'push', '-q', 'origin', 'main', 'release/15', 'MAR-10', 'other/x');
        await runCommand(['git', 'clone', '-q', origin, b]);

        // Only the kept branches come down; an older fetch's leftover is dropped.
        await must(b, 'update-ref', 'refs/remotes/origin/other/y', 'HEAD');
        equal((await fetchNeeded(b)).kept, 2, 'main and release/15 are kept');
        const remotes = (await must(b, 'for-each-ref', '--format=%(refname)', 'refs/remotes/origin')).split('\n');
        equal(remotes.sort(), ['refs/remotes/origin/HEAD', 'refs/remotes/origin/main', 'refs/remotes/origin/release/15'],
            'other branches are not kept');

        // The base moves on origin; the review updates it, and checks out the head (named by the link).
        await must(src, 'switch', '-q', 'release/15');
        await must(src, 'commit', '--allow-empty', '-m', 'release/15 2');
        await must(src, 'push', '-q', 'origin', 'release/15');
        await prepareBranches(b, {base: 'release/15', head: 'MAR-10'});
        equal(await must(b, 'rev-parse', 'release/15'), await must(src, 'rev-parse', 'release/15'),
            'the base is updated without a checkout');
        equal(await must(b, 'branch', '--show-current'), 'MAR-10', 'the head is checked out');
        equal(await must(b, 'rev-parse', 'MAR-10'), await must(src, 'rev-parse', 'MAR-10'), 'the head is fetched');

        // A checkout on this computer with the same GitHub repository is found, a dirty one is not.
        await must(b, 'remote', 'set-url', 'origin', 'git@github-personal:acme/app.git');
        equal(await findLocalCopy({owner: 'acme', repo: 'app'}, [root, b]), b, 'found by its GitHub remote');
        equal(await findLocalCopy({owner: 'other', repo: 'app'}, [b]), null, 'another owner is not it');
        // A file git doesn't track doesn't block a checkout; a change to a tracked file does.
        GLib.file_set_contents(`${b}/untracked.txt`, 'x');
        equal(await findLocalCopy({owner: 'acme', repo: 'app'}, [b]), b, 'an untracked file is not a change');
        await must(b, 'commit', '--allow-empty', '-m', 'local work');
        GLib.file_set_contents(`${b}/MAR-10.txt`, 'x');
        await must(b, 'add', 'MAR-10.txt');
        equal(await findLocalCopy({owner: 'acme', repo: 'app'}, [b]), null, 'a staged file is a change, so the copy is not used');
    } finally {
        GLib.spawn_sync(null, ['rm', '-rf', '--', root], null, GLib.SpawnFlags.SEARCH_PATH, null);
    }
}

export async function removesOnlyReviewCopies() {
    let refused = false;
    try {
        await removeCopy(GLib.get_home_dir());
    } catch {
        refused = true;
    }
    ok(refused, 'a folder outside the reviews folder is never removed');
}

// A repository's own reviewer is found in its .claude folder, the agent before the command.
export async function findsTheRepositoriesOwnReviewer() {
    const root = GLib.dir_make_tmp('qa-review-XXXXXX');
    try {
        equal(await projectReviewer(root), null, 'none');
        GLib.mkdir_with_parents(`${root}/.claude/commands`, 0o700);
        GLib.file_set_contents(`${root}/.claude/commands/review-pr.md`, 'x');
        equal(await projectReviewer(root), {kind: 'command', name: 'review-pr'}, 'the command');
        GLib.mkdir_with_parents(`${root}/.claude/agents`, 0o700);
        GLib.file_set_contents(`${root}/.claude/agents/pr-reviewer.md`, 'x');
        equal(await projectReviewer(root), {kind: 'agent', name: 'pr-reviewer'}, 'the agent comes first');
    } finally {
        GLib.spawn_sync(null, ['rm', '-rf', '--', root], null, GLib.SpawnFlags.SEARCH_PATH, null);
    }
}
