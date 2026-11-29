var I = Main.panel.statusArea['claude-quick-ask@learning.local'];
var P = I._panel;
var M = P._manage;
// What the popup shows when Claude Code is installed but nobody is signed in.
P._switchTo(P._newChat({cwd: '@ROOT@'}));
P._sayActions('You\'re not signed in yet. Choose how you\'d like to sign in; it only takes a minute.', [
    {label: 'Sign in with your Claude account', run() {}},
    {label: 'Sign in with the Anthropic Console', run() {}},
    {label: 'Sign in with SSO', run() {}},
    {label: 'Use an API key or a cloud provider…', run() {}},
    {label: 'Check again', run() {}},
]);
'signin';
