'use strict';
/* New orders with express, discount, payment now and home delivery (mcq new-order / import-orders), checked against the
 * portal's own New Order formula and request body. Sample data only. */
const test = require('node:test');
const assert = require('node:assert/strict');
const Orders = require('../extension/orders.js');
const Agent = require('../extension/agent.js');
const Input = require('../cli/orders-input.js');
const { parse, UsageError } = require('../cli/args.js');

const NOW = new Date('2026-12-26T10:00:00Z');             // 15:30 in India
const PRICELIST = [
  { id: 'pl-shirt-si', service: 'steam_ironing', category: 'Men', name: 'Shirt', pricingType: 'fixed', unit: 'item', priceInPaise: 1500 },
  { id: 'pl-shirt-dc', service: 'dry_cleaning', category: 'Men', name: 'Shirt', pricingType: 'fixed', unit: 'item', priceInPaise: 9900 },
  { id: 'pl-wf', service: 'laundry', category: 'Laundry', name: 'Wash & Fold', pricingType: 'variable', unit: 'kg', priceInPaise: 8900 },
];
const CAT = Orders.catalog(PRICELIST);
const row = o => ({ challan: '1301', name: 'Test Person', phone: '9800000001', items: [{ item: 'dry_cleaning/men/shirt', qty: 3 }], ...o });
const check1 = (o, gstMode) => Orders.applyPortal(Orders.checkRows([row(o)], CAT, { now: NOW, gstMode }), { existing: {}, customers: {} })[0];
const codes = r => r.errors.map(e => e.code);

// The portal's totals function, copied from its New Order bundle (app/store/new-order/page-4211c543cfb04e39.js, Dec 2026)
// with only the names made readable, plus its roundToNearestRupee (chunk 7479). mcq's bill() must agree with it.
const portalRound = e => (!Number.isFinite(e) || e <= 0 ? 0 : 100 * Math.round(e / 100));
function portalTotals({ subtotalInPaise: r, discountPercent: a, expressEnabled: l, expressPercent: n, paymentMode: i, paidNowRupees: o, gstMode: d }) {
  let t, s; const c = Number(a || 0), u = Number.isFinite(c) ? Math.min(100, Math.max(0, c)) : 0, m = Math.round(r * u / 100), p = Math.max(0, r - m),
    x = Number(n || 0), h = l && Number.isFinite(x) ? Math.max(0, x) : 0, b = Math.round(p * h / 100), y = p + b;
  switch (d) { case 'no_gst': t = 0; s = y; break; case 'inclusive': t = Math.round(18 * y / 118); s = y; break; default: t = Math.round(18 * y / 100); s = y + t; }
  const N = portalRound(s), j = i === 'paid_full' ? N : i === 'partial' ? Math.max(0, Math.round(100 * Number(o || 0))) : 0;
  return { discountInPaise: m, expressFeeInPaise: b, taxableAmountInPaise: y, totalGstInPaise: t, totalInPaise: N, paidNowInPaise: Math.min(N, j), balanceInPaise: Math.max(0, N - j) };
}

test('bill(): same numbers as the portal formula (fuzzed over subtotals, percents, GST modes, payment modes)', () => {
  let s = 7; const rnd = n => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s % n; };
  for (let k = 0; k < 4000; k++) {
    const sub = rnd(500000) + 1, d = rnd(1001) / 10, e = rnd(1001) / 10, express = rnd(2) === 1, gst = ['no_gst', 'inclusive', 'exclusive'][rnd(3)];
    const pay = ['pay_later', 'paid_full', 'partial'][rnd(3)], paidNow = rnd(600000);
    const mine = Orders.bill(sub, { discountPercent: d, express, expressPercent: e, gstMode: gst, payMode: pay, paidNowPaise: paidNow });
    const theirs = portalTotals({ subtotalInPaise: sub, discountPercent: d, expressEnabled: express, expressPercent: e, paymentMode: pay, paidNowRupees: paidNow / 100, gstMode: gst });
    assert.deepEqual([mine.discountPaise, mine.expressFeePaise, mine.taxablePaise, mine.gstPaise, mine.totalPaise, mine.paidNowPaise, mine.balancePaise],
      [theirs.discountInPaise, theirs.expressFeeInPaise, theirs.taxableAmountInPaise, theirs.totalGstInPaise, theirs.totalInPaise, theirs.paidNowInPaise, theirs.balanceInPaise], JSON.stringify({ sub, d, e, express, gst, pay }));
  }
});

test('final_total / discount_amount: the portal total comes out exactly, in every GST mode, or the row is refused with the nearest totals', () => {
  for (const gst of ['no_gst', 'inclusive', 'exclusive']) {
    for (const [items, target] of [[[{ item: 'dry_cleaning/men/shirt', qty: 3 }], 250], [[{ item: 'dry_cleaning/men/shirt', qty: 1 }], 90], [[{ item: 'laundry/laundry/wash-and-fold', kg: 3.7, pieces: 20 }], 300]]) {
      const r = check1({ items, final_total: String(target) }, gst);
      assert.deepEqual(codes(r), [], `${gst} ${target}`);
      assert.equal(r.bill.totalPaise, target * 100, `${gst}: total exactly ₹${target}`);
      assert.equal(portalTotals({ subtotalInPaise: r.subtotalPaise, discountPercent: r.extras.discountPercent, gstMode: gst, paymentMode: 'pay_later' }).totalInPaise, target * 100, 'the portal agrees');
    }
  }
  const nine = check1({ items: [{ item: 'dry_cleaning/men/shirt', qty: 1 }], final_total: '90' });
  assert.equal(nine.extras.discountPercent, 9.1, '₹99 -> ₹90: the natural 9.1% (₹9.01 off), not the smallest percent that rounds to ₹90');
  const amt = check1({ discount_amount: '50' });                 // ₹297 - ₹50
  assert.equal(amt.bill.totalPaise, 24700); assert.ok(Math.abs(amt.bill.discountPaise - 5000) <= 50, 'discount close to ₹50');
  // A large exclusive-GST order: 0.1% steps cannot reach every rupee.
  const big = check1({ items: [{ item: 'dry_cleaning/men/shirt', qty: 500 }], final_total: '45001' }, 'exclusive');
  assert.deepEqual(codes(big), ['discount_not_exact']); assert.equal(big.errors[0].nearestPaise.length, 2);
  assert.ok(big.errors[0].nearestPaise[0] < 4500100 && big.errors[0].nearestPaise[1] > 4500100);
  assert.deepEqual(codes(check1({ final_total: '297.5' })), ['bad_discount'], 'whole rupees only');
  assert.deepEqual(codes(check1({ final_total: '400' })), ['bad_discount'], 'above the undiscounted total');
  assert.deepEqual(codes(check1({ discount_amount: '0' })), ['bad_discount']);
  assert.deepEqual(codes(check1({ discount_percent: '10', final_total: '200' })), ['discount_conflict']);
  assert.deepEqual(codes(check1({ discount_percent: '10.05' })), ['bad_discount'], '0.1 steps');
  assert.deepEqual(codes(check1({ discount_reason: 'regular' })), ['bad_discount'], 'reason needs a discount');
});

test('express: percent on (subtotal - discount), due tomorrow by default, warnings; payment and delivery rules', () => {
  const r = check1({ express: 'yes', express_percent: '25', discount_percent: '10' });
  assert.deepEqual(codes(r), []);
  assert.deepEqual([r.bill.discountPaise, r.bill.expressFeePaise, r.bill.totalPaise], [2970, 6683, 33400]);   // 29700 - 2970 = 26730; +25% = 33412.5 -> 33413 -> ₹334
  assert.equal(r.due, '2026-12-27', 'express: due tomorrow');
  assert.deepEqual(check1({ express: true }).warnings.map(w => w.code), ['express_no_markup']);
  assert.deepEqual(check1({ express: 'yes', due: '2027-01-10' }).warnings.map(w => w.code), ['express_no_markup', 'express_due_late']);
  assert.deepEqual(codes(check1({ express_percent: '25' })), ['bad_express'], 'percent without express');
  assert.deepEqual(codes(check1({ express: 'maybe' })), ['bad_express']);
  assert.deepEqual(codes(check1({ pay: 'full' })), ['bad_method']);
  assert.deepEqual(codes(check1({ method: 'upi' })), ['bad_method'], 'method without paying now');
  assert.deepEqual(codes(check1({ pay: '500', method: 'cash' })), ['pay_exceeds_total']);
  assert.deepEqual(codes(check1({ pay: 'soon', method: 'cash' })), ['bad_pay']);
  assert.equal(check1({ pay: '297', method: 'cash' }).extras.payMode, 'paid_full', 'paying exactly the total is paid in full');
  const part = check1({ pay: '100.50', method: 'upi' });
  assert.deepEqual([part.extras.payMode, part.bill.paidNowPaise, part.bill.balancePaise], ['partial', 10050, 19650]);
  assert.deepEqual(codes(check1({ delivery: 'home' })), ['bad_address']);
  assert.deepEqual(codes(check1({ address: '1 Road|Ujjain|456001' })), ['bad_address'], 'address only for home delivery');
  assert.deepEqual(codes(check1({ delivery: 'home', address: '1 Road|Ujjain|45600' })), ['bad_address'], '6-digit pincode');
  assert.deepEqual(check1({ delivery: 'home', address: '1 Road|Near Temple|Ujjain|456001' }).extras.address, { line1: '1 Road', line2: 'Near Temple', city: 'Ujjain', postalCode: '456001' });
});

test('body(): field for field as the portal\'s New Order screen sends express, discount, payment and home delivery', () => {
  const plain = Orders.body(check1({}), { gstMode: 'no_gst' });
  assert.deepEqual([plain.express, plain.discount, plain.payment, plain.deliveryPreference, plain.deliveryAddress], [{ enabled: false }, undefined, { method: 'cash', mode: 'pay_later' }, 'pickup', undefined], 'unchanged plain order');
  const r = check1({ express: 'yes', express_percent: '25', final_total: '300', discount_reason: 'regular', pay: '100', method: 'upi', delivery: 'home', address: '1 Road|Ujjain|456001' });
  assert.deepEqual(codes(r), []);
  const b = Orders.body(r, { gstMode: 'no_gst' });
  assert.deepEqual(b.express, { enabled: true, percent: 25, promisedDeliveryAt: b.scheduledDeliveryAt });
  assert.equal(b.scheduledDeliveryAt, '2026-12-27T12:30:00.000Z', 'tomorrow 18:00 India');
  assert.deepEqual(b.discount, { percent: r.extras.discountPercent, reason: 'regular' });
  assert.deepEqual(b.payment, { method: 'upi', mode: 'partial', paidNowInPaise: 10000 });
  assert.deepEqual([b.deliveryPreference, b.deliveryAddress], ['delivery', { line1: '1 Road', city: 'Ujjain', postalCode: '456001' }]);
  assert.equal(Orders.body(check1({ final_total: '297' }), {}).discount, undefined, 'a 0% discount is not sent, like the portal');
  assert.deepEqual(Orders.body(check1({ pay: 'full', method: 'cash' }), {}).payment, { method: 'cash', mode: 'paid_full' });
  // Different extras -> a different Idempotency-Key, so changing the bill never replays an old create.
  assert.notEqual(Orders.idemKey('S', r, b), Orders.idemKey('S', r, Orders.body(check1({}), {})));
});

test('CLI flags and CSV columns reach the same row fields; agent dry run shows the bill and totals', async () => {
  const p = parse(['new-order', '--challan', '7', '--name', 'A', '--phone', '9800000001', '--item', 'dry_cleaning/men/shirt=3', '--express', '--express-percent', '25',
    '--final-total', '300', '--discount-reason', 'regular', '--pay', '100', '--method', 'upi', '--home-delivery', '--address', '1 Road|Ujjain|456001']);
  assert.deepEqual(p.args.rows[0], { challan: '7', name: 'A', phone: '9800000001', express: 'yes', express_percent: '25', final_total: '300', discount_reason: 'regular',
    pay: '100', method: 'upi', delivery: 'home', address: '1 Road|Ujjain|456001', items: [{ item: 'dry_cleaning/men/shirt', qty: 3 }] });
  assert.throws(() => parse(['new-order', '--input', '{}', '--express']), UsageError, '--input is exclusive');
  const csv = Input.parseCsv('challan,name,phone,items,express,express_percent,discount_percent,pay,method\n1,A,9800000001,dry_cleaning/men/shirt=3,yes,25,10,full,upi\n2,B,9800000002,dry_cleaning/men/shirt=1,,,,,\n');
  assert.deepEqual([csv[0].express, csv[0].express_percent, csv[0].discount_percent, csv[0].pay, csv[0].method], ['yes', '25', '10', 'full', 'upi']);
  assert.equal(csv[1].express, undefined, 'empty cells are left out');

  const api = { async store() { return { id: 's', storeName: 'Demo', storeCode: 'DEMO01', gstMode: 'exclusive' }; }, async pricelist() { return PRICELIST; },
    async customers() { return []; }, async allChallans() { return []; }, async ordersWithChallan() { return { complete: true, orders: [] }; },
    posts: [], async createOrder(b, key) { this.posts.push({ b, key }); return { id: 'o1', orderCode: 'DEMO01-00001', totalInPaise: 30000 }; } };
  const ctx = { api, lock: { run: fn => fn() }, onChanged() {} };
  const dry = await Agent.handle(ctx, 'create-orders', { rows: [row({ final_total: '300', pay: 'full', method: 'upi' })] });
  assert.equal(dry.rows[0].bill.totalPaise, 30000, 'store GST mode (exclusive) is used');
  assert.ok(dry.rows[0].bill.gstPaise > 0);
  assert.deepEqual([dry.totals.totalPaise, dry.totals.paidNowPaise], [30000, 30000]);
  assert.equal(api.posts.length, 0, 'dry run writes nothing');
  const done = await Agent.handle(ctx, 'create-orders', { rows: [row({ final_total: '300', pay: 'full', method: 'upi' })], confirm: true });
  assert.equal(done.created, 1);
  assert.deepEqual([api.posts[0].b.gstMode, api.posts[0].b.payment], ['exclusive', { method: 'upi', mode: 'paid_full' }]);
});
