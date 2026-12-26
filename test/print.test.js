'use strict';
/* Print bill / Print tag without any change, and the cloth tag (challan tag) itself. Synthetic data only.
 * tag-golden.json was produced by the portal's own tag builder (its order page bundle) on tag-cases.json, so these
 * tests pin "same content and size as the portal's Print Tags". The PDF golden (helper path) is a sha256 of the bytes;
 * regenerate deliberately with MCQ_UPDATE_GOLDEN=1 and look at the PDF before committing. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { PassThrough } = require('node:stream');
const Core = require('../extension/core.js');
const Tags = require('../extension/tags.js');
const Api = require('../extension/api.js');
const Agent = require('../extension/agent.js');
const Fake = require('./fakeportal.js');
const Print = require('../helper/print.js');
const Host = require('../helper/host.js');
const { tagPdf } = require('../helper/tagpdf.js');
const { parse } = require('../cli/args.js');

const base = path.join(os.homedir(), '.cache', 'mcq-tests');
fs.mkdirSync(base, { recursive: true });
const CASES = require('./fixtures/tag-cases.json');
const GOLDEN = require('./fixtures/tag-golden.json').cases;
const PDF_GOLDEN = path.join(__dirname, 'fixtures', 'tag-golden-pdf.sha256');
const allTags = () => CASES.flatMap(c => Tags.tagModels(c.order));

/* ---------- The tag: same content and markup as the portal ---------- */
test('tag: markup is byte-for-byte what the portal builds for the same synthetic orders', () => {
  assert.equal(CASES.length, Object.keys(GOLDEN).length);
  for (const c of CASES) assert.equal(Tags.tagModels(c.order).map(Tags.tagLabelHtml).join(''), GOLDEN[c.name], c.name);
});

test('tag: one label per piece, 55 x 55 mm, with the challan number and piece count', () => {
  const [a, b, c] = Tags.tagModels(CASES[0].order);
  assert.deepEqual([a.challanLine, a.piece, a.due, a.headline, a.text, a.customer.text], [{ text: '#00455', fontSize: '17pt' }, 'Piece 1 of 3', 'DUE: 23/12 (WED)',
    { text: '— Dry Clean —', fontSize: '8.5pt' }, { text: 'Shirt', fontSize: '9.5pt' }, 'Asha Verma'], 'challan as the portal has it (leading zeros kept)');
  assert.equal(b.text, null, 'piece text equal to the badge (spacing/case ignored) is not repeated');
  assert.deepEqual(c.headline, { text: '— Saree (silk) —', fontSize: '8.5pt' }, 'no badge: the piece text is the headline');
  assert.deepEqual(a.footer, [{ text: 'TESTPUR', fontSize: '9pt' }, { text: 'SYN001-00042', fontSize: '9pt' }], 'store without the brand prefix, then the order code');
  const html = Tags.tagLabelHtml(a);
  assert.match(html, /^<div class="tag-label" style="width:55mm;height:55mm;box-sizing:border-box;padding:2mm 4mm 1mm;/);
  const doc = Tags.tagDocHtml([a, b, c]);
  assert.match(doc, /@page \{ size: 55mm 55mm; margin: 0; \}/);
  assert.equal((doc.match(/class="tag-label"/g) || []).length, 3);
  assert.match(doc, /\.tag-label:last-child \{ page-break-after: auto;/);
});

test('tag: field rules (dates in India time, challan sizes, express, store label, fallbacks)', () => {
  assert.equal(Tags.dueLine('2026-12-24T18:31:00.000Z', null), 'DUE: 25/12 (FRI)', 'after 18:30 UTC it is the next day in India');
  assert.equal(Tags.dueLine(null, '2026-12-25T00:00:00.000Z'), 'DATE: 25/12 (FRI)');
  assert.equal(Tags.dueLine(null, 'nope'), '');
  assert.deepEqual(['1', '123456', '1234567', '123456789012', '1234567890123456789012345'].map(c => Tags.challanLine(c).fontSize), ['17pt', '17pt', '15pt', '13.5pt', '12pt']);
  assert.equal(Tags.challanLine('1234567890123456789012345').text, '#123456789012345678901…');
  assert.deepEqual(Tags.challanLine('  '), { text: '#N/A', fontSize: '12pt' });
  assert.deepEqual(Tags.headline('Dry Clean', 'x', true), { text: '— Dry Clean · EXPRESS —', fontSize: '8.5pt' });
  assert.deepEqual(Tags.headline(null, 'Jacket', true), { text: '— Jacket · EXPRESS —', fontSize: '8.5pt' }, 'up to 20 characters with the dashes');
  assert.deepEqual(Tags.headline(null, 'Woollen Jacket', true), { text: 'Woollen Jacket · EXPRESS', fontSize: '8.5pt' });
  assert.equal(Tags.headline(null, '', false), null);
  assert.deepEqual(['MyCleaners Testpur', 'Mycleaners', 'My Cleaners X', 'Other'].map(n => Tags.storeLabel(n, 'City')), ['Testpur', 'City', 'X', 'Other']);
  assert.deepEqual(Tags.footer('', '', ' ', 'syn004'), [{ text: 'SYN004', fontSize: '9pt' }]);
  assert.equal(Tags.customerText('Customer: Ravi '), 'Ravi');
  assert.equal(Tags.customerText(''), 'Walk-in');
  const three = Tags.tagModels(CASES[2].order);
  assert.deepEqual(three.map(m => m.headline && m.headline.text), ['— Bedsheet —', null, '— Item 3 —'], 'labels, an empty label, then Item N');
  assert.deepEqual(Tags.tagModels(CASES[3].order).map(m => m.headline.text), ['Blue curtains, Blanket, light'], 'one tag: the first three item titles');
  assert.deepEqual(Tags.tagModels(CASES[5].order), [], 'no tags, nothing to print');
  assert.throws(() => Tags.tagModels({ id: 'x', clothTags: new Array(Tags.MAX_TAGS + 1).fill('t') }), { code: 'too_many_tags' });
  assert.throws(() => Tags.tagModels(null), { code: 'bad_response' });
});

test('tag: plain text view and shape check', () => {
  const t = Tags.tagText(Tags.tagModels(CASES[0].order));
  assert.equal(t.split('\n').filter(l => /^-+$/.test(l)).length, 3);
  assert.match(t, /^ +#00455$/m);
  assert.ok(t.split('\n').every(l => l.length <= 32));
  for (const m of allTags()) Tags.checkTag(JSON.parse(JSON.stringify(m)));
  const good = Tags.tagModels(CASES[0].order)[0];
  for (const bad of [null, { ...good, v: 2 }, { ...good, challanLine: { text: 'x', fontSize: '12px' } }, { ...good, footer: [good.footer[0], good.footer[0], good.footer[0]] }, { ...good, customer: { text: 'x'.repeat(121), fontSize: '9pt' } }]) {
    assert.throws(() => Tags.checkTag(bad), { code: 'bad_tag' });
  }
});

/* ---------- The PDF the helper sends to a label printer queue ---------- */
test('tag pdf: one 55 x 55 mm page per label, the label text, deterministic bytes (golden)', () => {
  const tags = allTags(), pdf = tagPdf(tags), s = pdf.toString('latin1');
  assert.match(s, /^%PDF-1\.4\n/);
  assert.match(s, /\/Count 11 >>/);
  assert.equal((s.match(/\/MediaBox \[0 0 155\.906 155\.906\]/g) || []).length, 11, '55 mm = 155.906 pt');
  for (const want of ['(#00455) Tj', '(Piece 1 of 3) Tj', '(DUE: 23/12 \\(WED\\)) Tj', '(\\227 Dry Clean \\227) Tj', '(SYN001-00042) Tj']) assert.ok(s.includes(want), want);
  assert.ok(tagPdf(tags).equals(pdf), 'same input, same bytes');
  // xref offsets point at the objects.
  const xref = +/startxref\n(\d+)/.exec(s)[1], offs = s.slice(xref).split('\n').slice(3).filter(l => / n $/.test(l)).map(l => +l.slice(0, 10));
  offs.forEach((o, i) => assert.equal(s.slice(o, o + String(i + 1).length + 6), `${i + 1} 0 obj`));
  const sha = crypto.createHash('sha256').update(pdf).digest('hex') + '\n';
  if (process.env.MCQ_UPDATE_GOLDEN) fs.writeFileSync(PDF_GOLDEN, sha);
  assert.equal(sha, fs.readFileSync(PDF_GOLDEN, 'utf8'), 'PDF bytes changed; review it and regenerate with MCQ_UPDATE_GOLDEN=1');
  assert.throws(() => tagPdf([]), { code: 'bad_tag' });
});

/* ---------- Print only never writes ---------- */
// An api whose write methods fail the test if called; every call is recorded.
function readOnlyApi(fp) {
  const real = Api.create(fp.fetch), calls = [];
  const api = new Proxy(real, { get(t, k) {
    if (['patchStatus', 'postPayment', 'createOrder'].includes(k)) return () => { throw new Error(`write ${String(k)} called by a print`); };
    const v = t[k]; return typeof v === 'function' ? (...a) => { calls.push(String(k)); return v(...a); } : v;
  } });
  return { api, calls };
}
const snapshot = fp => JSON.stringify([...fp.db.values()].map(o => [o.id, o.status, o.version, o.balanceInPaise, o.payments.length]));
const httpWrites = fp => fp.log.filter(l => !/^GET /.test(l));

test('print only: bill and tag, single and bulk, any status, never change status or payment', async () => {
  const fp = Fake.create(), { api, calls } = readOnlyApi(fp), before = snapshot(fp);
  const ids = [...fp.db.keys()], sent = { bills: [], tags: [] };
  const deps = { api, store: { storeName: 'Demo Store' },
    printBills: async b => { sent.bills.push(...b); return { via: 'raw', printer: 'Receipt_Q' }; },
    printTags: async t => { sent.tags.push(...t); return { via: 'html' }; } };
  const one = await Tags.printOnly(deps, 'bill', [ids[0]]);
  assert.deepEqual([one.kind, one.orders, one.sent, one.via, one.printer, one.failed], ['bill', 1, 1, 'raw', 'Receipt_Q', []]);
  const bulkBills = await Tags.printOnly(deps, 'bill', ids);
  assert.equal(bulkBills.sent, ids.length, 'every selected order, delivered ones too');
  const bulkTags = await Tags.printOnly(deps, 'tag', ids.concat(ids[0]));
  const pieces = [...fp.db.values()].reduce((a, o) => a + o.clothTags.length, 0);
  assert.deepEqual([bulkTags.orders, bulkTags.labels, bulkTags.sent, bulkTags.via], [ids.length, pieces, pieces, 'html'], 'an order named twice prints once');
  assert.equal(sent.bills.length, 1 + ids.length);
  assert.ok(sent.tags.every(t => t.v === 1 && /^Piece \d+ of \d+$/.test(t.piece)));
  assert.deepEqual([...new Set(calls)], ['getOrderRaw'], 'reads only');
  assert.deepEqual(httpWrites(fp), [], 'no PATCH / POST reached the portal');
  assert.equal(snapshot(fp), before, 'status, version, balance and payments unchanged');
});

test('print only: bills go out in jobs of 20; failed reads and printer errors are reported, not thrown', async () => {
  const fp = Fake.create(), { api } = readOnlyApi(fp), jobs = [];
  const ids = [...fp.db.keys()];
  const many = Array.from({ length: 45 }, (_, i) => ids[i % ids.length]);
  const r = await Tags.printOnly({ api, printBills: async b => { jobs.push(b.length); return { via: 'raw' }; } }, 'bill', many);
  assert.deepEqual(jobs, [ids.length], 'duplicates dropped first');
  const big = { getOrderRaw: async id => ({ ...(await api.getOrderRaw(ids[0])), id }) };
  const r2 = await Tags.printOnly({ api: big, printBills: async b => { jobs.push(b.length); return { via: 'raw' }; } }, 'bill', Array.from({ length: 45 }, (_, i) => 'x' + i));
  assert.deepEqual(jobs.slice(1), [20, 20, 5]);
  assert.equal(r.sent + r2.sent, ids.length + 45);
  const missing = await Tags.printOnly({ api, printTags: async () => ({ via: 'queue', printer: 'Label_Q' }) }, 'tag', [ids[0], 'ord-nope']);
  assert.deepEqual([missing.orders, missing.failed.map(f => f.id), missing.via], [1, ['ord-nope'], 'queue']);
  const down = await Tags.printOnly({ api, printBills: async () => ({ via: null, error: { code: 'helper_not_connected', message: 'x' } }) }, 'bill', [ids[0]]);
  assert.deepEqual([down.sent, down.error.code], [0, 'helper_not_connected']);
  const none = await Tags.printOnly({ api: { getOrderRaw: async () => ({ id: 'n', clothTags: [] }) }, printTags: async () => { throw new Error('not called'); } }, 'tag', ['n']);
  assert.deepEqual([none.labels, none.sent, none.via], [0, 0, null]);
  await assert.rejects(Tags.printOnly({ api }, 'receipt', [ids[0]]), { code: 'bad_args' });
  await assert.rejects(Tags.printOnly({ api }, 'tag', []), { code: 'empty_plan' });
  await assert.rejects(Tags.printOnly({ api }, 'tag', Array.from({ length: 201 }, (_, i) => 'o' + i)), { code: 'too_many_orders' });
  assert.deepEqual(httpWrites(fp), []);
});

test('agent print --bill / --tag / both: reads only, text view, printers called once each', async () => {
  const fp = Fake.create(), { api } = readOnlyApi(fp), before = snapshot(fp), got = { bills: [], tags: [] };
  const ctx = { api, lock: { run: fn => fn() }, printBills: async b => { got.bills.push(b); return { via: 'raw', printer: 'R' }; }, printTags: async t => { got.tags.push(t); return { via: 'queue', printer: 'L' }; } };
  const text = await Agent.run(ctx, 'print', { orders: ['455'], kinds: ['tag'], textOnly: true });
  assert.equal(text.ok, true, JSON.stringify(text));
  assert.deepEqual([text.data.printed, text.data.bills, text.data.tags, text.data.receipt], [false, 0, 1, null]);
  assert.match(text.data.tagText, /#00455/);
  const both = await Agent.run(ctx, 'print', { orders: ['455', '00418'], kinds: ['bill', 'tag'] });
  assert.equal(both.ok, true, JSON.stringify(both));
  assert.deepEqual([both.data.printedVia, both.data.printer, both.data.tagPrintedVia, both.data.tagPrinter, both.data.bills, both.data.tags], ['raw', 'R', 'queue', 'L', 2, 2]);
  assert.deepEqual([got.bills.length, got.tags.length], [1, 1]);
  const def = await Agent.run(ctx, 'print', { orders: ['455'] });
  assert.deepEqual([def.data.kinds, def.data.tags, got.tags.length], [['bill'], 0, 1], 'bill is the default');
  const noTag = await Agent.run({ api }, 'print', { orders: ['455'], kinds: ['tag'] });
  assert.equal(noTag.error.code, 'print_unavailable');
  const bad = await Agent.run(ctx, 'print', { orders: ['455'], kinds: ['label'] });
  assert.equal(bad.error.code, 'bad_args');
  const failing = await Agent.run({ ...ctx, printTags: async () => ({ via: null, error: { code: 'tag_printer_not_configured', message: 'No label printer set' } }) }, 'print', { orders: ['455'], kinds: ['tag'] });
  assert.equal(failing.error.code, 'tag_printer_not_configured');
  assert.deepEqual(httpWrites(fp), []);
  assert.equal(snapshot(fp), before);
  const e = Agent.activityEntry('print', { orders: ['455'], kinds: ['tag'] }, both, 1);
  assert.deepEqual([e.kind, e.bill, e.tag], ['print', false, true]);
});

/* ---------- Helper: label printer queue (never a real printer) ---------- */
test('helper: tag printer is configurable; tags go out as a PDF through the driver (not raw)', async () => {
  const dir = fs.mkdtempSync(path.join(base, 'tp-')), tags = allTags();
  await assert.rejects(Print.printTags(tags, { dataDir: dir, env: {} }), { code: 'tag_printer_not_configured' });
  Print.writeConfig(dir, { printer: 'Receipt_Q' });
  await assert.rejects(Print.printTags(tags, { dataDir: dir, env: {} }), { code: 'tag_printer_not_configured' }, 'the receipt printer is never used for tags');
  const out = path.join(dir, 'tags.pdf');
  Print.writeConfig(dir, { tagPrinter: 'file:' + out });
  const r = await Print.printTags(tags, { dataDir: dir, env: {} });
  assert.deepEqual(r, { printer: 'file:' + out, jobs: ['file:' + out], labels: 11 });
  assert.ok(fs.readFileSync(out).equals(tagPdf(tags)));
  const lp = path.join(dir, 'fake-lp');
  fs.writeFileSync(lp, `#!/bin/sh\nprintf '%s\\n' "$@" > "${dir}/lp.args"\ncat > "${dir}/lp.stdin"\necho "request id is Label_Q-3 (1 file(s))"\n`, { mode: 0o700 });
  Print.writeConfig(dir, { tagPrinter: 'Label_Q' });
  const r2 = await Print.printTags(tags, { dataDir: dir, env: {}, lp });
  assert.deepEqual(r2, { printer: 'Label_Q', jobs: ['Label_Q-3'], labels: 11 });
  assert.deepEqual(fs.readFileSync(path.join(dir, 'lp.args'), 'utf8').trim().split('\n'), ['-d', 'Label_Q', '-o', 'media=Custom.55x55mm'], 'no -o raw');
  assert.ok(fs.readFileSync(path.join(dir, 'lp.stdin')).equals(tagPdf(tags)));
  assert.equal((await Print.printTags(tags, { dataDir: dir, env: { MCQ_TAG_PRINTER: 'Other_Q' }, lp })).printer, 'Other_Q');
  await assert.rejects(Print.printTags(tags, { dataDir: dir, env: { MCQ_TAG_PRINTER: 'x;rm' }, lp }), { code: 'bad_printer' });
  await assert.rejects(Print.printTags([{ v: 1 }], { dataDir: dir, env: {}, lp }), { code: 'bad_tag' });
  await assert.rejects(Print.printTags([], { dataDir: dir, env: {}, lp }), { code: 'bad_tag' });
  assert.deepEqual(Print.readConfig(dir), { printer: 'Receipt_Q', tagPrinter: 'Label_Q' });
});

test('helper: print-tags over native messaging gets a printed reply', async () => {
  const dataDir = fs.mkdtempSync(path.join(base, 'tn-')), out = path.join(dataDir, 'tags.pdf');
  Print.writeConfig(dataDir, { tagPrinter: 'file:' + out });
  const input = new PassThrough(), output = new PassThrough(), seen = [];
  output.on('data', Host.framer(m => seen.push(m), () => {}));
  const h = await Host.start({ input, output, dataDir, env: {} });
  try {
    input.write(Host.frame({ type: 'print-tags', id: 't1', tags: Tags.tagModels(CASES[0].order) }));
    input.write(Host.frame({ type: 'print-tags', id: 't2', tags: [] }));
    for (let i = 0; i < 100 && seen.filter(m => m.type === 'printed').length < 2; i++) await new Promise(r => setTimeout(r, 10));
    const [a, b] = seen.filter(m => m.type === 'printed');
    assert.deepEqual([a.id, a.ok, a.printer], ['t1', true, 'file:' + out]);
    assert.deepEqual([b.id, b.ok, b.error.code], ['t2', false, 'bad_tag']);
    assert.match(fs.readFileSync(out, 'latin1'), /\/Count 3 >>/);
  } finally { h.close(); }
});

/* ---------- CLI ---------- */
test('cli args: print --bill / --tag, config --tag-printer', () => {
  assert.deepEqual(parse(['print', '--order', '455']).args, { orders: ['455'], kinds: ['bill'], textOnly: false });
  assert.deepEqual(parse(['print', '--order', '455', '--tag']).args.kinds, ['tag']);
  assert.deepEqual(parse(['print', '--order', '455', '--tag', '--bill', '--text']).args, { orders: ['455'], kinds: ['bill', 'tag'], textOnly: true });
  assert.deepEqual(parse(['config', '--tag-printer', 'TVS_LP46']).args.set, { tagPrinter: 'TVS_LP46' });
  assert.deepEqual(parse(['config', '--tag-printer', 'none']).args.set, { tagPrinter: null });
  assert.equal(parse(['config', '--tag-printer', 'file:/x/tags.pdf']).args.set.tagPrinter, 'file:/x/tags.pdf');
  for (const bad of [['config', '--tag-printer', 'a b'], ['config', '--tag-printer', 'file:rel.pdf'], ['print', '--order', '455', '--label']]) assert.throws(() => parse(bad), /./, bad.join(' '));
});
