'use strict';
/* Windows self-install logic (helper/winstall.js) against a fake registry + file system, so it runs on any OS.
 * The real reg.exe / PowerShell path is covered by test/exe-smoke.js on windows-latest in CI. */
const test = require('node:test');
const assert = require('node:assert/strict');
const W = require('../helper/winstall.js');

const DIR = 'C:\\Users\\sample\\AppData\\Local\\MyCleanersHelper';
const ENV = { LOCALAPPDATA: 'C:\\Users\\sample\\AppData\\Local' };
const DOWNLOAD = 'C:\\Users\\sample\\Downloads\\mcq.exe';

function fakeSys({ path = '%USERPROFILE%\\bin;C:\\Tools' } = {}) {
  const reg = new Map([[W.ENV_KEY + '|Path', { type: 'REG_EXPAND_SZ', value: path }]]);
  const files = new Map([[DOWNLOAD, 'EXE-v1']]);
  const calls = [];
  const sys = {
    calls, reg, files, laterRemoved: [],
    regGet: (key, name) => reg.get(key + '|' + (name || '')) || null,
    regSetDefault: (key, value) => { calls.push('regSet ' + key); reg.set(key + '|', { type: 'REG_SZ', value }); },
    regDelete: key => { calls.push('regDelete ' + key); return reg.delete(key + '|'); },
    setUserPath: value => { calls.push('setPath'); reg.set(W.ENV_KEY + '|Path', { type: 'REG_EXPAND_SZ', value }); },
    read: f => files.has(f) ? Buffer.from(files.get(f)) : null,
    write: (f, d) => { calls.push('write ' + f); files.set(f, String(d)); },
    copy: (a, b) => { calls.push('copy'); files.set(b, files.get(a)); },
    sameFile: (a, b) => files.has(a) && files.get(a) === files.get(b),
    exists: f => files.has(f) || [...files.keys()].some(k => k.startsWith(f + '\\')),
    unlink: f => files.delete(f),
    removeDir: d => { calls.push('removeDir'); for (const k of [...files.keys()]) if (k.startsWith(d + '\\')) files.delete(k); },
    removeDirLater: d => { calls.push('removeDirLater'); sys.laterRemoved.push(d); },
  };
  return sys;
}

test('winstall: path helpers compare like Windows and keep other entries', () => {
  assert.equal(W.samePath('C:\\A\\b\\', 'c:\\a\\B'), true);
  assert.equal(W.pathHas('C:\\x;%USERPROFILE%\\bin; c:\\users\\sample\\appdata\\local\\mycleanershelper\\ ', DIR), true);
  assert.equal(W.pathAdd('C:\\x;;C:\\y;', DIR), `C:\\x;C:\\y;${DIR}`);
  assert.equal(W.pathAdd(`C:\\x;${DIR}\\`, DIR), `C:\\x;${DIR}\\`, 'already there: unchanged');
  assert.equal(W.pathAdd('', DIR), DIR);
  assert.equal(W.pathRemove(`%USERPROFILE%\\bin;${DIR.toLowerCase()}\\;C:\\Tools`, DIR), '%USERPROFILE%\\bin;C:\\Tools');
});

test('winstall: parses reg.exe query output (default value, spaces, empty, CRLF)', () => {
  const out = `\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_EXPAND_SZ    %USERPROFILE%\\bin;C:\\Program Files\\x\r\n\r\n`;
  assert.deepEqual(W.regValue(out), { type: 'REG_EXPAND_SZ', value: '%USERPROFILE%\\bin;C:\\Program Files\\x' });
  assert.deepEqual(W.regValue('HKEY_CURRENT_USER\\Software\\k\n    (Default)    REG_SZ    C:\\a b\\m.json\n'), { type: 'REG_SZ', value: 'C:\\a b\\m.json' });
  assert.deepEqual(W.regValue('HKEY_CURRENT_USER\\Environment\r\n    Path    REG_SZ    \r\n'), { type: 'REG_SZ', value: '' });
  assert.equal(W.regValue(''), null);
});

test('winstall: first run installs all four pieces, the second run changes nothing', () => {
  const sys = fakeSys();
  const r = W.ensure({ execPath: DOWNLOAD, env: ENV, sys });
  assert.equal(r.changed, true); assert.equal(r.steps.length, 4, r.steps.join('\n'));
  assert.equal(sys.files.get(DIR + '\\mcq.exe'), 'EXE-v1');
  const mf = JSON.parse(sys.files.get(DIR + '\\com.mycleaners.quick.json'));
  assert.equal(mf.path, DIR + '\\mcq.exe'); assert.equal(mf.type, 'stdio');
  assert.deepEqual(mf.allowed_origins, ['chrome-extension://lplikmongifhhekaaddbbpdlbmhemonk/']);
  assert.equal(sys.reg.get(W.REG_KEYS.chrome + '|').value, DIR + '\\com.mycleaners.quick.json');
  assert.equal(sys.reg.get(W.ENV_KEY + '|Path').value, `%USERPROFILE%\\bin;C:\\Tools;${DIR}`, 'appended, %VAR% kept unexpanded');
  assert.equal(sys.reg.has(W.REG_KEYS.chromium + '|'), false, 'chromium only when asked');

  sys.calls.length = 0;
  for (const execPath of [DOWNLOAD, DIR + '\\mcq.exe']) {
    const again = W.ensure({ execPath, env: ENV, sys });
    assert.equal(again.changed, false); assert.deepEqual(again.steps, []);
  }
  assert.deepEqual(sys.calls, [], 'no writes on later runs');
});

test('winstall: repairs only what is missing; a new build is copied over; chromium/both', () => {
  const sys = fakeSys();
  W.ensure({ execPath: DOWNLOAD, env: ENV, sys });
  sys.reg.delete(W.REG_KEYS.chrome + '|'); sys.calls.length = 0;
  let r = W.ensure({ execPath: DIR + '\\mcq.exe', env: ENV, sys });
  assert.deepEqual(sys.calls, ['regSet ' + W.REG_KEYS.chrome]); assert.equal(r.steps.length, 1);

  sys.files.set(DOWNLOAD, 'EXE-v2'); sys.calls.length = 0;
  r = W.ensure({ execPath: DOWNLOAD, env: ENV, sys });
  assert.deepEqual(sys.calls, ['copy']); assert.equal(sys.files.get(DIR + '\\mcq.exe'), 'EXE-v2');

  sys.calls.length = 0;
  r = W.ensure({ execPath: DIR + '\\mcq.exe', env: { ...ENV, MCQ_BROWSER: 'both' }, sys });
  assert.deepEqual(sys.calls, ['regSet ' + W.REG_KEYS.chromium]);
  assert.throws(() => W.ensure({ execPath: DOWNLOAD, env: { ...ENV, MCQ_BROWSER: 'edge' }, sys }), /MCQ_BROWSER/);
});

test('winstall: a locked mcq.exe (Chrome runs the helper) gives a clear helper_not_registered', () => {
  const sys = fakeSys();
  W.ensure({ execPath: DOWNLOAD, env: ENV, sys });
  sys.files.set(DOWNLOAD, 'EXE-v2');
  sys.copy = () => { throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }); };
  assert.throws(() => W.ensure({ execPath: DOWNLOAD, env: ENV, sys }), e => e.code === 'helper_not_registered' && /Close Chrome/.test(e.message));
  assert.throws(() => W.installDir({}), e => e.code === 'helper_not_registered');
});

test('winstall: uninstall reverses everything; from the installed copy the folder goes after exit', () => {
  for (const [execPath, how] of [[DIR + '\\mcq.exe', 'removeDirLater'], [DOWNLOAD, 'removeDir']]) {
    const sys = fakeSys();
    W.ensure({ execPath: DOWNLOAD, env: { ...ENV, MCQ_BROWSER: 'both' }, sys });
    sys.calls.length = 0;
    const r = W.uninstall({ execPath, env: ENV, sys });
    assert.ok(sys.calls.includes('regDelete ' + W.REG_KEYS.chrome) && sys.calls.includes('regDelete ' + W.REG_KEYS.chromium));
    assert.equal(sys.reg.get(W.ENV_KEY + '|Path').value, '%USERPROFILE%\\bin;C:\\Tools', 'PATH back to the original');
    assert.ok(sys.calls.includes(how), `${how} for ${execPath}`);
    assert.equal(r.removed.length, 4);
    if (how === 'removeDir') assert.equal(sys.exists(DIR), false);
    const again = W.uninstall({ execPath: DOWNLOAD, env: ENV, sys: how === 'removeDir' ? sys : fakeSys() });
    assert.deepEqual(again.removed, [], 'nothing left to remove');
  }
});
