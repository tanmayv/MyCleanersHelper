#!/usr/bin/env node
// Serve the repo on 127.0.0.1 and run test/fuzz/fuzz.html in a Chromium reachable over CDP.
//   node test/fuzz/run.mjs --cdp http://127.0.0.1:9222 [--seeds 1,2,3,4,5] [--steps 3000] [--faults 0.2]
//   node test/fuzz/run.mjs --serve          # just serve; open the printed URL in any Chrome
//   node test/fuzz/run.mjs --page /test/portal/shell.html --seeds 1   # another page that sets window.FUZZ_RESULT
// Without --cdp it uses $HEIMDALL_BROWSER_CDP_PORT when set. Opens its own tab and closes it afterwards.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const page = arg('--page', '/test/fuzz/fuzz.html');
if (!/^\/test\/[\w/.-]+\.html$/.test(page)) throw new Error('--page must be a /test/... .html path');
const seeds = arg('--seeds', '1,2,3,4,5').split(',').map(Number), steps = +arg('--steps', '3000'), faults = arg('--faults', '0.2');
const cdp = arg('--cdp', process.env.HEIMDALL_BROWSER_CDP_PORT ? `http://127.0.0.1:${process.env.HEIMDALL_BROWSER_CDP_PORT}` : null);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css' };

const server = http.createServer((req, res) => {
  const p = path.normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
  const file = path.join(root, p);
  if (!file.startsWith(root + path.sep) || !/^\/(extension|test)\//.test(p)) { res.writeHead(404); return res.end(); }
  fs.readFile(file, (e, b) => { if (e) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' }); res.end(b); });
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
if (process.argv.includes('--serve') || !cdp) { console.log(`${base}${page}?seed=1&steps=${steps}&faults=${faults}`); if (!cdp) console.log('(no --cdp: serving only; Ctrl+C to stop)'); }
else {
  const host = new URL(cdp).host;
  // One socket per target (some CDP proxies do not support flattened sessions); every call has a timeout.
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
  let failed = 0;
  for (const seed of seeds) {
    const t = await br.send('Target.createTarget', { url: `${base}${page}?seed=${seed}&steps=${steps}&faults=${faults}` });
    const targetId = t.result.targetId;
    const pg = await socket(`ws://${host}/devtools/page/${targetId}`);
    const t0 = Date.now(); let r = null;
    try {
      while (Date.now() - t0 < 10 * 60 * 1000) {
        await new Promise(x => setTimeout(x, 1000));
        const e = await pg.send('Runtime.evaluate', { expression: 'JSON.stringify(window.FUZZ_RESULT || null)', returnByValue: true });
        r = JSON.parse(e.result?.result?.value || 'null'); if (r) break;
      }
    } finally { pg.close(); await br.send('Target.closeTarget', { targetId }).catch(() => {}); }
    if (!r) { console.log(`seed ${seed}: TIMEOUT`); failed++; continue; }
    console.log(`seed ${seed}: ${r.pass ? 'PASS' : 'FAIL'} · ${steps} actions · faults ${faults} · coverage ${JSON.stringify(r.coverage)}`);
    if (!r.pass) { failed++; console.log(JSON.stringify(r.failures, null, 1).slice(0, 4000)); }
  }
  br.close(); server.close();
  process.exitCode = failed ? 1 : 0;
}
