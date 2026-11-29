var I = Main.panel.statusArea['claude-quick-ask@learning.local'];
var P = I._panel;
var M = P._manage;
P._switchTo(P._newChat({cwd: '@ROOT@'}));
P._showManage('skills');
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
