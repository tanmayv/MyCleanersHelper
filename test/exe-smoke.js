#!/usr/bin/env node
/* Smoke test of a built mcq executable (scripts/build-exe.js). Not part of `npm test`; CI runs it on windows-latest.
 *   node test/exe-smoke.js <path to mcq.exe | mcq>
 * Windows (the release target): first run from a download folder installs to %LOCALAPPDATA%\MyCleanersHelper, adds the
 * user PATH entry and the Chrome registry key; a second run changes nothing; `mcq` resolves on the new PATH; Chrome's
 * native-host launch works end to end (mcq status -> helper -> fake extension); `mcq uninstall` (from the installed copy
 * and from elsewhere) removes all of it and keeps the other PATH entries.
 * macOS/Linux: the same exe in a sandbox (MCQ_DATA_DIR, MCQ_CHROME_USER_DATA_DIR): registration + native-host e2e. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn, spawnSync, execFileSync } = require('node:child_process');

const EXT_ID = 'lplikmongifhhekaaddbbpdlbmhemonk';
const HOST = 'com.mycleaners.quick';
const WIN = process.platform === 'win32';
const src = path.resolve(process.argv[2] || '');
if (!process.argv[2] || !fs.existsSync(src)) { console.error('usage: node test/exe-smoke.js <mcq executable>'); process.exit(2); }

let step = 0;
const ok = msg => console.log(`ok ${++step} - ${msg}`);
function mcq(exe, args, env = {}, opts = {}) {
  const r = spawnSync(exe, args, { encoding: 'utf8', env: { ...process.env, ...env }, timeout: 120000, windowsHide: true, ...opts });
  if (r.error) throw r.error;
  return { code: r.status, out: r.stdout, err: r.stderr, json: (() => { try { return JSON.parse(r.stdout); } catch { return null; } })() };
}

/* ---------- registry helpers (Windows) ---------- */
const reg = (...a) => { try { return execFileSync('reg.exe', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; } };
const regVal = out => { const m = out && /[ \t](REG_EXPAND_SZ|REG_SZ)(?:[ \t]+(.*?))?[ \t]*\r?$/m.exec(out); return m ? (m[2] || '') : null; };
const userPath = () => regVal(reg('query', 'HKCU\\Environment', '/v', 'Path')) || '';
const entries = v => v.split(';').filter(Boolean);
const same = (a, b) => a.replace(/\\+$/, '').toLowerCase() === b.replace(/\\+$/, '').toLowerCase();
const expand = v => v.replace(/%([^%]+)%/g, (m, k) => process.env[k] ?? process.env[Object.keys(process.env).find(x => x.toLowerCase() === k.toLowerCase())] ?? m);
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------- native-host end to end: Chrome's launch, then mcq status through it ---------- */
function frame(obj) { const b = Buffer.from(JSON.stringify(obj)); const h = Buffer.alloc(4); h.writeUInt32LE(b.length); return Buffer.concat([h, b]); }
async function hostE2E(exe, dataDir, env) {
  const child = spawn(exe, [`chrome-extension://${EXT_ID}/`, '--parent-window=0'], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let buf = Buffer.alloc(0), stderr = '';
  const frames = [];
  child.stderr.on('data', d => { stderr += d; });
  child.stdout.on('data', d => {
    buf = Buffer.concat([buf, d]);
    while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32LE(0)) {
      const len = buf.readUInt32LE(0); const msg = JSON.parse(buf.subarray(4, 4 + len)); buf = buf.subarray(4 + len);
      frames.push(msg);
      // Play the extension: answer the helper's calls.
      if (msg.type === 'call') child.stdin.write(frame({ type: 'reply', id: msg.id, ok: true,
        data: { signedIn: true, store: { storeName: 'Sample Store', storeCode: 'DEMO01' }, open: { processing: 2 }, openTotal: 2, extension: 'smoke' } }));
    }
  });
  const exited = new Promise(r => child.on('exit', code => r(code)));
  const endpoint = path.join(dataDir, 'endpoint.json');
  for (let i = 0; i < 200 && !(frames.some(f => f.type === 'hello') && fs.existsSync(endpoint)); i++) await sleep(100);
  assert.ok(frames.some(f => f.type === 'hello'), 'host said hello on stdout; stderr: ' + stderr);
  assert.ok(fs.existsSync(endpoint), 'endpoint.json written');
  ok(`native-host launch (chrome-extension://${EXT_ID}/ --parent-window=0): hello frame + ${endpoint}`);

  const ep = JSON.parse(fs.readFileSync(endpoint, 'utf8'));
  const health = await new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port: ep.port, path: '/v1/health', headers: { Authorization: 'Bearer ' + ep.token } },
    res => { let b = ''; res.on('data', c => { b += c; }); res.on('end', () => resolve({ code: res.statusCode, body: JSON.parse(b) })); }).on('error', reject));
  assert.equal(health.code, 200); assert.equal(health.body.data.extensionConnected, true);
  ok(`helper health on 127.0.0.1:${ep.port}: helper ${health.body.data.helper}`);

  const st = await new Promise(resolve => {
    const c = spawn(exe, ['status', '--json'], { env: { ...process.env, ...env }, windowsHide: true });
    let out = ''; c.stdout.on('data', d => { out += d; });
    c.on('exit', code => resolve({ code, json: JSON.parse(out) }));
  });
  assert.equal(st.code, 0, JSON.stringify(st.json)); assert.equal(st.json.code, 'ok'); assert.equal(st.json.openTotal, 2);
  ok('mcq status -> helper -> extension: code ok, exit 0');

  child.stdin.end();
  const code = await Promise.race([exited, sleep(10000).then(() => 'timeout')]);
  assert.equal(code, 0, 'host exits when Chrome closes stdin');
  assert.equal(fs.existsSync(endpoint), false, 'endpoint removed on exit');
  ok('host exits 0 when Chrome disconnects and removes endpoint.json');
}

async function unix() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcq-exe-'));
  const env = { MCQ_DATA_DIR: path.join(dir, 'data'), MCQ_CHROME_USER_DATA_DIR: path.join(dir, 'chrome'), MCQ_ASSUME_CHROME: 'stopped' };
  let r = mcq(src, ['status', '--json'], env);
  assert.equal(r.code, 10, r.out + r.err); assert.equal(r.json.registeredNow, true);
  const mf = JSON.parse(fs.readFileSync(path.join(env.MCQ_CHROME_USER_DATA_DIR, 'NativeMessagingHosts', HOST + '.json'), 'utf8'));
  assert.equal(fs.readFileSync(mf.path, 'utf8'), `#!/bin/sh\nexec '${src}' "$@"\n`);
  ok('first run registers the host; wrapper execs the exe itself');
  r = mcq(src, ['status', '--json'], env); assert.equal(r.json.registeredNow, false); ok('second run changes nothing');
  await hostE2E(mf.path, env.MCQ_DATA_DIR, env);
  r = mcq(src, ['uninstall', '--json'], env); assert.equal(r.code, 0); assert.equal(fs.existsSync(mf.path), false); ok('uninstall');
}

async function windows() {
  const dir = path.join(process.env.LOCALAPPDATA, 'MyCleanersHelper');
  const exe = path.join(dir, 'mcq.exe'), manifest = path.join(dir, HOST + '.json');
  const key = `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${HOST}`;
  assert.equal(fs.existsSync(dir), false, `${dir} must not exist before the test`);
  assert.equal(reg('query', key), null, 'no Chrome host key before the test');
  const before = entries(userPath());
  const dl = fs.mkdtempSync(path.join(os.tmpdir(), 'mcq-download-'));
  const downloaded = path.join(dl, 'mcq.exe');
  fs.copyFileSync(src, downloaded);
  const env = { MCQ_ASSUME_CHROME: 'stopped' };

  // 1. First run from the download folder installs everything.
  let r = mcq(downloaded, ['status', '--json'], env);
  assert.equal(r.code, 10, r.out + r.err); assert.equal(r.json.registeredNow, true);
  assert.equal(r.json.installSteps.length, 4, JSON.stringify(r.json.installSteps));
  assert.equal(fs.statSync(exe).size, fs.statSync(src).size);
  const mf = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  assert.ok(same(mf.path, exe)); assert.equal(mf.type, 'stdio'); assert.deepEqual(mf.allowed_origins, [`chrome-extension://${EXT_ID}/`]);
  assert.ok(same(regVal(reg('query', key, '/ve')), manifest), 'registry default value = manifest path');
  const after = entries(userPath());
  assert.equal(after.filter(e => same(e, dir)).length, 1, 'install dir on the user PATH once');
  for (const e of before) assert.ok(after.includes(e), 'kept PATH entry ' + e);
  ok(`first run: copied to ${exe}, manifest, ${key}, user PATH (${before.length} entries kept): ${r.json.installSteps.join('; ')}`);

  // 2. Idempotent: again from the download, then from the installed copy.
  r = mcq(downloaded, ['status', '--json'], env); assert.equal(r.json.registeredNow, false); assert.equal(r.json.installSteps, undefined);
  r = mcq(exe, ['status', '--json'], env); assert.equal(r.json.registeredNow, false);
  assert.equal(entries(userPath()).filter(e => same(e, dir)).length, 1);
  ok('later runs (downloaded and installed copy) change nothing; PATH entry not duplicated');

  // 3. A new terminal finds `mcq` on the user PATH.
  const newPath = [...entries(expand(userPath())), ...entries(process.env.PATH).filter(e => !entries(expand(userPath())).includes(e))].join(';');
  const where = spawnSync('cmd.exe', ['/d', '/c', 'where mcq'], { encoding: 'utf8', env: { ...process.env, PATH: newPath } });
  assert.ok(where.stdout.split(/\r?\n/).some(l => same(l.trim(), exe)), 'where mcq -> ' + where.stdout);
  const schema = spawnSync('cmd.exe', ['/d', '/c', 'mcq schema new-order'], { encoding: 'utf8', env: { ...process.env, PATH: newPath } });
  assert.equal(schema.status, 0); assert.ok(JSON.parse(schema.stdout).$schema || JSON.parse(schema.stdout).type);
  ok('new terminal: `where mcq` finds the installed exe; `mcq schema new-order` runs by name');

  // 4. Double-click (no arguments): reports it is already set up.
  r = mcq(exe, [], env, { input: '' }); assert.equal(r.code, 0); assert.match(r.out, /already set up/); ok('no-argument run reports "already set up"');

  // 5. Chrome starts the installed exe as the native host.
  await hostE2E(exe, dir, {});

  // 6. Uninstall from the installed copy: registry, PATH entry and folder go (the folder a moment after exit).
  r = mcq(exe, ['uninstall', '--json'], env);
  assert.equal(r.code, 0, r.out + r.err);
  for (let i = 0; i < 60 && fs.existsSync(dir); i++) await sleep(500);
  assert.equal(fs.existsSync(dir), false, 'install folder removed');
  assert.equal(reg('query', key), null, 'registry key removed');
  const end = entries(userPath());
  assert.equal(end.filter(e => same(e, dir)).length, 0, 'PATH entry removed');
  assert.deepEqual(end, before, 'user PATH is back to what it was');
  ok(`uninstall from the installed copy reverses everything: ${r.json.removed.join('; ')}`);

  // 7. Install again, uninstall from the downloaded copy (not the installed one).
  r = mcq(downloaded, ['status', '--json'], env); assert.equal(r.json.registeredNow, true);
  r = mcq(downloaded, ['uninstall', '--json'], env); assert.equal(r.code, 0);
  assert.equal(fs.existsSync(dir), false); assert.equal(reg('query', key), null); assert.deepEqual(entries(userPath()), before);
  ok('reinstall + uninstall from the download folder also reverses everything');
}

(WIN ? windows() : unix()).then(() => console.log(`# all ${step} checks passed`), e => { console.error('not ok -', e.stack || e); process.exit(1); });
