var I = Main.panel.statusArea['claude-dock@majid-ali-watto.github.io'];
var P = I._panel;
var M = P._manage;
P.switchTo(P.newChat({cwd: '@ROOT@'}));
P.showManage('skills');
M._token++;
M._list.destroy_all_children();
M._heading('Yours, for all projects');
M._card({title: 'commit-helper', subtitle: 'Writes commit messages in our team\'s style when I ask for a commit',
    actions: [{label: 'Edit', run() {}}]});
M._card({title: 'release-notes', subtitle: 'Turns merged pull requests into release notes',
    actions: [{label: 'Edit', run() {}}]});
M._heading('In this folder');
M._card({title: 'gnome-shell-style', subtitle: 'Follow GNOME Shell\'s own code style when editing this extension',
    actions: [{label: 'Edit', run() {}}]});
'skills';
