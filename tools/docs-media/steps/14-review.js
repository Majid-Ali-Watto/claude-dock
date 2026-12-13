var I = Main.panel.statusArea['claude-dock@majid-ali-watto.github.io'];
var P = I._panel;
// A review chat with a scripted state (no git or request involved), so the picture doesn't depend on this checkout.
P.review._state.path = P.review._state.repo = '@ROOT@'; // set first, so the chat doesn't read the repository
var c = P.newChat({cwd: '@ROOT@', review: true});
c.title = 'Review: feature/login → main';
P.switchTo(c);
Object.assign(P.review._state, {
    status: {branch: 'feature/login', upstream: 'origin/feature/login', ahead: 0, behind: 2, changes: 0, untracked: 0},
    base: 'origin/main',
    message: {text: 'Fetched. 24 branches on origin are in Source; 4 are downloaded.', error: false},
});
c.items.push({kind: 'user', text: 'Review branch feature/login into main. There is no pull request yet, so post nothing on GitHub.\n\n1. Read the change (git diff main...feature/login) and its commits.\n2. Look for real problems only.\n3. Report them here as a numbered list, most serious first.'});
c.items.push({kind: 'notice', text: 'There is no open pull request for these branches yet, so nothing is posted on GitHub: the problems are listed here for you to fix.', level: 'info'});
c.items.push({kind: 'text', text: '**Problems**\n\n' +
    '- `src/login.js:42`: the password is compared with `==`, so `0` and `"0"` match; use a constant-time comparison\n' +
    '- `src/login.js:57`: the error message tells whether the user exists\n' +
    '- no test covers a wrong password\n\n' +
    '**Good**\n\n- the session cookie is `HttpOnly` and `SameSite=Strict`'});
c.items.push({kind: 'end', usage: null});
c._view = null; // rebuilt from the items above
P.refresh();
P.showBody('chat');
P.review._offerNextSteps(c, {head: 'feature/login', base: 'main', pr: null});
'review';
