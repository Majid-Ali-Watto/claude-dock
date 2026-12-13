var I = Main.panel.statusArea['claude-dock@majid-ali-watto.github.io'];
var P = I._panel;
var M = P._manage;
P.switchTo(P.newChat({cwd: '@ROOT@'}));
// Demo servers: the real list is never read for the images.
P.showManage('mcp');
M._token++; // drops the stand-in CLI's (empty) answer
M._list.destroy_all_children();
M._heading('3 servers · 1 needs attention');
M._card({dot: 'warn', title: 'sentry', subtitle: 'Needs sign-in · https://mcp.sentry.dev/mcp',
    actions: [{label: 'Sign in', run() {}}, {label: 'Remove', confirm: 'Remove sentry?', run() {}}]});
M._card({dot: 'ok', title: 'context7', subtitle: 'Connected · https://mcp.context7.com/mcp',
    actions: [{label: 'Remove', confirm: 'Remove context7?', run() {}}]});
M._card({dot: 'ok', title: 'files', subtitle: 'Connected · npx -y @modelcontextprotocol/server-filesystem ~/projects',
    actions: [{label: 'Remove', confirm: 'Remove files?', run() {}}]});
'mcp';
