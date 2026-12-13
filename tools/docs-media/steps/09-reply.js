var I = Main.panel.statusArea['claude-dock@majid-ali-watto.github.io'];
var P = I._panel;
var c = P.active;
c._record({kind: 'text', text: ' adds the panel button and registers the shortcut:\n\n' +
    '- `Main.wm.addKeybinding(\'toggle-shortcut\', …)` binds **Super+Alt+C**\n' +
    '- its handler calls `this._indicator.menu.toggle()`, which opens or closes the popup\n\n' +
    '**disable()** removes the shortcut and destroys the button.'});
var usage = {inputTokens: 68210, cachedTokens: 64102, outputTokens: 212, quick: false};
c._record({kind: 'end', usage});
c.context = {tokens: 68422, window: 1000000};
c.view.setStatus(null);
// One tool call opened, as a click on its row does.
var opened = c.view._tools.get('t3');
opened.details.show();
opened.chevron.icon_name = 'pan-down-symbolic';
P.refresh();
'reply';
