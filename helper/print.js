/* Printing from the helper.
 * Final bill: RAW ESC/POS on the receipt printer (80 mm, 48 columns). The extension sends bill data (Core.billModel);
 * this builds the bytes with the same core.js and sends them to the printer queue as RAW, so the printer's own bold
 * font is used instead of a page driver's thin rendering.
 * Cloth tags (optional): when a label printer queue is set, the tag models (MCQTags.tagModels) are drawn as a
 * 55 x 55 mm PDF (helper/tagpdf.js) and printed through that queue's driver. Without it, the extension prints tags
 * with the browser print dialog, as the portal does.
 *   printer "<queue>"       -> `lp -d <queue> -o raw` (CUPS, macOS/Linux), bytes on stdin
 *   tagPrinter "<queue>"    -> `lp -d <queue> -o media=Custom.55x55mm` (driver-rendered PDF, not raw)
 *   "file:<path>"           -> write the bytes to that file (dry run; nothing is printed)
 * Settings live in <dataDir>/config.json (mode 0600), set with `mcq config`. MCQ_PRINTER / MCQ_TAG_PRINTER override. */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const Core = require('../extension/core.js');
const Tags = require('../extension/tags.js');
const { tagPdf } = require('./tagpdf.js');

const MAX_BILLS = 20;
const MAX_LINES = 200;
const MAX_TAG_LABELS = 1000;       // per print request (a bulk selection of orders)
const LP_TIMEOUT_MS = 20000;
const KEYS = { printer: 200, tagPrinter: 200, brand: 24, storeName: 48, address: 200 };
const RAW = ['-o', 'raw'];
const TAG_MEDIA = ['-o', 'media=Custom.55x55mm'];

const configFile = dataDir => path.join(dataDir, 'config.json');

function readConfig(dataDir) {
  let c = {};
  try { c = JSON.parse(fs.readFileSync(configFile(dataDir), 'utf8')); } catch { c = {}; }
  const out = {};
  for (const [k, max] of Object.entries(KEYS)) if (typeof c[k] === 'string' && c[k].trim()) out[k] = c[k].trim().slice(0, max);
  return out;
}

// Merge changes (a value of null clears the key) and write atomically, 0600 in a 0700 directory.
function writeConfig(dataDir, changes) {
  const cur = readConfig(dataDir);
  for (const [k, v] of Object.entries(changes)) {
    if (!(k in KEYS)) throw new Error(`unknown setting ${k}`);
    if (v == null || String(v).trim() === '') delete cur[k];
    else {
      const s = String(v).trim();
      if (s.length > KEYS[k]) throw new Error(`${k} is longer than ${KEYS[k]} characters`);
      if (/[\x00-\x1f]/.test(s)) throw new Error(`${k} has control characters`);
      cur[k] = s;
    }
  }
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const tmp = path.join(dataDir, `.config.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(cur, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, configFile(dataDir));
  return cur;
}

const printerOf = (cfg, env) => String((env && env.MCQ_PRINTER) || cfg.printer || '').trim();
const tagPrinterOf = (cfg, env) => String((env && env.MCQ_TAG_PRINTER) || cfg.tagPrinter || '').trim();

// Queue names go to lp as one argv entry (no shell); still refuse anything that is not a plain CUPS queue name.
const QUEUE = /^[A-Za-z0-9_.@:-]{1,127}$/;

// Send bytes to a queue with `lp -d <queue> <options>` (or to a file: target). -> { job }
function lpPrint(bytes, printer, { lp = 'lp', timeoutMs = LP_TIMEOUT_MS, options = RAW } = {}) {
  if (printer.startsWith('file:')) {
    const file = printer.slice(5);
    if (!path.isAbsolute(file)) return Promise.reject(Object.assign(new Error('file: printer needs an absolute path'), { code: 'bad_printer' }));
    fs.writeFileSync(file, Buffer.from(bytes), { mode: 0o600 });
    return Promise.resolve({ job: `file:${file}` });
  }
  if (!QUEUE.test(printer)) return Promise.reject(Object.assign(new Error('Printer name has characters a CUPS queue cannot have'), { code: 'bad_printer' }));
  return new Promise((resolve, reject) => {
    let out = '', err = '', done = false;
    const child = spawn(lp, ['-d', printer, ...options], { stdio: ['pipe', 'pipe', 'pipe'] });
    const finish = (e, v) => { if (done) return; done = true; clearTimeout(t); e ? reject(e) : resolve(v); };
    const t = setTimeout(() => { child.kill('SIGKILL'); finish(Object.assign(new Error('lp did not finish in time'), { code: 'print_timeout' })); }, timeoutMs);
    child.stdout.on('data', d => { out = (out + d).slice(-500); });
    child.stderr.on('data', d => { err = (err + d).slice(-500); });
    child.on('error', e => finish(Object.assign(new Error(`Could not run lp: ${e.message}`), { code: 'print_failed' })));
    child.on('close', code => code === 0
      ? finish(null, { job: (/request id is (\S+)/.exec(out) || [])[1] || '' })
      : finish(Object.assign(new Error(`lp failed: ${(err || out).trim().slice(0, 200) || 'exit ' + code}`), { code: 'print_failed' })));
    child.stdin.on('error', () => { /* reported by close */ });
    child.stdin.end(Buffer.from(bytes));
  });
}
const rawPrint = (bytes, printer, opts = {}) => lpPrint(bytes, printer, { ...opts, options: RAW });

// Light shape check: the bill comes from our own extension, but keep sizes bounded.
function checkBill(b) {
  if (!b || typeof b !== 'object' || b.v !== 1 || !Array.isArray(b.groups)) throw Object.assign(new Error('Bad bill data'), { code: 'bad_bill' });
  const n = b.groups.reduce((a, g) => a + (Array.isArray(g && g.lines) ? g.lines.length + 1 : 1000), 0);
  if (n > MAX_LINES) throw Object.assign(new Error('Bill has too many lines'), { code: 'bad_bill' });
  for (const k of ['subtotalPaise', 'totalPaise', 'paidPaise', 'balPaise']) if (!Number.isInteger(b[k])) throw Object.assign(new Error(`Bad bill data (${k})`), { code: 'bad_bill' });
}

/* printBills(bills, { dataDir, env, lp }) -> { printer, jobs:[...] }; throws { code } on failure. */
async function printBills(bills, { dataDir, env = process.env, lp } = {}) {
  if (!Array.isArray(bills) || !bills.length || bills.length > MAX_BILLS) throw Object.assign(new Error('Nothing to print'), { code: 'bad_bill' });
  bills.forEach(checkBill);
  const cfg = readConfig(dataDir), printer = printerOf(cfg, env);
  if (!printer) throw Object.assign(new Error('No receipt printer set; run: mcq config --printer <queue>'), { code: 'printer_not_configured' });
  const docs = bills.map(b => Core.escposBytes(Core.billLines(b, cfg)));
  if (printer.startsWith('file:')) return { printer, jobs: [(await rawPrint(Buffer.concat(docs.map(d => Buffer.from(d))), printer)).job] };
  const jobs = [];
  for (const d of docs) jobs.push((await rawPrint(d, printer, { lp })).job);   // one job per bill, each ends with a cut
  return { printer, jobs };
}

/* printTags(tags, { dataDir, env, lp }) -> { printer, jobs:[job], labels }; one PDF job with a page per label.
 * Throws { code: 'tag_printer_not_configured' } when no label printer queue is set (the extension then uses the
 * browser print dialog). */
async function printTags(tags, { dataDir, env = process.env, lp } = {}) {
  if (!Array.isArray(tags) || !tags.length || tags.length > MAX_TAG_LABELS) throw Object.assign(new Error('Nothing to print'), { code: 'bad_tag' });
  tags.forEach(Tags.checkTag);
  const printer = tagPrinterOf(readConfig(dataDir), env);
  if (!printer) throw Object.assign(new Error('No label printer set; run: mcq config --tag-printer <queue>'), { code: 'tag_printer_not_configured' });
  const r = await lpPrint(tagPdf(tags), printer, { lp, options: TAG_MEDIA });
  return { printer, jobs: [r.job], labels: tags.length };
}

module.exports = { readConfig, writeConfig, printerOf, tagPrinterOf, lpPrint, rawPrint, printBills, printTags, configFile, KEYS, TAG_MEDIA };
