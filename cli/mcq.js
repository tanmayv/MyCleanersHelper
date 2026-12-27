#!/usr/bin/env node
/* mcq: local CLI for agents. Registers the native host if needed, finds the helper through its discovery file and
 * relays one command to the extension. Stable setup codes and exit codes (see EXIT). */
'use strict';
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { parse, UsageError, USAGE } = require('./args.js');
const { help } = require('./help.js');
const Reg = require('../helper/register.js');
const Print = require('../helper/print.js');
const Input = require('./orders-input.js');
const Orders = require('../extension/orders.js');
const Open = require('./open.js');

// A bit longer than the helper's own limits (helper/host.js TIMEOUT_MS), so the helper's timeout reply arrives first.
const CALL_TIMEOUT_MS = { apply: 140000, cancel: 140000, rebill: 140000, 'create-orders': 620000, 'orders-list': 140000, 'customers-list': 140000, 'leads-list': 140000, default: 40000 };

const rs = p => '₹' + (p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const EXIT = { ok: 0, error: 1, usage: 2, chrome_not_running: 10, extension_missing: 11, helper_not_registered: 12, not_signed_in: 13, agent_access_off: 14 };
// From npm the extension is the package's extension/ folder; mcq.exe has none, the user unzipped the release zip.
const EXT_FOLDER = Reg.isSea() ? 'the folder you unzipped from the MyCleanersHelper-extension zip' : Reg.extensionDir;
const MESSAGES = {
  chrome_not_running: 'Chrome is not running. Open Chrome and the portal (https://www.mycleaners.store).',
  extension_missing: `Chrome is running but the extension's helper is not connected. Load the extension (chrome://extensions > Developer mode > Load unpacked > ${EXT_FOLDER}), make sure it is enabled, then reload a portal tab. If the native host was just registered, reload the extension once.`,
  helper_not_registered: 'Could not register the Chrome native host.',
  not_signed_in: 'Signed out of the portal. Sign in at https://www.mycleaners.store.',
  agent_access_off: 'Agent access is turned off in the Quick deliver & pay panel.',
};

class CliError extends Error { constructor(code, message, exit) { super(message); this.code = code; this.exit = exit == null ? (EXIT[code] ?? 1) : exit; } }

// Is a Chrome/Chromium browser process running for this user? (only used to pick the right diagnosis)
function chromeRunning() {
  if (process.env.MCQ_ASSUME_CHROME) return process.env.MCQ_ASSUME_CHROME === 'running';   // tests
  if (process.platform === 'win32') {
    for (const exe of ['chrome.exe', 'chromium.exe']) {
      try { if (execFileSync('tasklist.exe', ['/FI', `IMAGENAME eq ${exe}`, '/NH', '/FO', 'CSV'], { encoding: 'utf8', windowsHide: true, timeout: 10000 }).toLowerCase().includes(`"${exe}"`)) return true; }
      catch { /* tasklist unavailable */ }
    }
    return false;
  }
  const names = process.platform === 'darwin' ? ['Google Chrome', 'Chromium'] : ['chrome', 'chromium', 'chromium-browser'];
  for (const n of names) { try { execFileSync('pgrep', ['-x', '-U', String(process.getuid()), n], { stdio: 'ignore' }); return true; } catch { /* not found */ } }
  return false;
}
const unreachable = detail => chromeRunning()
  ? new CliError('extension_missing', MESSAGES.extension_missing + (detail ? ` (${detail})` : ''))
  : new CliError('chrome_not_running', MESSAGES.chrome_not_running);

function register() {
  try { return Reg.ensure(); }
  catch (e) { throw new CliError('helper_not_registered', `${MESSAGES.helper_not_registered} ${e.message}`); }
}

function readEndpoint() {
  const file = path.join(Reg.dataDir(), 'endpoint.json');
  let st;
  try { st = fs.statSync(file); } catch { throw unreachable('no helper running'); }
  if (typeof process.getuid === 'function' && st.uid !== process.getuid()) throw new CliError('error', `${file} belongs to another user; refusing to use it`);
  // Windows has no mode bits; the file lives in the user's own %LOCALAPPDATA%, which only that user can read.
  if (process.platform !== 'win32' && (st.mode & 0o077) !== 0) throw new CliError('error', `${file} is readable by others (mode ${(st.mode & 0o777).toString(8)}); refusing to use it`);
  let ep; try { ep = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { throw new CliError('error', `${file} is not valid JSON`); }
  if (!Number.isInteger(ep.port) || typeof ep.token !== 'string') throw new CliError('error', `${file} is incomplete`);
  return ep;
}

function request(ep, method, urlPath, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const req = http.request({ host: '127.0.0.1', port: ep.port, method, path: urlPath, timeout: timeoutMs,
      headers: { Authorization: `Bearer ${ep.token}`, ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}) } }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => { try { resolve({ http: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }); } catch { reject(new CliError('bad_reply', 'Helper sent an unreadable reply', 1)); } });
    });
    req.on('timeout', () => req.destroy(new CliError('error', 'Helper did not answer in time')));
    req.on('error', e => reject(e instanceof CliError ? e : unreachable('stale helper endpoint: ' + e.code)));
    if (data) req.write(data);
    req.end();
  });
}

async function call(cmd, args) {
  const ep = readEndpoint();
  const r = await request(ep, 'POST', '/v1/call', { cmd, args }, CALL_TIMEOUT_MS[cmd] || CALL_TIMEOUT_MS.default);
  if (r.http === 401) throw unreachable('helper rejected the token; stale endpoint file');
  const b = r.body;
  if (!b || typeof b.ok !== 'boolean') throw new CliError('error', 'Unexpected reply from the helper');
  if (!b.ok) {
    const code = b.error && b.error.code || 'error', msg = b.error && b.error.message || 'failed';
    if (code === 'agent_access_off') throw new CliError('agent_access_off', MESSAGES.agent_access_off);
    if (code === 'signed_out') throw new CliError('not_signed_in', MESSAGES.not_signed_in);
    if (code === 'extension_gone') throw unreachable('Chrome closed the connection');
    throw new CliError(code, msg, 1);
  }
  return b.data;
}

// `mcq status`: one stable code for the whole setup, most basic problem first.
async function diagnose() {
  let reg;
  try { reg = register(); } catch (e) { return { code: 'helper_not_registered', registered: false, message: e.message, extensionDir: Reg.extensionDir }; }
  const out = { code: 'ok', registered: true, registeredNow: reg.changed, extensionDir: Reg.isSea() ? null : Reg.extensionDir,
    ...(reg.steps && reg.steps.length ? { installSteps: reg.steps } : {}) };
  try {
    const d = await call('status', {});
    Object.assign(out, d);
    if (!d.signedIn) { out.code = 'not_signed_in'; out.message = MESSAGES.not_signed_in; }
  } catch (e) {
    if (!(e instanceof CliError)) throw e;
    out.code = e.code in EXIT ? e.code : 'error'; out.message = e.message;
  }
  return out;
}

/* ---------- Human output ---------- */
const pad = (s, n) => { s = String(s == null ? '' : s); return s.length > n ? s.slice(0, n - 1) + '…' : s.padEnd(n); };
function table(rows) {
  const head = `${pad('CHALLAN', 8)} ${pad('ORDER', 13)} ${pad('STATUS', 18)} ${pad('CUSTOMER', 22)} ${pad('PHONE', 12)} ${'DUE'.padStart(11)}`;
  return [head, ...rows.map(o => `${pad(o.challan, 8)} ${pad(o.code, 13)} ${pad(o.status, 18)} ${pad(o.customer, 22)} ${pad(o.phone, 12)} ${(o.balancePaise ? rs(o.balancePaise) : '-').padStart(11)}`)].join('\n');
}
function showPlan(p) {
  const lines = [`Customer: ${p.customer} (${p.phone})`];
  for (const i of p.items) lines.push(`  ${i.code}${i.challan ? ' #' + i.challan : ''}: ` + [i.toStatus ? [i.fromStatus, ...(i.steps && i.steps.length ? i.steps : [i.toStatus])].join(' -> ') : `status stays ${i.fromStatus}`,
    i.amountPaise ? `collect ${rs(i.amountPaise)} of ${rs(i.balancePaise)} due${i.method ? ' by ' + i.method : ''}` : 'no payment'].join(', '));
  if (p.collectPaise) lines.push(`Collect total: ${rs(p.collectPaise)} by ${p.method === 'mixed' ? 'upi + cash' : p.method}`);
  return lines.join('\n');
}
const printedNote = d => d.printedVia === 'raw' ? `Final bill sent to the receipt printer${d.printer ? ` (${d.printer})` : ''}.`
  : d.printedVia === 'html' ? `Final bill sent to the browser print dialog${d.printError ? ` (receipt printer: ${d.printError.message})` : ''}.`
    : `Final bill not printed${d.printError ? `: ${d.printError.message}` : ''}.`;
const tagNote = d => d.tagPrintedVia === 'queue' ? `${d.tags} cloth tag(s) sent to the label printer${d.tagPrinter ? ` (${d.tagPrinter})` : ''}.`
  : `${d.tags} cloth tag(s) sent to the browser print dialog in the portal tab (55 x 55 mm; pick the label printer there).`;

// `mcq config`: local settings for the helper's receipt printing (no Chrome needed).
function config(set) {
  const dir = Reg.dataDir();
  let settings;
  try { settings = Object.keys(set).length ? Print.writeConfig(dir, set) : Print.readConfig(dir); }
  catch (e) { throw new CliError('error', e.message); }
  let queues = null;
  try { queues = execFileSync('lpstat', ['-e'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).split('\n').map(s => s.trim()).filter(Boolean); } catch { /* no CUPS */ }
  return { file: Print.configFile(dir), settings, envPrinter: process.env.MCQ_PRINTER || null, envTagPrinter: process.env.MCQ_TAG_PRINTER || null, queues };
}

/* ---------- New orders ---------- */
// Typed lines (custom, starch) by their text, as the bill shows them: "JACKET (DC)" (custom/custom/custom-item) x2 @ ₹150.00.
const typedText = (key, l) => `"${l.description}" (${key}) x${l.qty} @ ${rs(l.unitPaise)}`;
const lineText = l => (l.description ? typedText(l.item, l) : `${l.item}${l.qty != null ? ` x${l.qty}` : ` ${l.kg} kg, ${l.pieces} pcs`}`) + ` = ${rs(l.amountPaise)}`;
const issue = e => `${e.code}: ${e.message}`;
// One line with the Extras & Payment numbers of a new order, as the portal's summary shows them.
function billText(r) {
  const b = r.bill, x = r.extras || {}, parts = [];
  if (b.discountPaise) parts.push(`discount ${b.discountPercent}% -${rs(b.discountPaise)}` + (x.discountReason ? ` (${x.discountReason})` : ''));
  if (x.express) parts.push(`express +${b.expressPercent}% ${rs(b.expressFeePaise)}`);
  if (b.gstPaise) parts.push(`GST ${rs(b.gstPaise)}`);
  parts.push(`total ${rs(b.totalPaise)}`);
  parts.push(x.pay === 'paid_full' ? `paid now ${rs(b.paidNowPaise)} ${String(x.method).toUpperCase()} (full)` : x.pay === 'partial' ? `paid now ${rs(b.paidNowPaise)} ${String(x.method).toUpperCase()}, balance ${rs(b.balancePaise)}` : 'pay later');
  if (x.delivery === 'home' && x.address) parts.push(`home delivery: ${[x.address.line1, x.address.line2, x.address.city, x.address.postalCode].filter(Boolean).join(', ')}`);
  return parts.join(' · ');
}

function ordersText(d) {
  const out = [];
  if (d.dryRun) out.push(`DRY RUN, nothing was created${d.store && d.store.storeCode ? ` (${d.store.storeCode})` : ''}.`);
  const res = new Map((d.results || []).map(r => [r.row, r]));
  for (const r of d.rows) {
    const x = res.get(r.row);
    const tag = x ? { created: 'CREATED', failed: 'FAILED', invalid: 'INVALID', not_run: 'NOT RUN' }[x.result] : r.status === 'ok' ? 'ok' : 'INVALID';
    // "new" only means the store's customer list does not have the phone: the portal may still reuse a customer it
    // knows elsewhere (seen live: a phone outside the store's list came back with another name).
    const who = r.customer ? `${r.customer.name} (${r.customer.phone}${r.customer.existing ? ', existing customer' : r.customer.existing === false ? ', not in the store\'s customers' : ''})` : '';
    out.push(`[${tag}] row ${r.row} · challan ${r.challan || '-'} · ${who}${r.due ? ` · due ${r.due}` : ''}` + (x && x.orderCode ? ` · ${x.orderCode}` : ''));
    for (const l of r.lines) out.push('    ' + lineText(l));
    if (r.lines.length) out.push(`    subtotal ${rs(r.subtotalPaise)}, ${r.pieces} pcs`);
    if (r.lines.length && r.bill) out.push('    ' + billText(r));
    if (x && x.totalPaise != null && r.bill && x.totalPaise !== r.bill.totalPaise) out.push(`    ~ the portal's total is ${rs(x.totalPaise)}, mcq expected ${rs(r.bill.totalPaise)}: check the order in the portal`);
    for (const e of r.errors) out.push('    ! ' + issue(e));
    for (const w of r.warnings) out.push('    ~ ' + issue(w));
    if (x && x.result === 'failed' && x.error) out.push('    ! ' + issue(x.error));
  }
  const t = d.totals;
  out.push(`Total: ${t.valid} of ${t.rows} order(s) valid, ${t.pieces} pcs, ${rs(t.subtotalPaise)}`
    + (t.totalPaise != null && t.totalPaise !== t.subtotalPaise ? `, after discount/express/GST ${rs(t.totalPaise)}` : '') + (t.paidNowPaise ? `, paid now ${rs(t.paidNowPaise)}` : '')
    + (t.invalid ? `; ${t.invalid} with problems` : ''));
  if (d.dryRun) out.push(t.invalid ? 'Fix the rows marked INVALID (or add --continue-on-error to skip them), then re-run with --confirm.' : 'Re-run with --confirm to create them.');
  else if (d.refused) out.push('Nothing was created: some rows have problems. Fix them, or add --continue-on-error to create only the valid rows.');
  else out.push(`Created ${d.created}, failed ${d.failed}.`);
  return out.join('\n');
}
/* ---------- Re-bill ---------- */
const billLine = b => [`subtotal ${rs(b.subtotalPaise)}`, b.discountPaise ? `discount ${b.discountPercent}% -${rs(b.discountPaise)}` : '',
  b.expressPercent ? `express +${b.expressPercent}% ${rs(b.expressFeePaise)}` : '', b.gstPaise ? `GST ${rs(b.gstPaise)}` : '', `total ${rs(b.totalPaise)}`].filter(Boolean).join(' · ');
const STEP_TEXT = { create: 'create the new order', verify_total: 'check its total', cancel_old: 'cancel the old order' };
function rebillText(d) {
  const p = d.plan, o = p.old, n = p.new, out = [];
  if (d.dryRun) out.push('DRY RUN, nothing was changed.');
  out.push(`Old: ${o.code} · challan ${o.challan || '-'} · ${o.customer} (${o.phone}) · ${o.status}`, `    ${billLine(o.bill)}`);
  if (n.bill && n.items.length) out.push(`New: challan ${n.challan || '-'} · due ${n.due}`, ...n.items.map(l => '    ' + (l.description ? typedText(l.key, l) : `${l.key}${l.qty != null ? ` x${l.qty}` : ` ${l.kg} kg, ${l.pieces} pcs`}`) + ` = ${rs(l.amountPaise)}`), `    ${billLine(n.bill)}`
    + (n.extras && n.extras.discountReason ? ` (${n.extras.discountReason})` : ''));
  for (const w of p.warnings || []) out.push('    ~ ' + issue(w));
  if (p.refusal) {
    out.push(`REFUSED ${issue(p.refusal)}` + (p.refusal.nearestPaise ? ` (nearest: ${p.refusal.nearestPaise.map(rs).join(', ')})` : ''), 'Nothing was changed.');
    return out.join('\n');
  }
  if (d.dryRun) {
    out.push('Steps on --confirm:', ...p.steps.map((s, i) => `  ${i + 1}. ` + (STEP_TEXT[s] || (s.startsWith('status:') ? `move the new order to ${s.slice(7)}` : s.startsWith('pay:') ? `collect ${rs(+s.split(':')[1])} by ${s.split(':')[2]}` : 'print the new bill'))),
      `Cancel reason: "${p.cancelReason}"`, 'Re-run with --confirm to re-bill. The old order is cancelled only after the new one exists with this total.');
    return out.join('\n');
  }
  for (const s of d.steps) out.push(`  ${s.result === 'ok' ? 'ok  ' : 'FAIL'} ${STEP_TEXT[s.step] || s.step}${s.code ? ` (${s.code})` : ''}${s.error ? `: ${issue(s.error)}` : ''}`);
  if (d.apply) out.push(...d.apply.results.map(r => `  ${r.status === 'error' || r.pay === 'error' || r.pay === 'skipped' ? 'FAIL' : 'ok  '} ${r.code}: ` + [r.status === 'ok' ? 'status changed' : r.status === 'error' ? 'status failed: ' + r.statusErr : '',
    r.pay === 'ok' ? `paid ${rs(r.paidPaise)}` : r.pay === 'error' || r.pay === 'skipped' ? 'payment failed: ' + r.payErr : ''].filter(Boolean).join('; ')));
  if (d.apply && (d.apply.printedVia || d.apply.printError)) out.push(printedNote(d.apply));
  else if (d.printedVia || d.printError) out.push(printedNote(d));
  out.push(d.oldCancelled ? `Re-billed: ${o.code} is cancelled, ${d.current} (challan ${n.challan}) is the current order.`
    : d.newOrder ? `STOPPED: ${d.newOrder.code} was created but ${o.code} is still open. Current order: ${d.current}. ${d.error ? d.error.message : ''}`
      : `Nothing was changed: ${d.error ? issue(d.error) : 'stopped'}. Current order: ${d.current}.`);
  if (d.apply && d.apply.receipt) out.push('', d.apply.receipt);
  return out.join('\n');
}
const ordersFailed = d => !!(d.totals.invalid || d.failed || d.refused);

/* ---------- Lists (orders / customers / leads) ---------- */
const day = iso => iso ? new Date(Date.parse(iso) + 5.5 * 3600e3).toISOString().slice(0, 16).replace('T', ' ') : '-';   // IST
function pageLine(d, noun) {
  if (!d.total) return `No ${noun} match.`;
  const from = (d.page - 1) * d.pageSize + 1, to = from + d.items.length - 1;
  return `${d.total} ${noun}` + (d.items.length ? `, showing ${from}-${to}` : `, none on page ${d.page}`) + ` (page ${d.page}, ${d.pageSize} per page)` +
    (d.hasMore ? `. More: --page ${d.nextPage}` : '.');
}
const listTables = {
  'orders list': d => [`${pad('CREATED (IST)', 16)} ${pad('CHALLAN', 8)} ${pad('ORDER', 13)} ${pad('STATUS', 18)} ${pad('CUSTOMER', 20)} ${pad('PHONE', 11)} ${'TOTAL'.padStart(11)} ${'DUE'.padStart(11)}`,
    ...d.items.map(o => `${pad(day(o.createdAt), 16)} ${pad(o.challan, 8)} ${pad(o.code, 13)} ${pad(o.status, 18)} ${pad(o.customer, 20)} ${pad(o.phone, 11)} ${rs(o.totalPaise).padStart(11)} ${(o.balancePaise ? rs(o.balancePaise) : '-').padStart(11)}`)],
  'customers list': d => [`${pad('NAME', 26)} ${pad('PHONE', 11)} ${'ORDERS'.padStart(6)}  LAST ORDER (IST)`,
    ...d.items.map(c => `${pad(c.name, 26)} ${pad(c.phone, 11)} ${String(c.orderCount == null ? '-' : c.orderCount).padStart(6)}  ${day(c.lastOrderAt)}`)],
  'leads list': d => [`${pad('CREATED (IST)', 16)} ${pad('STATUS', 10)} ${pad('TYPE', 14)} ${pad('SOURCE', 14)} ${pad('NAME', 20)} ${pad('PHONE', 11)} PICKUP (IST)`,
    ...d.items.map(l => `${pad(day(l.createdAt), 16)} ${pad(l.status, 10)} ${pad(l.type, 14)} ${pad(l.source, 14)} ${pad(l.name, 20)} ${pad(l.phone, 11)} ${l.scheduledPickupAt ? day(l.scheduledPickupAt) : '-'}`)],
};
const LIST_NOUN = { 'orders list': 'order(s)', 'customers list': 'customer(s)', 'leads list': 'lead(s)' };

function human(cmd, d) {
  if (listTables[cmd]) return [pageLine(d, LIST_NOUN[cmd]), ...(d.items.length ? listTables[cmd](d) : [])].join('\n');
  switch (cmd) {
    case 'items': return `${d.total} item(s). Use the key with --item KEY=QTY (per kg: KEY=KGkg:PIECES).\n` +
      d.items.map(i => `${pad(i.key, 58)} ${pad(i.typed ? 'typed price' : i.input === 'qty' ? 'per ' + i.unit : 'per kg + pcs', 13)} ${(i.typed ? 'your ₹' : rs(i.pricePaise)).padStart(10)}${i.supported ? '' : '  (not orderable via mcq)'}`).join('\n')
      + (d.items.some(i => i.typed) ? '\nTyped items: in --input JSON as { "item": KEY, "qty": N, "description": "JACKET (DC)", "price": "150" } (price per unit).' : '');
    case 'new-order':
    case 'import-orders': return ordersText(d);
    case 'schema': return JSON.stringify(d, null, 2);
    case 'status': {
      const lines = [`status: ${d.code}`];
      for (const s of d.installSteps || []) lines.push('Setup: ' + s);
      if (d.registeredNow) lines.push('Registered the Chrome native host just now (reload the extension once if it was already loaded).');
      if (d.code !== 'ok') { lines.push(d.message); return lines.join('\n'); }
      lines.push(`Helper: ok · Extension ${d.extension} · Agent access: on`);
      lines.push(`Portal: signed in · ${d.store.storeName} (${d.store.storeCode})`);
      lines.push(`Open orders: ${d.openTotal}` + (d.openTotal ? ' (' + Object.entries(d.open).map(([k, v]) => `${k} ${v}`).join(', ') + ')' : ''));
      return lines.join('\n');
    }
    case 'open': return [human('status', d), d.opened.launched ? `Opened ${Open.STORE_URL} in Chrome; waited ${Math.round(d.opened.waitedMs / 1000)} s.` : d.code === 'ok' ? 'Already ok: nothing opened.' : 'Nothing opened.'].join('\n');
    case 'uninstall': return d.removed.length ? 'Removed:\n' + d.removed.map(f => '  ' + f).join('\n') + '\nAlso remove the extension in chrome://extensions.'
      + (process.platform === 'win32' ? ' Open a new terminal: this one still has the old PATH.' : '') : 'Nothing to remove.';
    case 'list': return `${d.total} open order(s)` + (d.orders.length < d.total ? `, showing ${d.orders.length}` : '') + '\n' + table(d.orders);
    case 'find':
      if (d.kind === 'none') return `Nothing open matches "${d.query}".`;
      if (d.kind === 'many') return 'Several customers match; use an order code:\n' + table(d.orders);
      return `Customer: ${d.customer.name} (${d.customer.phone}) · ${d.orders.length} open order(s)` + (d.matched.length ? ` · matched ${d.matched.join(', ')}` : '') + '\n' + table(d.orders)
        + '\nAllowed targets: ' + d.orders.map(o => `${o.code}: ${o.allowed.join('/') || 'none'}`).join('; ');
    case 'apply':
      if (d.dryRun) return 'DRY RUN, nothing was changed. Re-run with --confirm to apply:\n' + showPlan(d.plan);
      return [showPlan(d.plan), 'Results:', ...d.results.map(r => `  ${r.status === 'error' || r.pay === 'error' || r.pay === 'skipped' ? 'FAIL' : 'ok  '} ${r.code}: ` + [
        r.status === 'ok' ? 'status changed' : r.status === 'error' ? 'status failed: ' + r.statusErr : '',
        r.pay === 'ok' ? `paid ${rs(r.paidPaise)}${r.already ? ' (already recorded)' : ''}` + (r.balAfterPaise != null ? `, balance now ${rs(r.balAfterPaise)}` : '') : r.pay === 'error' || r.pay === 'skipped' ? 'payment failed: ' + r.payErr : '',
      ].filter(Boolean).join('; ')), ...(d.printedVia || d.printError ? [printedNote(d)] : []), ...(d.receipt ? ['', d.receipt] : [])].join('\n');
    case 'rebill': return rebillText(d);
    case 'cancel': {
      const word = { cancel: 'will cancel', skip: 'skip: already cancelled', refuse: 'REFUSED' };
      const lines = d.plan.items.map(i => `  ${i.code} · challan ${i.challan || '-'} · ${i.customer} · ${i.status} · total ${rs(i.totalPaise)}`
        + (i.paidPaise ? ` · paid ${rs(i.paidPaise)}` : '') + ` -> ${word[i.action]}` + (i.action === 'refuse' ? `: ${i.refusal.message}` : ''));
      if (d.dryRun) {
        const n = d.plan.items.filter(i => i.action === 'cancel').length;
        return `DRY RUN, nothing was changed. Reason sent to the portal: "${d.plan.reason}"\n${lines.join('\n')}\n`
          + (n ? `Re-run with --confirm to cancel ${n} order(s). Cancelling cannot be undone in the portal.` : 'Nothing would be cancelled.');
      }
      const label = { cancelled: 'ok  ', skipped: 'skip', refused: 'FAIL', failed: 'FAIL' };
      return [`Cancelled ${d.cancelled} order(s)` + (d.skipped ? `, ${d.skipped} already cancelled` : '') + (d.refused + d.failed ? `, ${d.refused + d.failed} not cancelled` : '') + '.',
        ...d.results.map(r => `  ${label[r.result]} ${r.code}: ${r.result}` + (r.error ? ` (${r.error.code}: ${r.error.message})` : ''))].join('\n');
    }
    case 'print': {
      const out = [];
      if (d.printed && d.printedVia) out.push(printedNote(d));
      if (d.printed && d.tagPrintedVia) out.push(tagNote(d));
      if (d.printed) out.push('Status and payments were not changed.');
      if (d.receipt) out.push('', d.receipt);
      if (d.tagText) out.push('', `Cloth tags (${d.tags}, 55 x 55 mm):`, d.tagText);
      return out.join('\n').replace(/^\n/, '');
    }
    case 'config': {
      const s = d.settings, lines = [`Config: ${d.file}`,
        `  printer:    ${s.printer || '(not set: bills open the browser print dialog)'}${d.envPrinter ? `  [MCQ_PRINTER=${d.envPrinter} overrides it]` : ''}`,
        `  tag-printer: ${s.tagPrinter || '(not set: cloth tags open the browser print dialog, as in the portal)'}${d.envTagPrinter ? `  [MCQ_TAG_PRINTER=${d.envTagPrinter} overrides it]` : ''}`,
        `  brand:      ${s.brand || '(default) mycleaners.in'}`,
        `  store-name: ${s.storeName || '(from the portal)'}`,
        `  address:    ${s.address || '(none)'}`];
      if (d.queues) lines.push(`Printer queues: ${d.queues.length ? d.queues.join(', ') : '(none found)'}`);
      return lines.join('\n');
    }
  }
  return JSON.stringify(d, null, 2);
}

// io lets tests capture output without touching process.stdout (the node test runner uses it).
// mcq.exe started with no arguments (double-clicked in Explorer): install, then say what to do next.
function firstRun(io) {
  let r;
  try { r = register(); } catch (e) { io.err(`mcq: ${e.message}\n`); return EXIT[e.code] ?? 1; }
  const lines = r.changed ? ['MyCleaners Helper is set up for this Windows user:', ...r.steps.map(s => '  - ' + s)] : ['MyCleaners Helper is already set up for this Windows user.'];
  lines.push('', 'Next:', '  1. Load the extension in Chrome (chrome://extensions > Developer mode > Load unpacked > the unzipped extension folder).',
    '  2. Open a NEW terminal and run:  mcq status', '', `mcq is in ${r.wrapper}. Remove everything with:  mcq uninstall`);
  io.out(lines.join('\n') + '\n');
  return 0;
}

// deps (tests): { launch, sleep, now } for `mcq open` / --open.
async function main(argv, io = { out: s => process.stdout.write(s), err: s => process.stderr.write(s) }, deps = {}) {
  if (!argv.length && process.platform === 'win32' && Reg.isSea()) return firstRun(io);
  let p;
  try { p = parse(argv); } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    if (argv.includes('--json')) io.out(JSON.stringify({ ok: false, error: { code: 'usage', message: e.message } }) + '\n');
    io.err(`mcq: ${e.message}\n${USAGE}\n`);
    return 2;
  }
  if (p.help) { io.out(help(p.cmd, p.json) + '\n'); return 0; }
  const show = (cmd, d) => io.out((p.json ? JSON.stringify(d, null, 2) : human(cmd, d)) + '\n');
  // Progress goes to stderr, so --json output on stdout stays one object.
  const openAndWait = wait => Open.openAndWait({ diagnose, launch: deps.launch || (() => Open.launch()), sleep: deps.sleep, now: deps.now,
    log: line => io.err(`mcq open: ${line}\n`) }, wait);
  try {
    if (p.cmd === 'open' || (p.open && p.cmd === 'status')) {
      const d = await openAndWait(p.cmd === 'open' ? p.args.wait : Open.WAIT_DEFAULT_S);
      show(p.cmd, d); return EXIT[d.code] ?? 1;
    }
    if (p.open) { const d = await openAndWait(Open.WAIT_DEFAULT_S); if (d.code !== 'ok') throw new CliError(d.code in EXIT ? d.code : 'error', d.message); }
    if (p.cmd === 'uninstall') { show('uninstall', Reg.unregister()); return 0; }
    if (p.cmd === 'schema') { io.out(JSON.stringify(Orders.schema(p.args.kind), null, 2) + '\n'); return 0; }   // local, always JSON
    if (p.cmd === 'status') { const d = await diagnose(); show('status', d); return EXIT[d.code] ?? 1; }
    register();                                  // every command self-installs the native host (idempotent)
    if (p.cmd === 'config') { show('config', config(p.args.set)); return 0; }
    if (p.cmd === 'new-order' || p.cmd === 'import-orders') {
      let rows;
      try {
        rows = p.cmd === 'new-order' ? (p.args.rows || [Input.rowFromFlags({ input: p.args.input })]) : Input.readOrdersFile(p.args.file, p.args.format);
      } catch (e) { if (e instanceof Input.InputError) throw new CliError('bad_input', e.message, 2); throw e; }
      const data = await call('create-orders', { rows, confirm: p.args.confirm, continueOnError: !!p.args.continueOnError });
      show(p.cmd, data);
      return ordersFailed(data) ? 1 : 0;
    }
    const data = await call(p.wire || p.cmd, p.args);
    show(p.cmd, data);
    if (p.cmd === 'rebill') return data.refused || data.failed ? 1 : 0;
    if (p.cmd === 'cancel') return (data.dryRun ? data.plan.items.some(i => i.action === 'refuse') : data.refused + data.failed > 0) ? 1 : 0;
    return p.cmd === 'apply' && data.failed ? 1 : 0;
  } catch (e) {
    if (!(e instanceof CliError)) throw e;
    if (p.json) io.out(JSON.stringify({ ok: false, error: { code: e.code, message: e.message } }) + '\n');
    io.err(`mcq: ${e.message}\n`);
    return e.exit;
  }
}

/* Process entry, for `node cli/mcq.js` and for mcq.exe (scripts/build-exe.js). Chrome starts a native host with the
 * calling extension's origin as an argument (plus --parent-window=N on Windows): then run the helper, not the CLI. */
function run(argv = process.argv.slice(2)) {
  if (argv.some(a => a.startsWith('chrome-extension://'))) return require('../helper/host.js').run();
  const doubleClicked = !argv.length && process.platform === 'win32' && Reg.isSea() && process.stdin.isTTY;
  main(argv).then(code => {
    process.exitCode = code;
    if (!doubleClicked) return;
    process.stdout.write('\nPress Enter to close this window.');   // Explorer closes the console as soon as we exit
    process.stdin.resume(); process.stdin.once('data', () => process.exit(code));
  }, e => { process.stderr.write(`mcq: ${e.message}\n`); process.exitCode = 1; });
}
if (require.main === module) run();
module.exports = { main, run, readEndpoint, call, human, diagnose, EXIT };
