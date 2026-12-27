'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { PassThrough } = require('node:stream');
const Host = require('../helper/host.js');
const { parse } = require('../cli/args.js');

const base = path.join(os.homedir(), '.cache', 'mcq-tests');
fs.mkdirSync(base, { recursive: true });

/* ---------- CLI argument rules ---------- */
test('cli args: commands, defaults and rejections', () => {
  assert.deepEqual(parse(['status']), { cmd: 'status', args: {}, json: false, help: false });
  assert.equal(parse(['--json', 'list', '--status', 'ready']).args.status, 'ready_for_delivery');
  assert.equal(parse(['list', '--limit=5']).args.limit, 5);
  assert.equal(parse(['find', '98260', '12345']).args.query, '98260 12345');
  const a = parse(['apply', '--order', '455', '--to', 'delivered', '--collect', 'full', '--method', 'cash']);
  assert.deepEqual(a.args, { orders: ['455'], to: 'delivered', collect: 'full', method: 'cash', print: false, confirm: false }, 'dry run unless --confirm');
  assert.equal(parse(['apply', '--order', 'a', '--order', 'b', '--to', 'ready', '--confirm']).args.confirm, true);
  assert.equal(parse(['apply', '--order', '455', '--to', 'keep', '--collect', '99.50', '--method', 'UPI']).args.to, null);
  assert.equal(parse(['apply', '--order', '455', '--to', 'ready', '--collect', '0']).args.collect, null, 'collect 0 = no payment');
  assert.equal(parse([]).help, true);
  assert.equal(parse(['apply', '--help']).help, true);

  const bad = [
    ['nope'], ['status', 'x'], ['list', '--status', 'delivered'], ['list', '--limit', '0'], ['list', '--limit', '501'], ['find'],
    ['apply'], ['apply', '455'], ['apply', '--order'], ['apply', '--order', '--to'], ['apply', '--order', '455'],
    ['apply', '--order', '455', '--to', 'cancelled'], ['apply', '--order', '455', '--collect', '10'],
    ['apply', '--order', '455', '--collect', '-5', '--method', 'cash'], ['apply', '--order', '455', '--collect', '1.005', '--method', 'cash'],
    ['apply', '--order', '455', '--collect', '1e3', '--method', 'cash'], ['apply', '--order', '455', '--collect', '10', '--method', 'card'],
    ['apply', '--order', '455', '--to', 'ready', '--method', 'cash'], ['apply', '--order', '455', '--to', 'ready', '--confirm', '--dry-run'],
    ['apply', '--order', '455', '--order', '455', '--to', 'ready'], ['apply', '--order', '455', '--to', 'ready', '--to', 'delivered'],
    ['apply', '--order', '455', '--print'], ['apply', '--order', '455', '--to', 'ready', '--confirm=yes'],
    ['apply', '--order', '455', '--to', 'ready', '--bogus'], ['print'], ['print', '455'],
    ['config', 'x'], ['config', '--printer', 'a b'], ['config', '--printer', 'Q;rm'], ['config', '--printer', 'file:rel.bin'],
    ['config', '--brand', 'x'.repeat(25)], ['config', '--bogus', '1'],
  ];
  for (const b of bad) assert.throws(() => parse(b), { code: 'usage' }, b.join(' '));
  assert.deepEqual(parse(['config']).args, { set: {} });
  assert.deepEqual(parse(['config', '--printer', 'TVS_Receipt', '--address', '1 Sample Road']).args.set, { printer: 'TVS_Receipt', address: '1 Sample Road' });
  assert.deepEqual(parse(['config', '--printer', 'none', '--brand=']).args.set, { printer: null, brand: null });
  assert.equal(parse(['config', '--printer', 'file:/tmp/x.bin']).args.set.printer, 'file:/tmp/x.bin');
});

/* ---------- Agent-friendly help (rev 8) ---------- */
test('help: every command and flag documented, exit codes match, --help --json is machine-readable', async () => {
  const { FLAGS } = require('../cli/args.js');
  const Help = require('../cli/help.js');
  const { EXIT } = require('../cli/mcq.js');
  assert.deepEqual(Object.keys(Help.COMMANDS).sort(), Object.keys(FLAGS).sort(), 'help lists exactly the commands parse() accepts');
  for (const [cmd, flags] of Object.entries(FLAGS)) {
    const documented = Help.COMMANDS[cmd].flags.map(f => f.flag);
    assert.deepEqual(documented.sort(), Object.keys(flags).sort(), `${cmd}: flags documented`);
    const c = Help.COMMANDS[cmd];
    assert.ok(c.summary && c.usage.startsWith(`mcq ${cmd}`) && c.output && c.examples.length, `${cmd}: summary, usage, output shape, examples`);
    for (const ex of c.examples) assert.doesNotThrow(() => parse(ex.split(/\s+/).slice(1)), `${cmd} example parses: ${ex}`);
  }
  assert.deepEqual(Object.fromEntries(Help.EXIT_CODES.map(e => [e.name, e.code])), EXIT, 'exit codes in help == the CLI');
  assert.ok(Help.HELP.safety.some(s => /dry run unless --confirm/.test(s)));
  for (const w of Help.HELP.workflow) assert.doesNotThrow(() => parse(w.replace(/#.*/, '').trim().split(/\s+/).slice(1)), w);

  const env = sandbox('help-');
  let r = await runCli(['--help'], env);
  assert.equal(r.code, 0);
  for (const s of ['Prerequisites:', 'Safety:', 'Exit codes:', 'Error codes', 'agent_access_off', 'mcq apply', 'mcq <command> --help']) assert.ok(r.out.includes(s), s);
  r = await runCli(['apply', '--help'], env);
  for (const s of ['DRY RUN unless --confirm', 'JSON output (--json):', 'dryRun', 'Examples:', '--collect AMT']) assert.ok(r.out.includes(s), s);
  assert.equal((await runCli(['help', 'apply'], env)).out, r.out, 'mcq help apply == mcq apply --help');
  const j = JSON.parse((await runCli(['--help', '--json'], env)).out);
  assert.deepEqual(Object.keys(j.commands).sort(), Object.keys(FLAGS).sort());
  assert.equal(j.exitCodes.find(e => e.name === 'agent_access_off').code, 14);
  const jc = JSON.parse((await runCli(['find', '--help', '--json'], env)).out);
  assert.equal(jc.name, 'mcq find'); assert.ok(jc.output.includes('kind'));
  r = await runCli(['--json', 'apply'], env);
  assert.equal(r.code, 2);
  assert.equal(JSON.parse(r.out).error.code, 'usage', 'usage errors are JSON with --json');
  assert.match(r.err, /mcq <command> --help/);
});

/* ---------- Panel wording (rev 8): activity in plain words ---------- */
test('activity: entries are words, never command text (EN and हिं)', () => {
  const Agent = require('../extension/agent.js');
  const I18N = require('../extension/i18n.js');
  const plan = { method: 'upi', items: [{ code: 'DEMO01-00406', toStatus: 'delivered' }] };
  const e = (cmd, args, res) => Agent.activityEntry(cmd, args, res, 1);
  const entries = [
    e('status', {}, { ok: true, data: {} }),
    e('find', { query: '455' }, { ok: true, data: {} }),
    e('apply', { orders: ['455'], confirm: false }, { ok: true, data: { dryRun: true, plan } }),
    e('apply', { orders: ['455'], confirm: true }, { ok: true, data: { plan, failed: 0, printed: true, results: [{ code: 'DEMO01-00406', status: 'ok', pay: 'ok', paidPaise: 41000 }] } }),
    e('apply', { orders: ['431'], confirm: true }, { ok: true, data: { plan: { method: null, items: [{ code: 'DEMO01-00403', toStatus: 'ready_for_delivery' }] }, failed: 0, results: [{ code: 'DEMO01-00403', status: 'ok', pay: 'none', paidPaise: 0 }] } }),
    e('list', {}, { ok: false, error: { code: 'agent_access_off' } }),
    e('print', { orders: ['455'], textOnly: true }, { ok: true, data: {} }),
  ];
  const en = entries.map(I18N.en.act);
  assert.deepEqual(en, ['Checked status', 'Looked up an order', 'Previewed a change DEMO01-00406, nothing changed',
    'Delivered + paid ₹410.00 UPI DEMO01-00406 · bill printed', 'Marked ready DEMO01-00403', 'Blocked: agent access is off', 'Showed the bill 455']);
  const hi = entries.map(I18N.hi.act);
  assert.equal(hi[0], 'स्थिति जाँची');
  for (const s of en.concat(hi, [I18N.en.act({ cmd: 'mcq list', ok: true, note: 'read' })])) assert.doesNotMatch(s, /\bmcq\b|--/, s);
  for (const lang of ['en', 'hi']) for (const [k, v] of Object.entries(I18N[lang])) if (typeof v === 'string') assert.doesNotMatch(v, /\bmcq\b|Alt\+D/, `${lang}.${k}`);
  assert.doesNotMatch(require('node:fs').readFileSync(require.resolve('../extension/panel.js'), 'utf8').split('/* ---------- Async')[0], /<code>mcq|<kbd>|Alt\+D/, 'panel template');
});

test('cli: config sets the receipt printer in a 0600 file and shows it', async () => {
  const env = sandbox('cf-');
  let r = await runCli(['config', '--printer', 'Demo_Queue', '--address', '1 Sample Road'], env);
  assert.equal(r.code, 0, r.err);
  const file = path.join(env.MCQ_DATA_DIR, 'config.json');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { printer: 'Demo_Queue', address: '1 Sample Road' });
  assert.match(r.out, /printer: {4}Demo_Queue/);
  r = await runCli(['--json', 'config', '--printer', 'none'], env);
  assert.equal(JSON.parse(r.out).settings.printer, undefined);
  assert.equal(JSON.parse(r.out).settings.address, '1 Sample Road', 'other settings kept');
});

/* ---------- Helper ---------- */
function req(port, { method = 'POST', p = '/v1/call', token, body, headers = {} }) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(data ? { 'Content-Type': 'application/json' } : {}), ...headers } }, res => {
      const c = []; res.on('data', x => c.push(x)); res.on('end', () => resolve({ code: res.statusCode, body: JSON.parse(Buffer.concat(c).toString() || 'null') }));
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}
// Fake Chrome side: reads framed calls from the helper and answers with `answer(msg)`.
function fakeChrome(answer) {
  const toHost = new PassThrough(), fromHost = new PassThrough(), seen = [];
  fromHost.on('data', Host.framer(msg => { seen.push(msg); if (msg.type === 'call') Promise.resolve(answer(msg)).then(r => r && toHost.write(Host.frame({ type: 'reply', id: msg.id, ...r }))); }, () => {}));
  return { input: toHost, output: fromHost, seen };
}

test('helper: 127.0.0.1 only, token required, discovery file 0600, browser/rebinding requests refused, cleanup on exit', async () => {
  const dataDir = fs.mkdtempSync(path.join(base, 'h-'));
  const chrome = fakeChrome(msg => ({ ok: true, data: { echo: msg.cmd, args: msg.args } }));
  const h = await Host.start({ input: chrome.input, output: chrome.output, dataDir });
  try {
    assert.equal(h.server.address().address, '127.0.0.1');
    const st = fs.statSync(h.file);
    assert.equal(st.mode & 0o777, 0o600);
    assert.equal(fs.statSync(dataDir).mode & 0o777, 0o700);
    const ep = JSON.parse(fs.readFileSync(h.file, 'utf8'));
    assert.equal(ep.port, h.port); assert.equal(ep.token, h.token);
    assert.ok(h.token.length >= 40);
    assert.equal(chrome.seen[0].type, 'hello');
    assert.ok(!JSON.stringify(chrome.seen).includes(h.token), 'token never sent to Chrome');

    assert.equal((await req(h.port, { body: { cmd: 'status' } })).code, 401);
    assert.equal((await req(h.port, { token: 'x' + h.token.slice(1), body: { cmd: 'status' } })).code, 401);
    assert.equal((await req(h.port, { token: h.token, body: { cmd: 'status' }, headers: { Origin: 'https://evil.example' } })).code, 403);
    assert.equal((await req(h.port, { token: h.token, body: { cmd: 'status' }, headers: { Host: 'evil.example:' + h.port } })).code, 403);
    assert.equal((await req(h.port, { token: h.token, body: { cmd: 'rm -rf' } })).code, 400);
    assert.equal((await req(h.port, { token: h.token, body: 'x'.repeat(600 * 1024) })).code, 413);   // limit 512 KB (imports of 200 orders)
    assert.equal((await req(h.port, { token: h.token, body: '{bad' })).code, 400);
    assert.equal((await req(h.port, { method: 'GET', p: '/v1/health', token: h.token })).body.data.extensionConnected, true);
    const ok = await req(h.port, { token: h.token, body: { cmd: 'find', args: { query: '455' } } });
    assert.deepEqual(ok.body, { ok: true, data: { echo: 'find', args: { query: '455' } } });
  } finally { h.close(); }
  assert.equal(fs.existsSync(h.file), false, 'discovery file removed when Chrome disconnects');
});

/* ---------- CLI end to end against the helper ---------- */
async function runCli(argv, env, deps) {
  const { main } = require('../cli/mcq.js');
  const out = [], err = [], saved = { ...process.env };
  Object.assign(process.env, env);
  try { return { code: await main(argv, { out: s => out.push(s), err: s => err.push(s) }, deps), out: out.join(''), err: err.join('') }; }
  finally { for (const k of Object.keys(env)) { if (k in saved) process.env[k] = saved[k]; else delete process.env[k]; } }
}
// Isolated data dir and Chrome profile dir: tests never touch the real Chrome registration.
function sandbox(prefix) {
  const dir = fs.mkdtempSync(path.join(base, prefix));
  return { MCQ_DATA_DIR: path.join(dir, 'data'), MCQ_CHROME_USER_DATA_DIR: path.join(dir, 'chrome'), MCQ_ASSUME_CHROME: 'running', MCQ_NO_LAUNCH: '1' };
}
const statusJson = async env => { const r = await runCli(['--json', 'status'], env); return { ...r, d: JSON.parse(r.out) }; };

test('cli: status diagnoses setup with stable codes and exit codes', async () => {
  const env = sandbox('s-');
  let r = await statusJson({ ...env, MCQ_ASSUME_CHROME: 'stopped' });
  assert.equal(r.d.code, 'chrome_not_running'); assert.equal(r.code, 10);
  assert.equal(r.d.registeredNow, true, 'first command registers the native host');
  const mf = JSON.parse(fs.readFileSync(path.join(env.MCQ_CHROME_USER_DATA_DIR, 'NativeMessagingHosts', 'com.mycleaners.quick.json'), 'utf8'));
  assert.deepEqual(mf.allowed_origins, ['chrome-extension://lplikmongifhhekaaddbbpdlbmhemonk/']);
  assert.equal(mf.type, 'stdio');
  assert.match(fs.readFileSync(mf.path, 'utf8'), /helper\/host\.js/);
  r = await statusJson(env);
  assert.equal(r.d.code, 'extension_missing'); assert.equal(r.code, 11);
  assert.equal(r.d.registeredNow, false, 'idempotent');

  let mode = 'ok';
  const chrome = fakeChrome(() => mode === 'off' ? { ok: false, error: { code: 'agent_access_off', message: 'off' } }
    : mode === 'signedout' ? { ok: true, data: { signedIn: false, extension: '1.0.0' } }
    : { ok: true, data: { signedIn: true, store: { storeName: 'S', storeCode: 'C' }, open: { processing: 1 }, openTotal: 1, extension: '1.0.0' } });
  const h = await Host.start({ input: chrome.input, output: chrome.output, dataDir: env.MCQ_DATA_DIR });
  try {
    r = await statusJson(env); assert.equal(r.d.code, 'ok'); assert.equal(r.code, 0);
    const human = await runCli(['status'], env); assert.match(human.out, /status: ok[\s\S]*Open orders: 1/);
    mode = 'signedout'; r = await statusJson(env); assert.equal(r.d.code, 'not_signed_in'); assert.equal(r.code, 13);
    mode = 'off'; r = await statusJson(env); assert.equal(r.d.code, 'agent_access_off'); assert.equal(r.code, 14);
    // A registration that cannot be written is reported as helper_not_registered.
    const ro = path.join(base, 'ro-' + process.pid); fs.mkdirSync(ro, { recursive: true }); fs.chmodSync(ro, 0o500);
    r = await statusJson({ ...env, MCQ_CHROME_USER_DATA_DIR: path.join(ro, 'x') });
    assert.equal(r.d.code, 'helper_not_registered'); assert.equal(r.code, 12);
    fs.chmodSync(ro, 0o700);
  } finally { h.close(); }
  const u = await runCli(['uninstall'], env);
  assert.equal(u.code, 0); assert.match(u.out, /Removed/);
  assert.equal(fs.existsSync(path.join(env.MCQ_CHROME_USER_DATA_DIR, 'NativeMessagingHosts', 'com.mycleaners.quick.json')), false);
});

test('cli: --open / mcq open start Chrome only when asked, then the command runs', async () => {
  const env = { ...sandbox('o-'), MCQ_ASSUME_CHROME: 'stopped' };
  let t = 0; const clock = { now: () => t, sleep: async ms => { t += ms; } };
  const never = { ...clock, launch: async () => { throw new Error('launched without --open'); } };
  // Without --open: today's codes and exit codes, nothing launched.
  let r = await runCli(['--json', 'status'], env, never);
  assert.equal(JSON.parse(r.out).code, 'chrome_not_running'); assert.equal(r.code, 10);
  r = await runCli(['find', '455'], env, never); assert.equal(r.code, 10);
  // --open: "Chrome" (a helper with a signed-in fake extension) comes up after the launch.
  const seen = []; let h = null;
  const chrome = fakeChrome(msg => { seen.push(msg.cmd); return msg.cmd === 'status' ? { ok: true, data: { signedIn: true, store: { storeName: 'S', storeCode: 'C' }, open: { processing: 2 }, openTotal: 2, extension: '1.0.0' } } : { ok: true, data: { kind: 'none', query: msg.args.query, orders: [] } }; });
  let launches = 0;
  const opener = { ...clock, launch: async () => { launches++; h = await Host.start({ input: chrome.input, output: chrome.output, dataDir: env.MCQ_DATA_DIR }); env.MCQ_ASSUME_CHROME = 'running'; return { started: true }; } };
  try {
    r = await runCli(['find', '455', '--open', '--json'], env, opener);
    assert.equal(r.code, 0, r.err); assert.equal(launches, 1);
    assert.equal(JSON.parse(r.out).kind, 'none', 'stdout is only the command\'s JSON');
    assert.match(r.err, /mcq open: Chrome is not running[\s\S]*mcq open: opened https:\/\/www\.mycleaners\.store\/[\s\S]*mcq open: ok/);
    assert.deepEqual(seen.filter(c => c === 'find').length, 1);
    // Already ok: --open and mcq open open nothing.
    r = await runCli(['open', '--json'], env, never);
    assert.equal(r.code, 0); assert.equal(JSON.parse(r.out).opened.launched, false);
    assert.deepEqual(JSON.parse(r.out).open, { processing: 2 }, 'the status open-order counts are kept');
    r = await runCli(['open'], env, never); assert.match(r.out, /status: ok[\s\S]*Open orders: 2 \(processing 2\)\nAlready ok: nothing opened/);
  } finally { if (h) h.close(); }
  // Chrome cannot be started: exit 10, the command is not sent.
  env.MCQ_ASSUME_CHROME = 'stopped'; const before = seen.length;
  r = await runCli(['find', '455', '--open'], env, { ...clock, launch: async () => ({ started: false, tried: ['open'] }) });
  assert.equal(r.code, 10); assert.match(r.err, /Could not start Chrome/); assert.equal(seen.length, before);
  // Started but never connects: mcq open waits --wait seconds and exits with the last code.
  r = await runCli(['open', '--wait', '20', '--json'], env, { ...clock, launch: async () => ({ started: true }) });
  assert.equal(r.code, 10); const d = JSON.parse(r.out); assert.equal(d.opened.launched, true); assert.match(d.message, /^After 20 s/);
});

test('cli: apply without --confirm sends a dry run; switch off exits 14; stale/unsafe endpoint refused', async () => {
  const env = sandbox('c-');
  let accessOn = true;
  const chrome = fakeChrome(msg => !accessOn ? { ok: false, error: { code: 'agent_access_off', message: 'off' } }
    : msg.cmd === 'apply' ? { ok: true, data: { dryRun: !msg.args.confirm, plan: { customer: 'X', phone: '1', method: 'cash', collectPaise: 100, items: [] }, results: [], failed: 0 } }
    : { ok: true, data: { total: 0, orders: [] } });
  const h = await Host.start({ input: chrome.input, output: chrome.output, dataDir: env.MCQ_DATA_DIR });
  try {
    const d = await runCli(['apply', '--order', '455', '--collect', '1', '--method', 'cash'], env);
    assert.equal(d.code, 0, d.err); assert.match(d.out, /DRY RUN/);
    assert.equal(chrome.seen.filter(m => m.cmd === 'apply').at(-1).args.confirm, false);
    assert.equal((await runCli(['apply', '--order', '455'], env)).code, 2, 'usage error');
    accessOn = false;
    const off = await runCli(['--json', 'list'], env);
    assert.equal(off.code, 14); assert.match(off.out, /agent_access_off/);
    fs.chmodSync(h.file, 0o644);
    const loose = await runCli(['list'], env);
    assert.equal(loose.code, 1); assert.match(loose.err, /readable by others/);
  } finally { h.close(); }
  assert.equal((await runCli(['list'], env)).code, 11, 'helper gone while Chrome runs: extension_missing');
});

test('cli: new orders end to end (CLI -> helper -> agent on a fake portal): dry run by default, exit codes, schema offline', async () => {
  const Agent = require('../extension/agent.js');
  const env = sandbox('no-');
  const posts = [], used = [{ code: 'DEMO01-00001', status: 'delivered', challan: '455' }];
  const api = {
    async store() { return { id: 's', storeName: 'Demo', storeCode: 'DEMO01', gstMode: 'no_gst' }; },
    async pricelist() { return [{ id: 'p1', service: 'steam_ironing', category: 'Men', name: 'Shirt', pricingType: 'fixed', unit: 'item', priceInPaise: 3900 },
      { id: 'p2', service: 'laundry', category: 'Laundry', name: 'Wash & Fold', pricingType: 'variable', unit: 'kg', priceInPaise: 8900 },
      { id: 'p3', service: 'dry_cleaning', category: 'Men', name: 'Shirt', pricingType: 'fixed', unit: 'item', priceInPaise: 9900 }]; },
    async customers() { return []; },
    async allChallans() { return used.slice(); },
    async ordersWithChallan(q, same) { return { complete: true, orders: used.filter(o => same(o.challan)) }; },
    async createOrder(b, key) { posts.push({ b, key }); used.push({ code: `DEMO01-0010${posts.length}`, status: 'picked_up', challan: b.challanNumber }); return { id: 'o' + posts.length, orderCode: `DEMO01-0010${posts.length}`, totalInPaise: 100 }; },
  };
  const chrome = fakeChrome(msg => Agent.run({ api, lock: { run: fn => fn() } }, msg.cmd, msg.args));
  const h = await Host.start({ input: chrome.input, output: chrome.output, dataDir: env.MCQ_DATA_DIR });
  const sample = path.join(__dirname, 'fixtures', 'orders-sample.csv');
  try {
    let r = await runCli(['--json', 'import-orders', '--file', sample], env);
    assert.equal(r.code, 1, 'invalid rows -> exit 1'); const d = JSON.parse(r.out);
    assert.equal(d.dryRun, true); assert.equal(posts.length, 0);
    assert.deepEqual(d.rows.map(x => x.errors.map(e => e.code)), [[], [], ['unknown_item'], ['challan_duplicate_in_input'], ['challan_exists'], ['bad_phone']]);
    assert.deepEqual(d.totals, { rows: 6, valid: 2, invalid: 4, pieces: 16, subtotalPaise: 3 * 3900 + 22250 + 9900, totalPaise: 3 * 3900 + 22300 + 9900, paidNowPaise: 0 });
    r = await runCli(['import-orders', '--file', sample, '--confirm'], env);
    assert.equal(r.code, 1); assert.match(r.out, /Nothing was created/); assert.equal(posts.length, 0, 'invalid rows block the confirm');
    r = await runCli(['import-orders', '--file', path.join(__dirname, 'fixtures', 'orders-sample.json')], env);
    assert.equal(r.code, 0, r.err); assert.match(r.out, /DRY RUN[\s\S]*Re-run with --confirm/);
    r = await runCli(['--json', 'import-orders', '--file', path.join(__dirname, 'fixtures', 'orders-sample.json'), '--confirm'], env);
    assert.equal(r.code, 0, r.err); assert.equal(JSON.parse(r.out).created, 2); assert.equal(posts.length, 2);
    r = await runCli(['--json', 'import-orders', '--file', path.join(__dirname, 'fixtures', 'orders-sample.json'), '--confirm'], env);
    assert.equal(r.code, 1); assert.equal(JSON.parse(r.out).created, 0); assert.equal(posts.length, 2, 're-run creates nothing');
    r = await runCli(['new-order', '--challan', '900', '--name', 'A', '--phone', '9800000001', '--item', 'steam_ironing/men/shirt=2'], env);
    assert.equal(r.code, 0, r.err); assert.match(r.out, /\[ok\] row 1 · challan 900[\s\S]*steam_ironing\/men\/shirt x2 = ₹78\.00/);
    r = await runCli(['--json', 'new-order', '--input', JSON.stringify({ challan: '901', name: 'A', phone: '9800000001', items: [{ item: 'shirt', qty: 1 }] })], env);
    assert.equal(r.code, 1); assert.deepEqual(JSON.parse(r.out).rows[0].errors[0].suggestions.slice(0, 2).sort(), ['dry_cleaning/men/shirt', 'steam_ironing/men/shirt']);
    r = await runCli(['--json', 'new-order', '--input', '{bad'], env);
    assert.equal(r.code, 2); assert.equal(JSON.parse(r.out).error.code, 'bad_input');
    r = await runCli(['--json', 'import-orders', '--file', '/nonexistent/x.csv'], env);
    assert.equal(r.code, 2); assert.equal(JSON.parse(r.out).error.code, 'bad_input');
    r = await runCli(['--json', 'items'], env);
    assert.equal(r.code, 0); assert.deepEqual(JSON.parse(r.out).items.map(i => i.key), ['dry_cleaning/men/shirt', 'laundry/laundry/wash-and-fold', 'steam_ironing/men/shirt']);
    assert.equal(posts.length, 2, 'no command but --confirm wrote anything');
    assert.ok(chrome.seen.filter(m => m.cmd === 'create-orders').every(m => typeof m.args.confirm === 'boolean'));
  } finally { h.close(); }
  const s = await runCli(['schema', 'new-order'], { ...env, MCQ_ASSUME_CHROME: 'stopped' });
  assert.equal(s.code, 0); assert.deepEqual(JSON.parse(s.out).required, ['challan', 'name', 'phone', 'items']);
});

test('cli: orders / customers / leads list end to end (CLI -> helper -> agent -> real api.js on a stub portal): envelope, tables, errors, GET only', async () => {
  const Agent = require('../extension/agent.js');
  const { stubPortal } = require('./listportal.js');
  const env = sandbox('ls-'), s = stubPortal();
  const chrome = fakeChrome(msg => Agent.run({ api: s.api, lock: { run: fn => fn() } }, msg.cmd, msg.args));
  const h = await Host.start({ input: chrome.input, output: chrome.output, dataDir: env.MCQ_DATA_DIR });
  try {
    let r = await runCli(['--json', 'orders', 'list', '--status', 'delivered', '--status', 'cancelled', '--page-size', '20', '--page', '2'], env);
    assert.equal(r.code, 0, r.err);
    let d = JSON.parse(r.out);
    const dc = s.fx.orders.filter(o => ['delivered', 'cancelled'].includes(o.status));
    assert.deepEqual([d.page, d.pageSize, d.total, d.hasMore, d.nextPage], [2, 20, dc.length, true, 3]);
    assert.deepEqual(d.items.map(o => o.code), dc.slice(20, 40).map(o => o.orderCode));
    assert.deepEqual(chrome.seen.at(-1), { type: 'call', id: chrome.seen.at(-1).id, cmd: 'orders-list', args: { statuses: ['delivered', 'cancelled'], from: null, to: null, customer: null, page: 2, pageSize: 20, all: false } });
    r = await runCli(['orders', 'list', '--all', '--limit', '30'], env);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /^230 order\(s\), showing 1-30 \(page 1, 30 per page\)\. More: --page 2\nCREATED \(IST\)/);
    assert.equal(r.out.trim().split('\n').length, 32, 'summary + header + 30 rows');
    r = await runCli(['--json', 'customers', 'list', '--search', 'asha', '--all'], env);
    d = JSON.parse(r.out); assert.equal(r.code, 0); assert.equal(d.total, 65); assert.equal(d.items.length, 65); assert.equal(d.hasMore, false);
    r = await runCli(['leads', 'list', '--status', 'new', '--type', 'service_lead'], env);
    assert.equal(r.code, 0, r.err); assert.match(r.out, /lead\(s\)[\s\S]*STATUS +TYPE/);
    r = await runCli(['customers', 'list', '--search', 'nobody-here'], env);
    assert.equal(r.code, 0); assert.equal(r.out, 'No customer(s) match.\n');
    // Usage errors stop before anything is sent.
    const sent = chrome.seen.length;
    for (const bad of [['orders', 'list', '--from', 'yesterday-ish'], ['orders', 'list', '--status', 'done'], ['leads', 'list', '--page-size', '500'], ['orders']]) {
      r = await runCli(['--json', ...bad], env);
      assert.equal(r.code, 2, bad.join(' ')); assert.equal(JSON.parse(r.out).error.code, 'usage');
    }
    assert.equal(chrome.seen.length, sent, 'nothing sent for usage errors');
    // A name filter scans every order; the count matches the fixture.
    r = await runCli(['--json', 'orders', 'list', '--customer', 'asha', '--all', '--limit', '5000'], env);
    assert.equal(r.code, 0, r.err);
    assert.equal(JSON.parse(r.out).total, s.fx.orders.filter(o => /asha/i.test(o.customerDisplayName)).length);
    // An extension-side refusal keeps its stable code (exit 1).
    s.fx.orders = Array.from({ length: 5001 }, (_, i) => ({ ...s.fx.orders[0], id: 'x' + i }));
    r = await runCli(['--json', 'orders', 'list', '--customer', 'asha'], env);
    assert.equal(r.code, 1); assert.equal(JSON.parse(r.out).error.code, 'too_many');
    assert.ok(s.log.length > 0 && s.log.every(l => l.method === 'GET'), 'only GET requests reached the portal');
    // Help covers the new commands.
    r = await runCli(['orders', 'list', '--help'], env);
    for (const t of ['--status S', '--from WHEN', '--customer C', '--all', '--limit N', 'hasMore', 'nextPage']) assert.ok(r.out.includes(t), t);
    const j = JSON.parse((await runCli(['leads', 'list', '--help', '--json'], env)).out);
    assert.equal(j.name, 'mcq leads list'); assert.ok(j.errorCodes.bad_date && j.errorCodes.too_many);
  } finally { h.close(); }
});

test('cli: cancel end to end (CLI -> helper -> agent -> real api.js on the fake portal): dry run by default, paid refused, exit codes', async () => {
  const Agent = require('../extension/agent.js');
  const Api = require('../extension/api.js');
  const Fake = require('./fakeportal.js');
  const fp = Fake.create(), api = Api.create(fp.fetch);
  const env = sandbox('cx-');
  const chrome = fakeChrome(msg => Agent.run({ api, lock: { run: fn => fn() } }, msg.cmd, msg.args));
  const h = await Host.start({ input: chrome.input, output: chrome.output, dataDir: env.MCQ_DATA_DIR });
  const byChallan = c => [...fp.db.values()].find(o => o.challanNumber === c);
  const sent = () => fp.log.filter(l => / \/orders\/[^/]+\/cancel$/.test(l)).length;
  try {
    let r = await runCli(['cancel', '--order', '455'], env);
    assert.equal(r.code, 0, r.err); assert.match(r.out, /DRY RUN[\s\S]*-> will cancel[\s\S]*Re-run with --confirm to cancel 1 order/);
    assert.equal(sent(), 0); assert.equal(byChallan('00455').status, 'ready_for_delivery');
    r = await runCli(['--json', 'cancel', '--order', '418'], env);
    assert.equal(r.code, 1, 'a refusal in the dry run exits 1'); assert.equal(JSON.parse(r.out).plan.items[0].refusal.code, 'has_payments');
    r = await runCli(['cancel', '--order', '418', '--order', '455', '--confirm'], env);
    assert.equal(r.code, 1, 'one refused -> exit 1'); assert.match(r.out, /Cancelled 1 order\(s\), 1 not cancelled[\s\S]*FAIL .*has_payments[\s\S]*ok {2}.*cancelled/);
    assert.equal(byChallan('00455').status, 'cancelled'); assert.equal(byChallan('00418').status, 'ready_for_delivery'); assert.equal(sent(), 1);
    r = await runCli(['--json', 'cancel', '--order', byChallan('00455').orderCode, '--confirm'], env);
    assert.equal(r.code, 0, 'already cancelled is a skip, not a failure'); assert.equal(JSON.parse(r.out).skipped, 1); assert.equal(sent(), 1);
    r = await runCli(['--json', 'cancel', '--order', '412'], env);
    assert.equal(r.code, 1); assert.equal(JSON.parse(r.out).error.code, 'ambiguous_order');
    r = await runCli(['cancel', '--help'], env);
    for (const s of ['DRY RUN unless --confirm', 'has_payments', '--reason T', 'Examples:']) assert.ok(r.out.includes(s), s);
    assert.ok(chrome.seen.filter(m => m.cmd === 'cancel').every(m => typeof m.args.confirm === 'boolean'));
    assert.deepEqual(fp.audit(), []);
  } finally { h.close(); }
});

test('cli: rebill end to end (CLI -> helper -> agent -> real api.js on the fake portal): dry run, confirm, refusal exit codes', async () => {
  const Agent = require('../extension/agent.js');
  const Api = require('../extension/api.js');
  const Fake = require('./fakeportal.js');
  const fp = Fake.create(), api = Api.create(fp.fetch);
  const env = sandbox('rb-');
  const chrome = fakeChrome(msg => Agent.run({ api, lock: { run: fn => fn() } }, msg.cmd, msg.args));
  const h = await Host.start({ input: chrome.input, output: chrome.output, dataDir: env.MCQ_DATA_DIR });
  const byChallan = c => [...fp.db.values()].find(o => o.challanNumber === c);
  try {
    let r = await runCli(['new-order', '--challan', '1501', '--name', 'Rebill Sample', '--phone', '9800000041', '--item', 'dry_cleaning/men/shirt=3', '--confirm'], env);
    assert.equal(r.code, 0, r.err + r.out);
    const old = byChallan('1501');
    r = await runCli(['rebill', '--order', '1501', '--final-total', '250'], env);
    assert.equal(r.code, 0, r.err); assert.match(r.out, /DRY RUN[\s\S]*Old: .*challan 1501[\s\S]*total ₹297\.00[\s\S]*New: challan 1501-2[\s\S]*total ₹250\.00[\s\S]*1\. create the new order[\s\S]*3\. cancel the old order/);
    assert.equal(byChallan('1501-2'), undefined); assert.equal(old.status, 'picked_up');
    r = await runCli(['--json', 'rebill', '--order', '1501', '--final-total', '300'], env);
    assert.equal(r.code, 1, 'a refused dry run exits 1'); assert.equal(JSON.parse(r.out).plan.refusal.code, 'bad_discount');
    r = await runCli(['rebill', '--order', '1501', '--final-total', '250', '--to', 'ready', '--confirm'], env);
    assert.equal(r.code, 0, r.err + r.out); assert.match(r.out, /ok {3}create the new order[\s\S]*ok {3}cancel the old order[\s\S]*Re-billed: .* is cancelled, DEMO01-\d+ \(challan 1501-2\) is the current order/);
    assert.deepEqual([old.status, byChallan('1501-2').status, byChallan('1501-2').totalInPaise], ['cancelled', 'ready_for_delivery', 25000]);
    r = await runCli(['rebill', '--order', '1501'], env);
    assert.equal(r.code, 2, 'usage error: no bill change');
    r = await runCli(['rebill', '--help'], env);
    for (const s of ['DRY RUN unless --confirm', '455 -> 455-2 -> 455-3', 'has_payments', 'Examples:']) assert.ok(r.out.includes(s), s);
    assert.deepEqual(fp.audit(), []);
  } finally { h.close(); }
});
