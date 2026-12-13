var I = Main.panel.statusArea['claude-dock@majid-ali-watto.github.io'];
var P = I._panel;
Main.overview.hide();
I._settings.set_string('working-directory', '@ROOT@');
P.active.cwd = '@ROOT@'; // the chat made at startup used the default folder
// The popup's own checks and lists go to a stand-in CLI, never to a real account.
I._settings.set_string('claude-command', '@ROOT@/tools/docs-media/fake-claude.sh');
I._settings.set_string('model', 'claude-opus-5-5');
I._settings.set_string('effort', 'high');
I._settings.set_boolean('quick-mode', false);
// Fixed plan usage, so the images don't show (or fetch) a real account's numbers.
var hours = h => Date.now() + h * 3600 * 1000;
I._planUsage.windows = [
    {id: 'session', label: 'Session (5h)', percent: 42, resetsAt: hours(2.3), resetsText: null, limited: false},
    {id: 'week', label: 'Week', percent: 17, resetsAt: hours(24 * 5 + 6), resetsText: null, limited: false},
];
I._planUsage.updated = Date.now();
'setup';
