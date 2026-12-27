/* mcq open / --open: launch commands per OS, launcher fallbacks and the wait loop (cli/open.js). */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const Open = require('../cli/open.js');
const { parse } = require('../cli/args.js');

const URL = 'https://www.mycleaners.store/#mcq-open';

test('open: launch command per OS, fixed URL only', () => {
  assert.equal(Open.OPEN_URL, URL); assert.equal(Open.STORE_URL, 'https://www.mycleaners.store/');
  assert.deepEqual(Open.launchCommands('darwin'), [{ file: 'open', args: ['-a', 'Google Chrome', URL], waitExit: true }]);
  assert.deepEqual(Open.launchCommands('darwin', { dataDir: '/tmp/p' }), [{ file: 'open', args: ['-a', 'Google Chrome', '--args', '--user-data-dir=/tmp/p', URL], waitExit: true }]);
  assert.deepEqual(Open.launchCommands('darwin', { browser: 'both' }).map(c => c.args[1]), ['Google Chrome', 'Chromium']);
  assert.deepEqual(Open.launchCommands('win32'), [{ file: 'cmd.exe', args: ['/d', '/s', '/c', `"start "" chrome ${URL}"`], verbatim: true, waitExit: true }]);
  assert.equal(Open.launchCommands('win32', { dataDir: 'C:\\Users\\A B\\p"x' })[0].args[3], `"start "" chrome --user-data-dir="C:\\Users\\A B\\px" ${URL}"`, 'quotes kept out of the path');
  assert.deepEqual(Open.launchCommands('linux').map(c => c.file), ['google-chrome', 'google-chrome-stable']);
  assert.deepEqual(Open.launchCommands('linux', { browser: 'chromium', dataDir: '/d' }), [{ file: 'chromium', args: ['--user-data-dir=/d', URL] }, { file: 'chromium-browser', args: ['--user-data-dir=/d', URL] }]);
  for (const p of ['darwin', 'win32', 'linux']) for (const b of ['chrome', 'chromium', 'both'])
    for (const c of Open.launchCommands(p, { browser: b })) assert.ok((' ' + c.args.join(' ')).replace(/"$/, '').endsWith(' ' + URL), `${p}/${b}: URL last`);
});

// A fake spawn: behaviour per file -> 'enoent' | 'spawn' | exit code number.
function fakeSpawn(plan, calls) {
  return (file, args, opts) => {
    calls.push({ file, args, opts });
    const c = new EventEmitter(); c.unref = () => { c.unrefed = true; };
    const b = plan[file];
    setImmediate(() => {
      if (b === 'enoent' || b === undefined) return c.emit('error', Object.assign(new Error('nope'), { code: 'ENOENT' }));
      c.emit('spawn');
      if (typeof b === 'number') c.emit('exit', b);
    });
    return c;
  };
}

test('open: launcher falls back on ENOENT or a failing open -a; detached, verbatim on Windows', async () => {
  let calls = [];
  let r = await Open.launch({}, 'linux', fakeSpawn({ 'google-chrome-stable': 'spawn' }, calls));
  assert.equal(r.started, true); assert.deepEqual(calls.map(c => c.file), ['google-chrome', 'google-chrome-stable']);
  assert.equal(calls[1].opts.detached, true); assert.equal(calls[1].opts.stdio, 'ignore');
  calls = [];
  r = await Open.launch({ MCQ_BROWSER: 'both' }, 'darwin', fakeSpawn({ open: 1 }, calls));
  assert.equal(r.started, false, 'open -a exits 1 when the app is missing'); assert.deepEqual(r.tried, ['open', 'open']);
  calls = [];
  r = await Open.launch({}, 'darwin', fakeSpawn({ open: 0 }, calls));
  assert.equal(r.started, true); assert.equal(calls.length, 1);
  calls = [];
  r = await Open.launch({ MCQ_CHROME_USER_DATA_DIR: 'C:\\p' }, 'win32', fakeSpawn({ 'cmd.exe': 0 }, calls));
  assert.equal(r.started, true); assert.equal(calls[0].opts.windowsVerbatimArguments, true);
  calls = [];
  r = await Open.launch({ MCQ_NO_LAUNCH: '1' }, 'darwin', fakeSpawn({ open: 0 }, calls));
  assert.equal(r.started, false); assert.equal(calls.length, 0, 'MCQ_NO_LAUNCH: nothing spawned');
  r = await Open.launch({}, 'linux', fakeSpawn({}, []));
  assert.deepEqual(r, { started: false, tried: ['google-chrome', 'google-chrome-stable'] });
});

// Status codes in sequence; the clock moves on every sleep.
function rig(codes, { started = true } = {}) {
  let t = 0, i = 0; const lines = [], launches = [];
  return {
    lines, launches,
    deps: {
      now: () => t, sleep: async ms => { t += ms; },
      diagnose: async () => ({ code: codes[Math.min(i++, codes.length - 1)], message: 'm' }),
      launch: async () => { launches.push(t); return started ? { started: true } : { started: false, tried: ['open'] }; },
      log: l => lines.push(l),
    },
  };
}

test('open: wait loop walks each status code to ok, opening one tab', async () => {
  const r = rig(['chrome_not_running', 'chrome_not_running', 'extension_missing', 'not_signed_in', 'not_signed_in', 'ok']);
  const d = await Open.openAndWait(r.deps, 90);
  assert.equal(d.code, 'ok'); assert.equal(r.launches.length, 1, 'one launch');
  assert.deepEqual(d.opened.steps.map(s => s.code), ['chrome_not_running', 'extension_missing', 'not_signed_in', 'ok'], 'each change once');
  assert.equal(d.opened.launched, true); assert.equal(d.opened.waitedMs, 5 * Open.POLL_MS);
  assert.ok(r.lines.some(l => l.includes(Open.STORE_URL)));
});

test('open: already ok opens nothing; final codes are not waited on; timeout keeps the last code', async () => {
  for (const code of ['ok', 'helper_not_registered', 'agent_access_off', 'error']) {
    const r = rig([code]);
    const d = await Open.openAndWait(r.deps, 90);
    assert.equal(d.code, code); assert.equal(r.launches.length, 0, code); assert.equal(d.opened.launched, false);
  }
  let r = rig(['not_signed_in']);
  let d = await Open.openAndWait(r.deps, 30);
  assert.equal(d.code, 'not_signed_in'); assert.match(d.message, /^After 30 s: Still signed out: auto sign-in is off or failed/);
  assert.equal(d.opened.waitedMs, 30000);
  r = rig(['extension_missing']);
  d = await Open.openAndWait(r.deps, 10);
  assert.match(d.message, /chrome:\/\/extensions/);
  r = rig(['chrome_not_running'], { started: false });
  d = await Open.openAndWait(r.deps, 90);
  assert.equal(d.code, 'chrome_not_running'); assert.match(d.message, /Could not start Chrome \(tried open\)/); assert.equal(d.opened.waitedMs, 0, 'no waiting when nothing started');
});

test('open: a passing error while waiting does not end the wait; a lasting one does', async () => {
  // Live run 2026-12-28: one "Network error talking to the portal" ended the wait after 48 s.
  let r = rig(['not_signed_in', 'not_signed_in', 'error', 'not_signed_in', 'error', 'error', 'ok']);
  let d = await Open.openAndWait(r.deps, 90);
  assert.equal(d.code, 'ok', 'kept waiting through passing errors');
  r = rig(['not_signed_in', 'error']);                     // the error never goes away
  d = await Open.openAndWait(r.deps, 90);
  assert.equal(d.code, 'error'); assert.equal(d.opened.waitedMs, (Open.TRANSIENT_MAX + 1) * Open.POLL_MS, 'gives up after a few errors in a row');
  r = rig(['not_signed_in', 'error', 'not_signed_in', 'error']);
  d = await Open.openAndWait(r.deps, 10);
  assert.equal(d.code, 'not_signed_in', 'timing out on a passing error reports the state behind it');
  assert.match(d.message, /^After 10 s: Still signed out/);
});

test('open: args', () => {
  assert.deepEqual(parse(['open']), { cmd: 'open', args: { wait: 90 }, json: false, help: false });
  assert.equal(parse(['open', '--wait', '600']).args.wait, 600);
  for (const bad of [['open', '--wait', '0'], ['open', '--wait', '601'], ['open', '--wait', '1.5'], ['open', 'https://evil.example'], ['open', '--open'],
    ['config', '--open'], ['schema', 'new-order', '--open'], ['uninstall', '--open'], ['open', '--url', 'x']]) assert.throws(() => parse(bad), { code: 'usage' }, bad.join(' '));
  assert.equal(parse(['status']).open, undefined, 'no --open: the parse result is as before');
  assert.equal(parse(['status', '--open']).open, true);
  assert.equal(parse(['--open', 'find', '455']).open, true);
  assert.deepEqual(parse(['find', '--open', '455']).args, { query: '455' }, '--open is not part of the query');
  assert.equal(parse(['orders', 'list', '--open', '--json']).open, true);
});
