var I = Main.panel.statusArea['claude-dock@majid-ali-watto.github.io'];
var P = I._panel;
var M = P._manage;
P.switchTo(P.newChat({cwd: '@ROOT@'}));
P.showManage('plugins');
M._token++;
M._top.get_first_child().set_text('github');
M._list.destroy_all_children();
M._heading('Results for “github”');
M._card({title: 'github', subtitle: 'Work with GitHub issues, pull requests and Actions from Claude Code',
    actions: [{label: 'Install', run() {}}]});
M._card({title: 'github-actions-helper', subtitle: 'Explain and fix failing GitHub Actions runs',
    actions: [{label: 'Install', run() {}}]});
M._card({title: 'gh-pr-toolkit', subtitle: 'Review, summarise and triage pull requests'}).add_child(new (imports.gi.St.Label)({text: 'Installed', style_class: 'qa-card-subtitle'}));
'plugins';
