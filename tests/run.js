// Unit tests for the parts that don't need GNOME Shell. Run: make test
// (or: gjs -m tests/run.js). Each test file exports {name: fn}; a test fails
// by throwing.
import GLib from 'gi://GLib';
import System from 'system';

const FILES = ['client', 'markdown', 'completions', 'catalog', 'attachments', 'choices', 'usage', 'planUsage', 'promptRecall', 'git', 'review', 'locate', 'setup', 'manage', 'sessions', 'errors', 'tools', 'share', 'history'];

let failed = 0;
let passed = 0;
for (const file of FILES) {
    // eslint-disable-next-line no-await-in-loop
    const tests = await import(`./${file}.test.js`);
    for (const [name, test] of Object.entries(tests)) {
        try {
            // eslint-disable-next-line no-await-in-loop
            await test();
            passed++;
        } catch (e) {
            failed++;
            printerr(`FAIL ${file}: ${name}\n  ${e.message}`);
        }
    }
}
print(`${passed} passed, ${failed} failed`);
GLib.MainContext.default().iteration(false);
System.exit(failed ? 1 : 0);
