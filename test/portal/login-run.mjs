#!/usr/bin/env node
// Auto sign-in (extension/login.js) on test/portal/login.html. Clicks and keys are sent as real (trusted) input
// through CDP, as a person would.
//   node test/portal/login-run.mjs              # starts its own headless Chrome with a throwaway profile (default)
//   node test/portal/login-run.mjs --chrome /path/to/chrome
//   node test/portal/login-run.mjs --cdp http://127.0.0.1:9222   # an existing browser (a visible tab: background tabs
//                                                                 # of http pages get no CDP input)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
let cdp = arg('--cdp', null), chrome = null, profile = null;
if (!cdp) {
  const exe = arg('--chrome', process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    : process.platform === 'win32' ? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' : 'google-chrome');
  profile = fs.mkdtempSync(path.join(os.tmpdir(), 'mcq-login-'));
  const port = 20000 + Math.floor(Math.random() * 20000);
  chrome = spawn(exe, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: 'ignore' });
  cdp = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) { try { await fetch(`${cdp}/json/version`); break; } catch { await new Promise(r => setTimeout(r, 100)); } }
}
const server = http.createServer((req, res) => {
  let p = path.normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!/^\/(extension|test)\//.test(p)) p = '/test/portal/login.html';            // "/" and "/store" serve the test page
  const file = path.join(root, p);
  if (!file.startsWith(root + path.sep)) { res.writeHead(404); return res.end(); }
  fs.readFile(file, (e, b) => { if (e) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'Content-Type': p.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(b); });
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const host = new URL(cdp).host;

async function socket(url) {
  const ws = new WebSocket(url.replace(/:\/\/[^/]+/, '://' + host));
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0; const wait = new Map();
  ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id && wait.has(d.id)) { wait.get(d.id)(d); wait.delete(d.id); } };
  const send = (method, params = {}) => new Promise((r, j) => { const i = ++id; wait.set(i, r); ws.send(JSON.stringify({ id: i, method, params }));
    setTimeout(() => { if (wait.delete(i)) j(new Error(`${method} timed out`)); }, 15000); });
  return { send, close: () => ws.close() };
}
const ver = await (await fetch(`${cdp}/json/version`)).json();
const br = await socket(ver.webSocketDebuggerUrl);
const { result: { targetId } } = await br.send('Target.createTarget', { url: `${base}/test/portal/login.html` });
const pg = await socket(`ws://${host}/devtools/page/${targetId}`);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ev = async expr => { const r = await pg.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 500)); return r.result.result.value; };
const info = () => ev('window.__info()');
const until = async (fn, ms = 6000) => { const t0 = Date.now(); for (;;) { const i = await info(); if (fn(i)) return i; if (Date.now() - t0 > ms) return i; await sleep(100); } };
async function click(sel) {
  const p = await ev(`window.rect(${JSON.stringify(sel)})`); assert.ok(p, `${sel} visible`);
  for (const type of ['mousePressed', 'mouseReleased']) await pg.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
}
async function typeKey(sel, ch) { await click(sel); await pg.send('Input.dispatchKeyEvent', { type: 'keyDown', text: ch, key: ch }); await pg.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch }); }
const start = o => ev(`window.start(${JSON.stringify(o)})`);
// Stand-in for the background page's chrome.debugger: carry out the page's click requests as real CDP clicks.
let pumping = true;
(async function pump() {
  while (pumping) {
    const q = await ev('window.__takeClicks ? window.__takeClicks() : []').catch(() => []);
    for (const c of q) {
      for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await pg.send('Input.dispatchMouseEvent', { type, x: c.x, y: c.y, button: 'left', clickCount: type === 'mouseMoved' ? 0 : 1 });
      await ev(`window.__clicked(${c.i})`).catch(() => {});
    }
    await sleep(50);
  }
})();
const SECRET = 'demo-pass-123';
const noLeak = i => {   // the password never reaches storage, logs or the banner
  assert.ok(!JSON.stringify(i.mem).includes(SECRET), 'not in storage'); assert.ok(!i.logs.join('\n').includes(SECRET), 'not logged');
  assert.ok(!(i.banner || '').includes(SECRET), 'not shown');
};

await until(() => true).catch(() => {});
for (let i = 0; i < 50 && !(await ev('typeof window.start === "function"').catch(() => false)); i++) await sleep(100);
const scenarios = {
  async 'A: silent login after the 3 s banner, one request, lock cleared'() {
    await start({ cred: 'ok', delayMs: 3000 });
    let i = await info(); assert.match(i.banner, /Signing in automatically in 3 s/); assert.equal(i.credCalls.length, 0, 'nothing before the delay');
    await sleep(1500); i = await info(); assert.equal(i.credCalls.length, 0, 'still nothing at 1.5 s');
    i = await until(x => x.done);
    assert.equal(i.done, 'signed_in'); assert.equal(i.path, '/store'); assert.equal(i.requests.length, 1);
    assert.deepEqual(i.requests[0], { username: 'demo-user', password: SECRET, by: 'auto' }, 'the form state got the values (input events)');
    assert.ok(i.credCalls[0].afterMs >= 2900, `asked Chrome after ${i.credCalls[0].afterMs} ms`);
    assert.deepEqual(JSON.parse(i.credCalls[0].opts), { password: true, mediation: 'silent' });
    assert.equal(i.mem.autoSignInLock, null); assert.equal(i.banner, null, 'banner gone'); noLeak(i);
  },
  async 'wrong password: stops, shows the portal message, never retries (also after a reload)'() {
    await start({ cred: 'wrong' });
    let i = await until(x => x.done);
    assert.equal(i.done, 'failed'); assert.equal(i.requests.length, 1); assert.match(i.banner, /did not work: Invalid login credentials/);
    assert.ok(i.mem.autoSignInLock && i.mem.autoSignInLock.at, 'lock kept'); noLeak(i);
    await sleep(1000); assert.equal((await info()).requests.length, 1, 'no second request');
    await start({ cred: 'ok', mem: i.mem });                      // the page loads again
    i = await until(x => x.done);
    assert.equal(i.done, 'locked'); assert.equal(i.requests.length, 0); assert.equal(i.credCalls.length, 0); assert.match(i.banner, /paused after a failed try/);
  },
  async 'paused, then signed in by hand: banner goes and the pause is cleared'() {
    await start({ cred: 'ok', mem: { autoSignInLock: { at: 1 } } });
    let i = await until(x => x.done); assert.equal(i.done, 'locked');
    await typeKey('#u', 'x');                                      // a person signs in
    await ev(`(()=>{const u=document.getElementById('u'),p=document.getElementById('p');u.value='demo-user';u.dispatchEvent(new Event('input'));p.value='demo-pass-123';p.dispatchEvent(new Event('input'));window.__byHand=1;document.getElementById('f').requestSubmit();return 1})()`);
    i = await until(x => x.states.includes('signed_in_by_hand'));
    await ev('window.__byHand=0');
    assert.ok(i.states.includes('signed_in_by_hand')); assert.equal(i.banner, null); assert.equal(i.mem.autoSignInLock, null);
    assert.deepEqual(i.requests.map(r => r.by), ['hand'], 'only the person signed in');
  },
  async 'a tab from mcq open (#mcq-open) clears the lock and tries once'() {
    await start({ cred: 'ok', hash: '#mcq-open', mem: { autoSignInLock: { at: 1 } } });
    const i = await until(x => x.done);
    assert.equal(i.done, 'signed_in'); assert.equal(i.requests.length, 1); assert.equal(i.hash, '', 'marker removed');
  },
  async 'Cancel stops it'() {
    await start({ cred: 'ok', delayMs: 1500 });
    await click('!#x');
    const i = await until(x => x.done); await sleep(1700);
    const j = await info();
    assert.equal(i.done, 'cancelled'); assert.equal(j.requests.length, 0); assert.equal(j.credCalls.length, 0); assert.equal(j.banner, null);
  },
  async 'typing in the form stops it'() {
    await start({ cred: 'ok', delayMs: 1500 });
    await typeKey('#u', 'a');
    await sleep(1800); const i = await info();
    assert.equal(i.done, 'cancelled'); assert.equal(i.requests.length, 0); assert.equal(i.credCalls.length, 0);
  },
  async 'switch off: nothing at all'() {
    await start({ cred: 'ok', mem: { autoSignIn: false } });
    const i = await until(x => x.done);
    assert.equal(i.done, 'off'); assert.equal(i.banner, null); await sleep(500); assert.equal((await info()).credCalls.length, 0);
  },
  async 'C: zero clicks: a debugger click releases the saved login, a second presses Sign in'() {
    await start({ cred: null, trusted: 'ok', fillOnGesture: 'ok' });
    const i = await until(x => x.done);
    assert.equal(i.done, 'signed_in'); assert.equal(i.path, '/store'); assert.equal(i.trustedClicks, 2, 'release + Sign in');
    assert.equal(i.requests.length, 1); assert.deepEqual(i.requests[0], { username: 'demo-user', password: SECRET, by: 'auto' }, 'values came from Chrome\'s fill');
    assert.ok(i.doneCalls >= 1, 'debugger released'); assert.equal(i.mem.autoSignInLock, null); assert.equal(i.banner, null); noLeak(i);
  },
  async 'C: already filled: one debugger click on Sign in'() {
    await start({ cred: null, trusted: 'ok', fill: { u: 'demo-user', p: SECRET } });
    await ev(`(()=>{for(const id of ['u','p']){document.getElementById(id).dispatchEvent(new Event('input'))}return 1})()`);
    const i = await until(x => x.done);
    assert.equal(i.done, 'signed_in'); assert.equal(i.trustedClicks, 1); assert.equal(i.requests.length, 1);
  },
  async 'C: wrong saved password: one try, lock kept, no second click'() {
    await start({ cred: null, trusted: 'ok', fillOnGesture: 'wrong' });
    const i = await until(x => x.done);
    assert.equal(i.done, 'failed'); assert.equal(i.requests.length, 1); assert.equal(i.trustedClicks, 2);
    assert.ok(i.mem.autoSignInLock && i.mem.autoSignInLock.at, 'lock kept'); assert.match(i.banner, /did not work/);
    await sleep(800); const j = await info(); assert.equal(j.requests.length, 1); assert.equal(j.trustedClicks, 2);
  },
  async 'C: click works but nothing saved -> falls back to the one-click banner, no lock'() {
    await start({ cred: null, trusted: 'ok' });
    const i = await until(x => /one click/.test(x.banner || ''), 6000);
    assert.match(i.banner, /Click to sign in/); assert.equal(i.trustedClicks, 1, 'only the release click'); assert.equal(i.requests.length, 0);
    assert.ok(i.doneCalls >= 1, 'debugger released'); assert.equal(i.mem.autoSignInLock, undefined);
    await click('!#x');
  },
  async 'C: debugger refused -> falls back to the one-click banner'() {
    await start({ cred: null, trusted: 'fail', fill: { u: 'demo-user', p: SECRET } });
    let i = await until(x => /one click/.test(x.banner || ''));
    assert.match(i.banner, /Click to sign in/); assert.equal(i.requests.length, 0);
    await click('!#go');
    i = await until(x => x.done);
    assert.equal(i.done, 'signed_in'); assert.equal(i.requests.length, 1);
  },
  async 'B: Chrome gives nothing -> one click signs in with the filled values'() {
    await start({ cred: null, fill: { u: 'demo-user', p: SECRET } });
    let i = await until(x => x.credCalls.length && /one click/.test(x.banner || ''));
    assert.match(i.banner, /Click to sign in/); assert.equal(i.requests.length, 0, 'no request without the click');
    await sleep(800); assert.equal((await info()).requests.length, 0, 'still waiting for a person');
    await click('!#go');
    i = await until(x => x.done);
    assert.equal(i.done, 'signed_in'); assert.equal(i.requests.length, 1); assert.deepEqual(i.requests[0], { username: 'demo-user', password: SECRET, by: 'auto' }); noLeak(i);
  },
  async 'B: no saved password filled -> says so, sends nothing'() {
    await start({ cred: 'throw' });
    await until(x => /one click/.test(x.banner || ''));
    await click('!#go');
    const i = await until(x => x.done);
    assert.equal(i.done, 'no_fill'); assert.equal(i.requests.length, 0); assert.match(i.banner, /did not fill in a saved password/);
    assert.equal(i.mem.autoSignInLock, undefined, 'not a try: no lock');
  },
  async 'a page other than the sign-in page: nothing, and a /store page clears the lock'() {
    await start({ cred: 'ok', path: '/store/orders', mem: { autoSignInLock: { at: 1 } } });
    const i = await until(x => x.done);
    assert.equal(i.done, 'not_login'); assert.equal(i.mem.autoSignInLock, null); assert.equal(i.banner, null); assert.equal(i.credCalls.length, 0);
  },
  async 'Hindi banner'() {
    await start({ cred: null, mem: { lang: 'hi' }, delayMs: 2000 });
    const i = await info(); assert.match(i.banner, /2 सेकंड में/); assert.match(i.banner, /रद्द करें/);
    await click('!#x');
  },
};
let failed = 0;
for (const [name, fn] of Object.entries(scenarios)) {
  try { await fn(); console.log(`PASS ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n  ${e.message.split('\n').join('\n  ')}`); }
}
pumping = false; await sleep(100);
pg.close(); await br.send('Target.closeTarget', { targetId }).catch(() => {}); br.close(); server.close();
if (chrome) { chrome.kill(); await new Promise(r => setTimeout(r, 300)); fs.rmSync(profile, { recursive: true, force: true }); }
console.log(failed ? `${failed} FAILED` : 'ALL PASS');
process.exit(failed ? 1 : 0);
