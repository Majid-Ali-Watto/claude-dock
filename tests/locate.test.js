import {findClaude, knownLocations, parseCommand, pathFromProbe} from '../src/lib/claude/locate.js';
import {equal, ok} from './assert.js';

export function knownLocationsCoverTheCommonInstallers() {
    const places = knownLocations('/home/u', {NPM_CONFIG_PREFIX: '/opt/npm', BUN_INSTALL: '/home/u/.bun2'});
    for (const path of ['/home/u/.local/bin/claude', '/home/u/.claude/local/claude', '/home/u/.npm-global/bin/claude',
        '/opt/npm/bin/claude', '/home/u/.bun2/bin/claude', '/usr/local/bin/claude', '/home/linuxbrew/.linuxbrew/bin/claude'])
        ok(places.includes(path), path);
    ok(!places.some(p => p.includes('undefined') || p.includes('null')), 'unset variables add nothing');
}

export function parsesWrapperCommands() {
    equal(parseCommand('distrobox enter dev -- claude'), ['distrobox', 'enter', 'dev', '--', 'claude'], 'words');
    equal(parseCommand('"/opt/my tools/claude" --x'), ['/opt/my tools/claude', '--x'], 'quotes');
}

export function readsThePathFromNoisyShellOutput() {
    equal(pathFromProbe('Welcome!\nbash: no job control\n/home/u/.nvm/versions/node/v22/bin/claude\n'),
        '/home/u/.nvm/versions/node/v22/bin/claude', 'last absolute path');
    equal(pathFromProbe("alias claude='x'\n"), null, 'an alias is not a path');
    equal(pathFromProbe(''), null, 'nothing');
}

export async function aSettingWinsAndKeepsItsArguments() {
    equal(await findClaude('/bin/sh -c'), ['/bin/sh', '-c'], 'path and arguments');
}

export async function aBadSettingIsAnErrorNotASilentFallback() {
    let message = '';
    try {
        await findClaude('/definitely/not/here --x');
    } catch (e) {
        message = e.message;
    }
    ok(message.includes('in Settings'), message);
}
