#!/usr/bin/env node
/* Native-messaging host for MyCleaners Quick (REQ-MCQ-8).
 * Chrome starts it when the extension connects. It listens on 127.0.0.1 only, on a random port, with a random token,
 * and writes both to a discovery file readable only by this user (mode 0600). Requests from `mcq` are relayed to the
 * extension, which runs them in the signed-in portal tab. stdout is the native-messaging channel: never print to it. */
'use strict';
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { printBills, printTags } = require('./print.js');

const VERSION = require('../package.json').version;
const MAX_BODY = 512 * 1024;          // an import of up to 200 orders
const MAX_INFLIGHT = 8;
const MAX_FROM_CHROME = 8 * 1024 * 1024;
const COMMANDS = new Set(['ping', 'status', 'list', 'find', 'apply', 'cancel', 'rebill', 'print', 'items', 'create-orders', 'orders-list', 'customers-list', 'leads-list']);
const TIMEOUT_MS = { apply: 130000, cancel: 130000, rebill: 130000, 'create-orders': 610000, 'orders-list': 130000, 'customers-list': 130000, 'leads-list': 130000, default: 35000 };

// The folder `mcq` reads the endpoint from: one definition, in register.js.
const defaultDataDir = () => require('./register.js').defaultDataDir();

// Native messaging framing: 4-byte little-endian length + UTF-8 JSON.
function framer(onMessage, onError) {
  let buf = Buffer.alloc(0);
  return chunk => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 4) {
      const len = buf.readUInt32LE(0);
      if (len > MAX_FROM_CHROME) { onError(new Error('message too large')); buf = Buffer.alloc(0); return; }
      if (buf.length < 4 + len) return;
      const body = buf.subarray(4, 4 + len); buf = buf.subarray(4 + len);
      let msg; try { msg = JSON.parse(body.toString('utf8')); } catch { continue; }
      onMessage(msg);
    }
  };
}
function frame(obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  const head = Buffer.alloc(4); head.writeUInt32LE(body.length, 0);
  return Buffer.concat([head, body]);
}

function writeDiscovery(dir, info) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  const file = path.join(dir, 'endpoint.json'), tmp = path.join(dir, `.endpoint.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(info), { mode: 0o600, flag: 'wx' });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
  return file;
}
function removeDiscovery(file, token) {
  try { const cur = JSON.parse(fs.readFileSync(file, 'utf8')); if (cur.token === token) fs.unlinkSync(file); } catch { /* already gone or replaced */ }
}

const sha = s => crypto.createHash('sha256').update(String(s)).digest();
const isLoopback = a => a === '127.0.0.1' || a === '::ffff:127.0.0.1';

/* start({ input, output, dataDir }) -> Promise<{ port, token, file, close() }> */
function start({ input = process.stdin, output = process.stdout, dataDir = process.env.MCQ_DATA_DIR || defaultDataDir(), env = process.env, lp } = {}) {
  const token = crypto.randomBytes(32).toString('base64url');
  const tokenHash = sha(token);
  const pending = new Map();
  let chromeOpen = true, file = null, port = 0, closed = false;

  const send = obj => { if (chromeOpen) output.write(frame(obj)); };
  let printing = Promise.resolve();       // one print job at a time, in order
  input.on('data', framer(msg => {
    // Bills ('print') and cloth tags ('print-tags') share the queue; both answer with a 'printed' message.
    if (msg && (msg.type === 'print' || msg.type === 'print-tags') && typeof msg.id === 'string') {
      const id = msg.id, job = msg.type === 'print' ? () => printBills(msg.bills, { dataDir, env, lp }) : () => printTags(msg.tags, { dataDir, env, lp });
      printing = printing.then(job)
        .then(r => send({ type: 'printed', id, ok: true, printer: r.printer, jobs: r.jobs }),
          e => send({ type: 'printed', id, ok: false, error: { code: e.code || 'print_failed', message: String(e.message || e).slice(0, 300) } }));
      return;
    }
    if (msg && msg.type === 'reply' && typeof msg.id === 'string' && pending.has(msg.id)) {
      const p = pending.get(msg.id); pending.delete(msg.id); clearTimeout(p.timer);
      p.resolve(msg.ok ? { ok: true, data: msg.data } : { ok: false, error: msg.error || { code: 'error', message: 'Extension error' } });
    }
  }, () => {}));

  const json = (res, code, obj) => { const b = JSON.stringify(obj); res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(b); };
  const server = http.createServer((req, res) => {
    // Loopback peers only, our own Host header (blocks DNS rebinding) and no browser Origin (blocks web pages).
    if (!isLoopback(req.socket.remoteAddress)) return json(res, 403, { ok: false, error: { code: 'forbidden', message: 'loopback only' } });
    const hostHdr = String(req.headers.host || '');
    if (hostHdr !== `127.0.0.1:${port}` && hostHdr !== `localhost:${port}`) return json(res, 403, { ok: false, error: { code: 'forbidden', message: 'bad host' } });
    if (req.headers.origin) return json(res, 403, { ok: false, error: { code: 'forbidden', message: 'browser requests are not allowed' } });
    const auth = String(req.headers.authorization || ''), m = /^Bearer (\S+)$/.exec(auth);
    if (!m || !crypto.timingSafeEqual(sha(m[1]), tokenHash)) return json(res, 401, { ok: false, error: { code: 'unauthorized', message: 'missing or wrong token' } });

    if (req.method === 'GET' && req.url === '/v1/health') return json(res, 200, { ok: true, data: { helper: VERSION, extensionConnected: chromeOpen } });
    if (req.method !== 'POST' || req.url !== '/v1/call') return json(res, 404, { ok: false, error: { code: 'not_found', message: 'unknown endpoint' } });
    if (!/^application\/json\b/.test(String(req.headers['content-type'] || ''))) return json(res, 415, { ok: false, error: { code: 'bad_request', message: 'JSON body required' } });

    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > MAX_BODY) { json(res, 413, { ok: false, error: { code: 'too_large', message: 'request too large' } }); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      if (size > MAX_BODY) return;
      let body; try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return json(res, 400, { ok: false, error: { code: 'bad_request', message: 'invalid JSON' } }); }
      const cmd = body && body.cmd, args = body && body.args && typeof body.args === 'object' && !Array.isArray(body.args) ? body.args : {};
      if (!COMMANDS.has(cmd)) return json(res, 400, { ok: false, error: { code: 'unknown_command', message: 'unknown command' } });
      if (!chromeOpen) return json(res, 503, { ok: false, error: { code: 'extension_gone', message: 'Chrome closed the connection' } });
      if (pending.size >= MAX_INFLIGHT) return json(res, 429, { ok: false, error: { code: 'busy', message: 'too many requests in flight' } });
      const id = crypto.randomUUID();
      new Promise(resolve => {
        const timer = setTimeout(() => { pending.delete(id); resolve({ ok: false, error: { code: 'timeout', message: 'The extension did not answer in time' }, timeout: true }); }, TIMEOUT_MS[cmd] || TIMEOUT_MS.default);
        pending.set(id, { resolve, timer });
        send({ type: 'call', id, cmd, args });
      }).then(r => json(res, r.timeout ? 504 : 200, { ok: r.ok, ...(r.ok ? { data: r.data } : { error: r.error }) }));
    });
  });
  server.headersTimeout = 10000; server.requestTimeout = 140000;

  function close() {
    if (closed) return; closed = true; chromeOpen = false;
    for (const [, p] of pending) { clearTimeout(p.timer); p.resolve({ ok: false, error: { code: 'extension_gone', message: 'Chrome closed the connection' } }); }
    pending.clear();
    if (file) removeDiscovery(file, token);
    server.close();
  }
  input.on('end', close); input.on('close', close);

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port: 0 }, () => {
      port = server.address().port;
      try { file = writeDiscovery(dataDir, { v: 1, port, token, pid: process.pid, helper: VERSION, startedAt: new Date().toISOString() }); }
      catch (e) { server.close(); return reject(e); }
      send({ type: 'hello', helper: VERSION });
      resolve({ port, token, file, server, close });
    });
  });
}

// Run as Chrome's native host (also mcq.exe when Chrome starts it with the extension origin as its argument).
function run() {
  start().then(h => {
    const bye = () => { h.close(); process.exit(0); };
    process.stdin.on('end', bye); process.stdin.on('close', bye);
    process.on('SIGTERM', bye); process.on('SIGINT', bye);
  }, e => { process.stderr.write(`mcq-host: ${e.message}\n`); process.exit(1); });
}
if (require.main === module) run();

module.exports = { start, run, frame, framer, writeDiscovery, defaultDataDir, VERSION };
