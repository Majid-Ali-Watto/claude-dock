var I = Main.panel.statusArea['claude-dock@majid-ali-watto.github.io'];
var P = I._panel;
var M = P._manage;
// What the popup shows when Claude Code is installed but nobody is signed in.
P.switchTo(P.newChat({cwd: '@ROOT@'}));
P.sayActions('You\'re not signed in yet. Choose how you\'d like to sign in; it only takes a minute.', [
    {label: 'Sign in with your Claude account', run() {}},
    {label: 'Sign in with the Anthropic Console', run() {}},
    {label: 'Sign in with SSO', run() {}},
    {label: 'Use an API key or a cloud provider…', run() {}},
    {label: 'Check again', run() {}},
]);
'signin';
