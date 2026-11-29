var I = Main.panel.statusArea['claude-quick-ask@learning.local'];
var P = I._panel;
// A review chat with a scripted state (no git or request involved), so the picture doesn't depend on this checkout.
P._reviewState.path = P._reviewState.repo = '@ROOT@'; // set first, so the chat doesn't read the repository
var c = P._newChat({cwd: '@ROOT@', review: true});
c.title = 'Review: feature/login';
P._switchTo(c);
Object.assign(P._reviewState, {
    status: {branch: 'feature/login', upstream: 'origin/feature/login', ahead: 0, behind: 2, changes: 0, untracked: 0},
    base: 'origin/main',
    message: {text: 'Fetched all remotes.', error: false},
});
c.items.push({kind: 'user', text: 'Review pull request #42 (feature/login into origin/main) as a pull request reviewer.\n\n1. Pull request: It is #42.\n2. Earlier reviews: ...\n3. Review the change with the code-review skill.'});
c.items.push({kind: 'text', text: '**Problems**\n\n' +
    '- `src/login.js:42`: the password is compared with `==`, so `0` and `"0"` match; use a constant-time comparison\n' +
    '- `src/login.js:57`: the error message tells whether the user exists\n' +
    '- no test covers a wrong password\n\n' +
    '**Good**\n\n- the session cookie is `HttpOnly` and `SameSite=Strict`'});
c.items.push({kind: 'end', usage: null});
c._view = null; // rebuilt from the items above
P._refresh();
P._showBody('chat');
'review';
