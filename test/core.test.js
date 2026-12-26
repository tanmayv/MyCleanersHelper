'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Core = require('../extension/core.js');
const Fake = require('./fakeportal.js');

async function openOrders() {
  const fp = Fake.create();
  return [...fp.db.values()].map(o => Core.normOrder({ ...o, availableTransitions: Fake.TRANSITIONS[o.status] })).filter(Core.isOpen);
}

test('normOrder rejects unexpected shapes', () => {
  assert.throws(() => Core.normOrder(null), { code: 'bad_response' });
  assert.throws(() => Core.normOrder({ id: 'x', status: 'processing', version: 1, totalInPaise: '100', balanceInPaise: 0 }), { code: 'bad_response' });
  assert.throws(() => Core.normOrder({ id: 'x', status: 'processing', version: 1, totalInPaise: 100.5, balanceInPaise: 0 }), { code: 'bad_response' });
  const o = Core.normOrder({ id: 'x', status: 'processing', version: 3, totalInPaise: 100, balanceInPaise: -5, orderCode: 'DEMO01-1', customerPhone: '+919826012345', customerId: 'c' });
  assert.equal(o.balPaise, 0);
  assert.equal(Core.phoneShow(o.phone), '98260 12345');
});

test('lookup: challan with or without zeros, order code, phone prefix', async () => {
  const orders = await openOrders();
  const b = orders.find(o => o.challan === '00455');
  assert.deepEqual(Core.lookup(orders, '455'), { kind: 'order', custId: b.custId, orderId: b.id, orderIds: [b.id] });
  assert.equal(Core.lookup(orders, '00455').orderId, b.id);
  assert.equal(Core.lookup(orders, ' 4 5 5 ').orderId, b.id);
  assert.equal(Core.lookup(orders, b.code.toLowerCase()).orderId, b.id);
  assert.deepEqual(Core.lookup(orders, '98270'), { kind: 'customer', custId: b.custId });
  assert.deepEqual(Core.lookup(orders, '+919827067890'), { kind: 'customer', custId: b.custId });
  assert.equal(Core.lookup(orders, '9827'), null, 'phone needs 5+ digits');
  assert.equal(Core.lookup(orders, '00000'), null);
  assert.equal(Core.lookup(orders, ''), null);
  assert.equal(Core.lookup(orders, '0'), null, 'zero is not challan 0000');
  assert.equal(Core.lookup(orders, '<b>x</b>'), null);
});

test('lookup: a challan shared by two customers asks to pick; delivered orders are not matched', async () => {
  const orders = await openOrders();
  const r = Core.lookup(orders, '412');
  assert.equal(r.kind, 'many');
  assert.equal(r.orders.length, 2);
  assert.equal(Core.lookup(orders, '300'), null, 'challan 00300 is delivered, so not open');
  const many = Core.lookup(orders, '98260');   // A (98260 12345) and E (98260 99999)
  assert.equal(many.kind, 'many');
  assert.deepEqual(new Set(many.orders.map(o => o.name)).size, 2);
});

test('filterOrders: substring of code, challan, name; phone from 3 digits; newest first', async () => {
  const orders = await openOrders();
  assert.equal(Core.filterOrders(orders, '').length, orders.length);
  const all = Core.filterOrders(orders, '');
  for (let i = 1; i < all.length; i++) assert.ok(all[i - 1].createdAt >= all[i].createdAt);
  assert.ok(Core.filterOrders(orders, 'customer b').every(o => o.name === 'Sample Customer B'));
  assert.equal(Core.filterOrders(orders, '45').some(o => o.challan === '00455'), true);
  assert.equal(Core.filterOrders(orders, '67890').length, 1);
  assert.equal(Core.filterOrders(orders, 'xyz').length, 0);
});

test('clampPaise: 0..balance, 2 decimals, junk is 0', () => {
  const bal = 12000;
  const cases = [['0', 0], ['1', 100], ['100', 10000], ['119.999', 12000], ['120', 12000], ['121', 12000], ['1e9', 12000], ['-5', 0], ['abc', 0], ['', 0],
    ['0.005', 1], ['1.005', 100], ['  60 ', 6000], ['NaN', 0], ['Infinity', 12000], ['1,05', 10500], ['99.5', 9950]];   // Indian digit grouping commas are ignored
  for (const [raw, want] of cases) assert.equal(Core.clampPaise(raw, bal), want, `clamp(${JSON.stringify(raw)})`);
  assert.equal(Core.clampPaise('50', 0), 0);
});

test('parseRupeesStrict accepts only plain rupee amounts', () => {
  assert.equal(Core.parseRupeesStrict('250'), 25000);
  assert.equal(Core.parseRupeesStrict('99.5'), 9950);
  assert.equal(Core.parseRupeesStrict('0.01'), 1);
  for (const bad of ['-1', '1.005', 'abc', '1e3', '', ' ', '1,000']) assert.throws(() => Core.parseRupeesStrict(bad), { code: 'bad_amount' }, bad);
});

test('defaults and canTarget follow the portal transitions', async () => {
  const orders = await openOrders(), by = c => orders.find(o => o.challan === c && o.name.includes(c === '00412' ? 'A' : ''));
  const ready = by('00455'), proc = by('00431'), pend = by('00440');
  assert.deepEqual(Core.defaults(ready), { to: 'deliv', amt: 41000, pay: 'upi' });
  assert.deepEqual(Core.defaults(proc), { to: 'ready', amt: 0, pay: 'unpaid' });
  assert.equal(Core.canTarget(proc, 'deliv'), true, 'processing -> delivered walks through ready');
  assert.deepEqual(Core.defaults(pend), { to: 'ready', amt: 0, pay: 'unpaid' });
  assert.equal(Core.canTarget(ready, 'ready'), true, 'keeping Ready for Delivery is allowed');
  const ofd = orders.find(o => o.status === 'out_for_delivery');
  assert.equal(Core.canTarget(ofd, 'ready'), false, 'no walking backwards');
  assert.equal(Core.canTarget(ofd, 'deliv'), true);
});

test('statusPath walks only forward, starting with a step the portal lists now', () => {
  const o = (status, transitions) => ({ status, transitions });
  const picked = o('picked_up', ['pickup_scheduled', 'processing', 'cancelled']);
  assert.deepEqual(Core.statusPath(picked, 'ready_for_delivery'), ['processing', 'ready_for_delivery']);
  assert.deepEqual(Core.statusPath(picked, 'delivered'), ['processing', 'ready_for_delivery', 'delivered']);
  assert.deepEqual(Core.statusPath(o('processing', ['ready_for_delivery', 'cancelled']), 'delivered'), ['ready_for_delivery', 'delivered']);
  assert.deepEqual(Core.statusPath(o('ready_for_delivery', ['processing', 'out_for_delivery', 'delivered', 'cancelled']), 'delivered'), ['delivered']);
  assert.deepEqual(Core.statusPath(o('ready_for_delivery', []), 'ready_for_delivery'), []);
  assert.equal(Core.statusPath(o('pickup_scheduled', ['picked_up', 'cancelled']), 'delivered'), null, 'first step must be allowed now');
  assert.equal(Core.statusPath(o('out_for_delivery', ['delivered', 'cancelled']), 'ready_for_delivery'), null);
  assert.equal(Core.statusPath(o('delivered', []), 'ready_for_delivery'), null);
});

test('buildPlan freezes a valid plan and rejects unsafe ones', async () => {
  const orders = await openOrders();
  const a = Core.customers(orders).find(c => c.name === 'Sample Customer A');
  const [o412, o418, o431] = ['00412', '00418', '00431'].map(c => a.orders.find(o => o.challan === c));
  const plan = Core.buildPlan({ customer: a, method: 'upi', print: true, items: [
    { order: o412, to: 'deliv', amt: 54000 }, { order: o418, to: 'ready', amt: 5000 }, { order: o431, to: 'ready', amt: 0 }] });
  assert.equal(plan.collectPaise, 59000);
  assert.equal(plan.method, 'upi');
  assert.deepEqual(plan.items.map(i => [i.code, i.toStatus, i.amountPaise]), [[o412.code, 'delivered', 54000], [o418.code, null, 5000], [o431.code, 'ready_for_delivery', 0]]);
  assert.ok(Object.isFrozen(plan) && Object.isFrozen(plan.items) && Object.isFrozen(plan.items[0]));
  assert.throws(() => { plan.items[0].amountPaise = 1; });

  const bad = (items, method = 'cash') => () => Core.buildPlan({ customer: a, items, method });
  assert.throws(bad([{ order: o418, to: null, amt: 12001 }]), { code: 'amount_exceeds_balance' });
  assert.throws(bad([{ order: o418, to: null, amt: -1 }]), { code: 'bad_amount' });
  assert.throws(bad([{ order: o418, to: null, amt: 1.5 }]), { code: 'bad_amount' });
  assert.throws(bad([{ order: { ...o431, status: 'out_for_delivery', transitions: ['delivered', 'cancelled'] }, to: 'ready', amt: 0 }]), { code: 'transition_not_allowed' });
  const walk = Core.buildPlan({ customer: a, items: [{ order: o431, to: 'deliv', amt: 0 }] });
  assert.deepEqual(walk.items[0].steps, ['ready_for_delivery', 'delivered']);
  assert.throws(bad([{ order: o418, to: null, amt: 100 }], 'card'), { code: 'bad_method' });
  assert.throws(bad([{ order: o418, to: null, amt: 100 }], null), { code: 'bad_method' });
  assert.throws(bad([{ order: o418, to: 'ready', amt: 0 }]), { code: 'empty_plan' }, 'nothing changes');
  assert.throws(bad([{ order: o412, to: 'deliv', amt: 0 }, { order: o412, to: 'deliv', amt: 0 }]), { code: 'duplicate_order' });
  const other = orders.find(o => o.challan === '00455');
  assert.throws(bad([{ order: o412, to: 'deliv', amt: 0 }, { order: other, to: 'deliv', amt: 0 }]), { code: 'orders_span_customers' });
  const statusOnly = Core.buildPlan({ customer: a, items: [{ order: o412, to: 'deliv', amt: 0 }], method: 'upi' });
  assert.equal(statusOnly.method, null, 'no payment, no method');
});

test('per-challan methods (rev 11): each item keeps its own; plan says mixed; receipt lists them', async () => {
  const orders = await openOrders();
  const a = Core.customers(orders).find(c => c.name === 'Sample Customer A');
  const [o412, o418, o431] = ['00412', '00418', '00431'].map(c => a.orders.find(o => o.challan === c));
  const plan = Core.buildPlan({ customer: a, items: [
    { order: o412, to: 'deliv', amt: 54000, method: 'upi' }, { order: o418, to: null, amt: 5000, method: 'cash' }, { order: o431, to: 'ready', amt: 0, method: 'upi' }] });
  assert.deepEqual(plan.items.map(i => i.method), ['upi', 'cash', null], 'no payment, no method');
  assert.equal(plan.method, 'mixed');
  assert.deepEqual([...plan.methods], ['upi', 'cash']);
  assert.equal(Core.methodsLabel(plan.methods), 'UPI + Cash');
  assert.equal(Core.methodsLabel(['cash', 'cash']), 'Cash');
  assert.throws(() => Core.buildPlan({ customer: a, items: [{ order: o418, to: null, amt: 100, method: 'card' }], method: 'upi' }), { code: 'bad_method' }, 'item method wins over the default');
  const dflt = Core.buildPlan({ customer: a, method: 'cash', items: [{ order: o418, to: null, amt: 100 }] });
  assert.equal(dflt.items[0].method, 'cash', 'CLI: one --method for every order');
  assert.equal(dflt.method, 'cash');

  const r = Core.receiptLines(plan, plan.items.map(i => ({ id: i.id, pay: i.amountPaise ? 'ok' : 'none' })), { now: new Date('2026-12-27T06:30:00Z') });
  assert.match(r.text, new RegExp(`${o412.code} \\(UPI\\)`));
  assert.match(r.text, new RegExp(`${o418.code} \\(Cash\\)`));
  assert.match(r.text, /PAID \(UPI \+ Cash\)\s+₹590\.00/);

  // The executor posts each order's own method.
  const posted = [];
  const api = { getOrder: async id => ({ ...a.orders.find(o => o.id === id), status: 'ready_for_delivery', transitions: ['delivered'] }),
    patchStatus: async () => ({}), postPayment: async (id, body) => { posted.push([id, body.method]); } };
  const cashOnly = Core.buildPlan({ customer: a, items: [{ order: o412, to: null, amt: 100, method: 'cash' }, { order: o418, to: null, amt: 100, method: 'upi' }] });
  await Core.executePlan(cashOnly, api);
  assert.deepEqual(posted, [[o412.id, 'cash'], [o418.id, 'upi']]);
});

test('defaults + syncPay keep the Unpaid | Cash | UPI tracker and the amount in step (rev 11)', () => {
  const o = (status, bal, transitions) => ({ status, balPaise: bal, transitions });
  assert.deepEqual(Core.defaults(o('ready_for_delivery', 41000, ['delivered'])), { to: 'deliv', amt: 41000, pay: 'upi' }, 'Delivered: UPI, full balance');
  assert.deepEqual(Core.defaults(o('processing', 41000, ['ready_for_delivery'])), { to: 'ready', amt: 0, pay: 'unpaid' }, 'Ready: Unpaid');
  assert.deepEqual(Core.defaults(o('ready_for_delivery', 0, ['delivered'])), { to: 'deliv', amt: 0, pay: 'unpaid' }, 'nothing due');
  const x = o('processing', 41000, []);
  assert.deepEqual(Core.syncPay(x, { pay: 'upi', amt: 20000 }, 'pay'), { pay: 'upi', amt: 20000 });
  assert.deepEqual(Core.syncPay(x, { pay: 'unpaid', amt: 20000 }, 'pay'), { pay: 'unpaid', amt: 0 }, 'Unpaid locks 0');
  assert.deepEqual(Core.syncPay(x, { pay: 'cash', amt: 0 }, 'pay'), { pay: 'cash', amt: 41000 }, 'Cash from Unpaid: full balance');
  assert.deepEqual(Core.syncPay(x, { pay: 'cash', amt: 0 }, 'amt'), { pay: 'unpaid', amt: 0 }, 'typing 0 -> Unpaid');
  assert.deepEqual(Core.syncPay(x, { pay: 'unpaid', amt: 5000 }, 'amt'), { pay: 'upi', amt: 5000 }, 'typing an amount while Unpaid -> UPI');
  assert.deepEqual(Core.syncPay(x, { pay: 'cash', amt: 5000 }, 'amt'), { pay: 'cash', amt: 5000 }, 'Cash stays Cash');
  assert.deepEqual(Core.syncPay(x, { pay: 'cash', amt: 99999999 }, 'amt'), { pay: 'cash', amt: 41000 }, 'clamped to the balance');
  assert.deepEqual(Core.syncPay(o('processing', 0, []), { pay: 'upi', amt: 0 }, 'pay'), { pay: 'unpaid', amt: 0 }, 'nothing due: Unpaid');
});

test('idemKey is per order + amount + confirmed balance', () => {
  const k = Core.idemKey({ id: 'ord-1', amountPaise: 500, balPaise: 1200 });
  assert.equal(k, 'mcq-ord-1-500-1200');
  assert.notEqual(k, Core.idemKey({ id: 'ord-1', amountPaise: 500, balPaise: 700 }));
  assert.notEqual(k, Core.idemKey({ id: 'ord-2', amountPaise: 500, balPaise: 1200 }));
});

test('receiptLines: 80 mm layout, paid rows only, balance due over every touched order', () => {
  const plan = { name: 'Sample Customer A', phone: '+919826012345', method: 'cash', items: [
    { id: '1', code: 'DEMO01-00412', items: '2 Shirt (Wash & Iron)', amountPaise: 54000, balPaise: 54000 },
    { id: '2', code: 'DEMO01-00418', items: '1 Saree (Dry Clean)', amountPaise: 5000, balPaise: 12000 },
    { id: '3', code: 'DEMO01-00431', items: '1 Blanket', amountPaise: 0, balPaise: 26000 }] };
  const now = new Date('2026-12-26T12:30:00Z');
  const r = Core.receiptLines(plan, [{ id: '1', pay: 'ok' }, { id: '2', pay: 'error' }, { id: '3', pay: 'none' }], { now, storeName: 'Demo Store', storeCode: 'DEMO01' });
  const lines = r.text.split('\n');
  assert.ok(lines.every(l => [...l].length <= 36), 'fits 36 columns');
  assert.equal(lines[0].trim(), 'DEMO STORE (DEMO01)');
  assert.equal(lines[1].trim(), 'PAYMENT RECEIPT');
  assert.match(lines[3], /^26 Dec 2026, 6:00 pm$/i, 'IST time');
  assert.equal(lines[5], 'Phone:    98260 12345');
  const paidLine = lines.find(l => l.startsWith('DEMO01-00412'));
  assert.match(paidLine, /^DEMO01-00412 \(Cash\)\s+₹540\.00$/, 'each paid row names its method (rev 11)');
  assert.equal([...paidLine].length, 36, 'amount right-aligned to the edge');
  assert.ok(!r.text.includes('DEMO01-00418'), 'failed payment not on receipt');
  assert.match(r.text, /PAID \(Cash\)\s+₹540\.00/);
  assert.match(r.text, /Balance due\s+₹380\.00/);   // 0 + 120 + 260
  assert.equal(r.paidPaise, 54000);
  assert.equal(r.paidCount, 1);
});

test('orderAge buckets the portal created time; amber (old) from 1 day', () => {
  const I18N = require('../extension/i18n.js');
  const now = Date.parse('2026-12-27T12:00:00.000Z'), at = ms => new Date(now - ms).toISOString();
  const age = ms => Core.orderAge(at(ms), now);
  assert.deepEqual(age(20e3), { unit: 'now', n: 0, old: false });
  assert.deepEqual(age(-5 * 60e3), { unit: 'now', n: 0, old: false });   // clock skew: never negative
  assert.deepEqual(age(25 * 60e3), { unit: 'min', n: 25, old: false });
  assert.deepEqual(age(60 * 60e3), { unit: 'hr', n: 1, old: false });
  assert.deepEqual(age(86400e3 - 1), { unit: 'hr', n: 23, old: false });
  assert.deepEqual(age(86400e3), { unit: 'day', n: 1, old: true });
  assert.deepEqual(age(3 * 86400e3 + 5e6), { unit: 'day', n: 3, old: true });
  assert.equal(Core.orderAge('', now), null);
  assert.equal(Core.orderAge('not a date', now), null);
  const en = I18N.en.age, hi = I18N.hi.age;
  assert.equal(en(age(20e3)), 'just now');
  assert.equal(en(age(25 * 60e3)), '25 min ago');
  assert.equal(en(age(3600e3)), '1 hr ago');
  assert.equal(en(age(86400e3)), '1 day ago');
  assert.equal(en(age(2 * 86400e3)), '2 days ago');
  assert.equal(hi(age(3600e3)), '1 घंटे पहले');
  assert.equal(hi(age(2 * 86400e3)), '2 दिन पहले');
  assert.equal(en(null), '');
});

test('challanShow drops leading zeros for display only; search matches with or without them (rev 15)', async () => {
  assert.equal(Core.challanShow('00455'), '455');
  assert.equal(Core.challanShow('000451'), '451');
  assert.equal(Core.challanShow('455'), '455');
  assert.equal(Core.challanShow('000'), '0');
  assert.equal(Core.challanShow(''), '');
  assert.equal(Core.challanShow('A-007'), 'A-007', 'non-numeric challans are shown as they are');
  const orders = await openOrders(), o455 = orders.find(o => o.challan === '00455');
  assert.equal(o455.challan, '00455', 'the normalized order keeps the portal value');
  for (const q of ['455', '00455', '0455']) assert.equal(Core.lookup(orders, q).orderId, o455.id, q);
  assert.ok(Core.filterOrders(orders, '455').some(o => o.id === o455.id));
  const plan = Core.buildPlan({ customer: Core.customers(orders).find(c => c.custId === o455.custId), method: 'upi', items: [{ order: o455, to: null, amt: 100 }] });
  assert.equal(plan.items[0].challan, '00455', 'plans (mcq JSON) keep the raw challan');
  assert.ok(!Core.idemKey(plan.items[0]).includes('455-'), 'Idempotency-Key is per order id, not the challan');
});
