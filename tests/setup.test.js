import {describeSetup, needsAttention, signedIn} from '../src/lib/claude/setup.js';
import {equal, ok} from './assert.js';

export function readsSignInFromAuthStatus() {
    equal(signedIn({stdout: '{"loggedIn": true}'}), true, 'signed in');
    equal(signedIn({stdout: '{"loggedIn": false}'}), false, 'signed out');
    equal(signedIn({stdout: 'unknown command'}), null, 'older CLI');
}

export function reportsAMissingCli() {
    const report = {argv: null, version: null, signedIn: null, missing: []};
    ok(describeSetup(report).includes('installs it for you'), 'offers the installer');
    ok(describeSetup(report, 'The Claude command in Settings ("x") was not found.').startsWith('The Claude command'),
        'a bad Settings value is named');
    ok(needsAttention(report), 'needs attention');
}

export function reportsSignedOutAndOptionalTools() {
    const report = {argv: ['/x/claude'], version: '2.1 (Claude Code)', signedIn: false,
        missing: [{program: 'gh', needed: 'PR reviews'}]};
    const text = describeSetup(report);
    ok(text.includes('not signed in'), 'says so');
    ok(text.includes('gh isn\'t installed'), 'names the missing tool');
    ok(needsAttention(report), 'signed out needs attention');
    ok(!needsAttention({...report, signedIn: true}), 'optional tools alone do not');
}

export function saysWhenAllIsWell() {
    const text = describeSetup({argv: ['/x/claude'], version: '2.1', signedIn: true, missing: []});
    ok(text.includes('Everything is set up'), text);
}
