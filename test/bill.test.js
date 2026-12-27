'use strict';
/* Final bill: bold RAW ESC/POS, 48 columns. Synthetic data only.
 * The golden file pins every byte; regenerate deliberately with MCQ_UPDATE_GOLDEN=1 npm test and review the diff. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const Core = require('../extension/core.js');
const Print = require('../helper/print.js');
const Host = require('../helper/host.js');

const base = path.join(os.homedir(), '.cache', 'mcq-tests');
fs.mkdirSync(base, { recursive: true });
const GOLDEN = path.join(__dirname, 'fixtures', 'bill-golden.hex');

// Shaped like the portal's GET /orders/{id} (fields the bill uses), with the synthetic example of receipt spec v2
// (art_18f4e55e11f46044@v2): no Wt/Qty on the items, so they print '-' as on the store's photo.
const order = (over = {}) => ({
  id: 'ord-demo-1', version: 3, status: 'delivered', orderNumber: 'MC-00000', orderCode: 'MY-00000', challanNumber: '00000', orderType: 'walk_in',
  customerId: 'cust-demo', customerDisplayName: 'Sample Customer', customerPhone: '+919000000000',
  subtotalInPaise: 27000, totalInPaise: 27000, paidInPaise: 27000, balanceInPaise: 0,
  metadata: { deliveryPreference: 'store_delivery', garmentCount: 2 },
  createdAt: '2026-12-24T14:00:00.000Z',
  items: [
    { priceInPaise: 12000, lineTotalInPaise: 12000, serviceItem: { name: 'Coat (SI)', service: 'custom' } },
    { priceInPaise: 15000, lineTotalInPaise: 15000, serviceItem: { name: 'Hooded (DC)', service: 'custom' } },
  ],
  payments: [{ amountInPaise: 27000, method: 'upi', status: 'paid', paidAt: '2026-12-24T14:30:00.000Z' }],
  availableTransitions: [],
  ...over,
});
const NOW = '2026-12-24T14:31:00.000Z';               // 12/24/26, 8:01 PM IST
const CFG = { address: '1 Sample Road, Sample City' };
const model = (o = order()) => Core.billModel(o, { storeName: 'Sample Store City', method: 'upi', now: NOW });
const hex = b => Buffer.from(b).toString('hex').replace(/(.{64})/g, '$1\n').trim() + '\n';

test('bill: golden ESC/POS bytes for the synthetic bill', () => {
  const bytes = Core.escposBytes(Core.billLines(model(), CFG));
  if (process.env.MCQ_UPDATE_GOLDEN === '1') { fs.mkdirSync(path.dirname(GOLDEN), { recursive: true }); fs.writeFileSync(GOLDEN, hex(bytes)); }
  assert.equal(hex(bytes), fs.readFileSync(GOLDEN, 'utf8'), 'ESC/POS bytes changed; review, then MCQ_UPDATE_GOLDEN=1');
});

// The spec v2 synthetic example, line for line (blank lines 2 and 4 from its layout table included). The spec's
// Status line has 49 characters, one more than the printer's 48; LR() puts Bal at the right edge.
const SPEC_EXAMPLE = [
  '12/24/26, 8:01 PM               Receipt MC-00000',
  '',
  '                 mycleaners.in',
  '',
  '               Sample Store City',
  '           1 Sample Road, Sample City',
  '................................................',
  'Order: MY-00000                 Date: 24/12/2026',
  'Challan: 00000',
  '................................................',
  'Customer: SAMPLE CUSTOMER',
  'Mobile: 9000000000',
  'Delivery: Store Delivery',
  '................................................',
  'Item                Wt/Qty       Rate        Amt',
  '------------------------------------------------',
  'CUSTOM',
  'COAT (SI)                -     120.00     120.00',
  'HOODED (DC)              -     150.00     150.00',
  '------------------------------------------------',
  'Subtotal                                  270.00',
  '................................................',
  'Total (2 pcs)                         Rs. 270.00',
  'Paid                                      270.00',
  'Status: PAID (UPI)                 Bal: Rs. 0.00',
  '................................................',
  '       Thank you for choosing MyCleaners!',
  '           Terms and conditions apply',
];

// The portal stores a custom line as the generic "Custom Item" (or "Custom Home Cleaning", or any starch item) with the
// typed description in notes, and titles the line by that note; the bill must print the note, not "CUSTOM ITEM".
test('bill: custom, starch and custom home-cleaning lines print their typed description', () => {
  const m = model(order({ items: [
    { priceInPaise: 25000, lineTotalInPaise: 25000, notes: ' Blue silk curtains ', serviceItem: { name: 'Custom Item', service: 'custom' } },
    { priceInPaise: 5000, lineTotalInPaise: 5000, notes: 'Light starch', serviceItem: { name: 'Starch Saree', service: 'starch' } },
    { priceInPaise: 90000, lineTotalInPaise: 90000, notes: 'Sofa 3 seater', serviceItem: { name: 'Custom Home Cleaning', service: 'home_cleaning' } },
    { priceInPaise: 1000, lineTotalInPaise: 1000, notes: '', serviceItem: { name: 'Custom Item', service: 'custom' } },
    { priceInPaise: 2000, lineTotalInPaise: 2000, notes: 'fold only', serviceItem: { name: 'Shirt', service: 'laundry' } },
  ] }));
  assert.deepEqual(m.groups.map(g => [g.name, g.lines.map(l => l.name)]), [
    ['CUSTOM', ['BLUE SILK CURTAINS', 'CUSTOM ITEM']],
    ['STARCH', ['LIGHT STARCH']],
    ['HOME CLEANING', ['SOFA 3 SEATER']],
    ['LAUNDRY', ['SHIRT']],
  ]);
  const text = Core.billText(Core.billLines(m, CFG));
  assert.match(text, /^BLUE SILK CURTAINS\s+-\s+250\.00\s+250\.00$/m);
  assert.doesNotMatch(text, /^CUSTOM ITEM\s+-\s+250/m);
});

test('bill: text matches the spec v2 example line for line', () => {
  const lines = Core.billLines(model(), CFG);
  assert.deepEqual(Core.billText(lines).split('\n'), SPEC_EXAMPLE);
  for (const l of lines) assert.ok(l.t.length <= (l.h === 0x11 ? 24 : 48), `too wide: "${l.t}"`);
  assert.ok(!Core.billText(lines).includes('₹'), 'Rs., not the rupee sign (PC437)');
});

test('bill: styles follow the photo, with only the line items bold + double height', () => {
  const lines = Core.billLines(model(), CFG);
  const at = s => lines.find(l => l.t.trim() === s.trim()) || assert.fail(`missing line "${s}"`);
  const style = s => { const l = at(s); return { b: l.b, h: l.h, a: l.a, f: l.f, lb: l.lb || null }; };
  const N = { b: false, h: 0, a: 0, f: 0, lb: null };
  assert.deepEqual(style(SPEC_EXAMPLE[0]), N);
  assert.deepEqual(style('mycleaners.in'), { ...N, b: true, h: 0x11, a: 1 });
  assert.deepEqual(style('Sample Store City'), { ...N, b: true, h: 0x01, a: 1 });
  assert.deepEqual(style('1 Sample Road, Sample City'), { ...N, a: 1, f: 1 }, 'address in Font B');
  assert.deepEqual(style(SPEC_EXAMPLE[7]), { ...N, lb: [[0, 6], [32, 37]] }, 'bold labels Order: and Date:');
  assert.deepEqual(style('Challan: 00000'), { ...N, lb: [[0, 8]] });
  assert.deepEqual(style('Customer: SAMPLE CUSTOMER'), { ...N, lb: [[0, 9]] });
  assert.deepEqual(style('Mobile: 9000000000'), { ...N, lb: [[0, 7]] });
  assert.deepEqual(style('Delivery: Store Delivery'), { ...N, lb: [[0, 9]] });
  assert.deepEqual(style(SPEC_EXAMPLE[14]), { ...N, b: true }, 'item header bold');
  assert.deepEqual(style('CUSTOM'), { ...N, b: true });
  assert.deepEqual(style(SPEC_EXAMPLE[17]), { ...N, b: true, h: 0x01 }, 'line item bold + double height');
  assert.deepEqual(style(SPEC_EXAMPLE[18]), { ...N, b: true, h: 0x01 });
  assert.deepEqual(style(SPEC_EXAMPLE[20]), N, 'Subtotal normal');
  assert.deepEqual(style(SPEC_EXAMPLE[22]), { ...N, b: true, h: 0x01 }, 'Total bold, double height');
  assert.deepEqual(style(SPEC_EXAMPLE[23]), N, 'Paid normal');
  assert.deepEqual(style(SPEC_EXAMPLE[24]), { ...N, b: true }, 'Status + Bal bold, one line');
  assert.deepEqual(style('Thank you for choosing MyCleaners!'), { ...N, b: true, a: 1 });
  assert.deepEqual(style('Terms and conditions apply'), { ...N, a: 1, f: 1 }, 'terms in Font B');
  assert.ok(!lines.some(l => /^Balance/.test(l.t)), 'no separate Balance line');
});

test('bill: ESC/POS command bytes', () => {
  const b = Buffer.from(Core.escposBytes(Core.billLines(model(), CFG)));
  assert.deepEqual([...b.subarray(0, 8)], [0x1b, 0x40, 0x1b, 0x74, 0x00, 0x1d, 0x45, 0x01], 'init, PC437, extra density');
  assert.deepEqual([...b.subarray(-7)], [0x1b, 0x64, 0x05, 0x1d, 0x56, 0x42, 0x00], 'feed 5, partial cut');
  const has = (seq, what) => assert.ok(b.includes(Buffer.from(seq)), what);
  has([0x1b, 0x61, 0x01, 0x1d, 0x21, 0x11, 0x1b, 0x45, 0x01, ...Buffer.from('mycleaners.in\n')], 'brand: centre, 2W x 2H, bold');
  has([0x1b, 0x4d, 0x01, 0x1d, 0x21, 0x00, 0x1b, 0x45, 0x00, ...Buffer.from('1 Sample Road')], 'address: Font B, normal size, not bold');
  has([0x1b, 0x45, 0x01, ...Buffer.from('Order:'), 0x1b, 0x45, 0x00, ...Buffer.from(' MY-00000')], 'bold label, normal value');
  has([0x1d, 0x21, 0x01, ...Buffer.from('COAT (SI)  ')], 'item rows: double height (bold already on from CUSTOM)');
  has([0x1d, 0x21, 0x00, 0x1b, 0x45, 0x00, ...Buffer.from('-'.repeat(48) + '\n')], 'after the items: normal size, bold off');
  has([0x1b, 0x4d, 0x01, 0x1b, 0x45, 0x00, ...Buffer.from('Terms and conditions apply\n')], 'terms: Font B, not bold');
  // Only printable ASCII between commands: every byte is either a command byte sequence or 0x0a / 0x20..0x7e.
  const text = Buffer.from(Core.billText(Core.billLines(model(), CFG)) + '\n');
  assert.ok([...text].every(c => c === 0x0a || (c >= 0x20 && c <= 0x7e)));
});

test('bill: long names wrap inside the 20-column item field; status follows the balance', () => {
  const long = order({
    items: [{ quantity: 2, priceInPaise: 99999, lineTotalInPaise: 199998, serviceItem: { name: 'Extra long embroidered wedding lehenga with dupatta', service: 'dry_clean' } },
      { quantity: 1.5, priceInPaise: 8000, lineTotalInPaise: 12000, serviceItem: { name: 'Supercalifragilisticexpialidocious', service: 'wash_iron' } }],
    subtotalInPaise: 211998, totalInPaise: 211998, paidInPaise: 50000, balanceInPaise: 161998,
    customerDisplayName: 'Ünïcödé नाम Customer with a very very long name indeed', payments: [] });
  const lines = Core.billLines(Core.billModel(long, { method: 'cash', now: NOW }));
  for (const l of lines) assert.ok(l.t.length <= (l.h === 0x11 ? 24 : 48) && /^[\x20-\x7e]*$/.test(l.t), `bad line "${l.t}"`);
  const t = lines.map(l => l.t);
  assert.ok(t.includes('EXTRA LONG          ' + '2'.padStart(6) + '999.99'.padStart(11) + '1999.98'.padStart(11)));
  assert.ok(t.includes('EMBROIDERED WEDDING'));
  assert.ok(t.includes('LEHENGA WITH DUPATTA'));
  assert.ok(t.includes('SUPERCALIFRAGILISTIC' + '1.5'.padStart(6) + '80.00'.padStart(11) + '120.00'.padStart(11)));
  assert.ok(t.includes('EXPIALIDOCIOUS'));
  assert.ok(t.includes('DRY CLEAN') && t.includes('WASH IRON'));
  assert.ok(t.includes('Status: PARTLY PAID (Cash)' + 'Bal: Rs. 1619.98'.padStart(48 - 26)));
  assert.ok(t.some(l => l.startsWith('Customer: UNICODE ??? CUSTOMER')));
  const unpaid = Core.billLines(Core.billModel(order({ paidInPaise: 0, balanceInPaise: 27000, payments: [] }), { now: NOW })).map(l => l.t);
  assert.ok(unpaid.includes('Status: UNPAID' + 'Bal: Rs. 270.00'.padStart(48 - 14)), 'a Ready bill shows what is due');
  // The method is dropped when Status (method) and Bal would not fit on one line.
  const big = Core.billLines(Core.billModel(order({ totalInPaise: 9999999999999, subtotalInPaise: 9999999999999, paidInPaise: 100, balanceInPaise: 9999999999899 }), { method: 'upi', now: NOW })).map(l => l.t);
  assert.ok(big.includes('Status: PARTLY PAID' + 'Bal: Rs. 99999999998.99'.padStart(48 - 19)));
  assert.deepEqual(Core.wrapName('A'.repeat(70)), ['A'.repeat(20), 'A'.repeat(20), 'A'.repeat(20)], 'at most 3 rows');
});

test('finalBills: paid orders and orders set to Ready to pick up or Delivered, read fresh after Apply', async () => {
  const fresh = order({ paidInPaise: 0, balanceInPaise: 27000, payments: [] });
  const api = { getOrderRaw: async id => ({ ...(id === 'paid' ? order({ payments: [] }) : fresh), id, orderNumber: 'R-' + id }) };
  const it = (id, toStatus) => ({ id, toStatus });
  const plan = { method: 'upi', items: [it('paid', null), it('payfail', null), it('ready', 'ready_for_delivery'), it('deliv', 'delivered'), it('readyfail', 'ready_for_delivery'), it('none', null)] };
  const results = [{ id: 'paid', pay: 'ok', status: 'none' }, { id: 'payfail', pay: 'error', status: 'none' }, { id: 'ready', pay: 'none', status: 'ok' },
    { id: 'deliv', pay: 'none', status: 'ok' }, { id: 'readyfail', pay: 'none', status: 'error' }, { id: 'none', pay: 'none', status: 'none' }];
  assert.deepEqual([...Core.billIds(plan, results)], ['paid', 'ready', 'deliv']);
  const bills = await Core.finalBills(api, plan, results, { storeName: 'Demo Store', now: NOW });
  assert.deepEqual(bills.map(b => b.receiptNo), ['R-paid', 'R-ready', 'R-deliv']);
  assert.deepEqual(bills.map(b => b.method), ['upi', null, null], 'method only for the order paid now');
  assert.equal(bills[0].storeName, 'Demo Store');
  assert.equal(JSON.stringify(JSON.parse(JSON.stringify(bills[0]))), JSON.stringify(bills[0]), 'plain JSON (crosses native messaging)');
});

/* ---------- Helper RAW printing (never a real printer: a file target and a fake lp) ---------- */
test('helper: printer is configurable, bills go out RAW, nothing configured is a clear error', async () => {
  const dir = fs.mkdtempSync(path.join(base, 'p-'));
  await assert.rejects(Print.printBills([model()], { dataDir: dir, env: {} }), { code: 'printer_not_configured' });

  const out = path.join(dir, 'bill.bin');
  Print.writeConfig(dir, { printer: 'file:' + out, address: CFG.address });
  assert.equal(fs.statSync(Print.configFile(dir)).mode & 0o777, 0o600);
  const r = await Print.printBills([model()], { dataDir: dir, env: {} });
  assert.equal(r.printer, 'file:' + out);
  assert.equal(hex(fs.readFileSync(out)), fs.readFileSync(GOLDEN, 'utf8'), 'dry run file holds exactly the golden bytes');

  // A stand-in for CUPS lp that records its argv and stdin, to check the exact RAW invocation.
  const lp = path.join(dir, 'fake-lp');
  fs.writeFileSync(lp, `#!/bin/sh\nprintf '%s\\n' "$@" > "${dir}/lp.args"\ncat > "${dir}/lp.stdin"\necho "request id is Demo_Queue-7 (1 file(s))"\n`, { mode: 0o700 });
  Print.writeConfig(dir, { printer: 'Demo_Queue' });
  const r2 = await Print.printBills([model(), model()], { dataDir: dir, env: {}, lp });
  assert.deepEqual(r2, { printer: 'Demo_Queue', jobs: ['Demo_Queue-7', 'Demo_Queue-7'] });
  assert.deepEqual(fs.readFileSync(path.join(dir, 'lp.args'), 'utf8').trim().split('\n'), ['-d', 'Demo_Queue', '-o', 'raw']);
  assert.equal(hex(fs.readFileSync(path.join(dir, 'lp.stdin'))), fs.readFileSync(GOLDEN, 'utf8'));
  const r3 = await Print.printBills([model()], { dataDir: dir, env: { MCQ_PRINTER: 'Other_Queue' }, lp });
  assert.equal(r3.printer, 'Other_Queue', 'MCQ_PRINTER overrides the config');

  const failing = path.join(dir, 'fail-lp');
  fs.writeFileSync(failing, '#!/bin/sh\ncat >/dev/null\necho "lp: The printer or class does not exist." >&2\nexit 1\n', { mode: 0o700 });
  await assert.rejects(Print.printBills([model()], { dataDir: dir, env: {}, lp: failing }), { code: 'print_failed', message: /does not exist/ });
  await assert.rejects(Print.printBills([model()], { dataDir: dir, env: { MCQ_PRINTER: 'bad name; rm -rf' }, lp }), { code: 'bad_printer' });
  await assert.rejects(Print.printBills([{ v: 1, groups: 'x' }], { dataDir: dir, env: {}, lp }), { code: 'bad_bill' });
  Print.writeConfig(dir, { printer: null });
  assert.equal(Print.readConfig(dir).printer, undefined);
  assert.throws(() => Print.writeConfig(dir, { secret: 'x' }), /unknown setting/);
});

test('helper: print request over native messaging gets a printed reply', async () => {
  const dataDir = fs.mkdtempSync(path.join(base, 'pn-'));
  const out = path.join(dataDir, 'bill.bin');
  Print.writeConfig(dataDir, { printer: 'file:' + out });
  const input = new PassThrough(), output = new PassThrough(), seen = [];
  output.on('data', Host.framer(m => seen.push(m), () => {}));
  const h = await Host.start({ input, output, dataDir, env: {} });
  try {
    input.write(Host.frame({ type: 'print', id: 'p1', bills: [model()] }));
    input.write(Host.frame({ type: 'print', id: 'p2', bills: [] }));
    for (let i = 0; i < 100 && seen.filter(m => m.type === 'printed').length < 2; i++) await new Promise(r => setTimeout(r, 10));
    const [a, b] = seen.filter(m => m.type === 'printed');
    assert.deepEqual([a.id, a.ok, a.printer], ['p1', true, 'file:' + out]);
    assert.deepEqual([b.id, b.ok, b.error.code], ['p2', false, 'bad_bill']);
    assert.ok(fs.readFileSync(out).length > 500);
  } finally { h.close(); }
});
