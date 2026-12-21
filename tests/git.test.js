import {branchChoices, parseBranches, parseStatus, reviewFindings, reviewPrompt, sourceChoices} from '../src/lib/git.js';
import {equal, ok} from './assert.js';

const TAB = '\t';

export function parsesBranchListings() {
    const out = [
        ['refs/heads/main', 'main', '*', 'origin/main', '[ahead 1]', '2 days ago', 'Fix it'],
        ['refs/heads/feature/x', 'feature/x', ' ', '', '', '3 days ago', 'Add\tx'],
        ['refs/remotes/origin/HEAD', 'origin', ' ', '', '', '2 days ago', 'Fix it'],
        ['refs/remotes/origin/main', 'origin/main', ' ', '', '', '2 days ago', 'Fix it'],
        ['refs/remotes/origin/feature/y', 'origin/feature/y', ' ', '', '', '1 day ago', 'Y'],
    ].map(r => r.join(TAB)).join('\n');
    const branches = parseBranches(`${out}\n`);
    equal(branches.length, 4, 'HEAD pointer skipped');
    equal(branches[0].current, true, 'current');
    equal(branches[0].track, '[ahead 1]', 'track');
    equal(branches[1].subject, 'Add\tx', 'tabs in subjects survive');
    equal(branches[3].name, 'feature/y', 'remote name has the remote removed');
    equal(branches[3].remote, 'origin', 'remote');

    const choices = branchChoices(branches);
    equal(choices.map(c => c.label).join(','), 'main,feature/x,origin/feature/y', 'local first, remote-only after');
    equal(choices[2].remote, 'origin', 'remote-only branches need a local copy');
}

export function parsesStatus() {
    const status = parseStatus([
        '# branch.oid abc', '# branch.head feature', '# branch.upstream origin/feature', '# branch.ab +2 -3',
        '1 .M N... 100644 100644 100644 a b file.js', '? new.txt', ''].join('\n'));
    equal(status.branch, 'feature', 'branch');
    equal(status.ahead, 2, 'ahead');
    equal(status.behind, 3, 'behind');
    equal(status.changes, 1, 'tracked changes');
    equal(status.untracked, 1, 'untracked files');
    equal(parseStatus('# branch.head (detached)\n').branch, null, 'detached');
}

export function reviewWithoutAPullRequestReportsInTheChat() {
    const prompt = reviewPrompt('MAR-10', 'release/15', null, {kind: 'command', name: 'review-pr'}, {noPr: true});
    ok(prompt.includes('There is no pull request yet') && prompt.includes('post nothing'), 'nothing is posted');
    ok(prompt.includes('git diff release/15...MAR-10') && prompt.includes('git log release/15..MAR-10'), 'the range');
    ok(prompt.includes('numbered list') && prompt.includes('file:line') && prompt.includes('how to fix it'), 'fixable findings');
    ok(!prompt.startsWith('/review-pr') && !prompt.includes('gh pr review'), 'the PR reviewer and gh are not used');
    ok(prompt.includes('Do not change files'), 'read only until asked');
}

export function sourceListOffersEveryBranchOnOrigin() {
    const branches = parseBranches('refs/heads/main\tmain\t*\torigin/main\t\t2 days ago\tx\n' +
        'refs/remotes/origin/main\torigin/main\t\t\t\t2 days ago\tx');
    const choices = sourceChoices(branches, ['main', 'zeta', 'alpha']);
    equal(choices.map(c => c.label), ['main', 'origin/alpha', 'origin/zeta'], 'local first, then the rest of origin by name');
    equal(choices[1].remote, 'origin', 'picking one downloads it');
}

export function reviewPromptNamesTheRange() {
    ok(reviewPrompt('feat', 'origin/main').includes('origin/main...feat'), 'range');
    ok(reviewPrompt('feat', null).includes('git diff feat'), 'no base');
    const withPr = reviewPrompt('MAR-10', 'release/15', 42);
    ok(withPr.includes('pull request #42'), 'the pull request number from the link');
    ok(withPr.includes('gh pr review <number> --comment') && withPr.includes('--approve'), 'comments or approval');
    ok(withPr.includes('code-review') && withPr.includes('--comment'), 'the code-review skill, with comments');
    ok(withPr.includes('git diff release/15...MAR-10') && withPr.includes('Do not report problems'), 'only the PR diff');
    ok(reviewPrompt('x', 'main').length < 900, 'the prompt stays short');
    ok(withPr.includes('gh api graphql') && withPr.includes('isResolved'), 'earlier comments are checked');
    ok(reviewPrompt('feat', 'main').includes('gh pr view feat'), 'the pull request is looked up by branch');
    equal(reviewPrompt('MAR-10', 'release/15', 42, {kind: 'command', name: 'review-pr'}), '/review-pr 42',
        'a repository command gets the target only');
    equal(reviewPrompt('MAR-10', 'release/15', null, {kind: 'command', name: 'review-pr'}), '/review-pr MAR-10',
        'a command without a pull request gets the branch');
    const agent = reviewPrompt('MAR-10', 'release/15', 42, {kind: 'agent', name: 'pr-reviewer'});
    ok(agent.includes('subagent_type `pr-reviewer`') && agent.includes('pull request #42'), 'the repository agent');
    ok(!agent.includes('gh pr review <number>'), 'the agent does its own posting and verdict');
}

export function readsReviewFindings() {
    const reply = 'Two problems:\n\n1. **`src/a.js:12`**: the loop never ends\n   because i is not increased.\n' +
        '2) src/b.js:3: missing null check\n\nTo check:\n1. run the tests\n';
    equal(reviewFindings(reply), [{number: 1, text: 'src/a.js:12: the loop never ends'},
        {number: 2, text: 'src/b.js:3: missing null check'}], 'first list only, marks dropped');
    equal(reviewFindings('Nothing to fix.'), [], 'none');
    equal(reviewFindings('3. starts at three'), [], 'a list starts at 1');
}
