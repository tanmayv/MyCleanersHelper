'use strict';
/* mcq rebill: the portal locks bills at creation, so a negotiated price is a new order (challan 455 -> 455-2) and the
 * old one is cancelled, in that order. Fake portal through the real api.js; sample data only. */
const test = require('node:test');
const assert = require('node:assert/strict');
const Fake = require('./fakeportal.js');
const Api = require('../extension/api.js');
const Agent = require('../extension/agent.js');
const Orders = require('../extension/orders.js');
const I18N = require('../extension/i18n.js');
const { parse, UsageError } = require('../cli/args.js');

const NOW = new Date('2026-12-26T10:00:00Z');
const setup = (opts = {}) => {
  const fp = Fake.create(opts), api = Api.create(fp.fetch);
  const ctx = { api, lock: { run: fn => fn() }, changed: 0, onChanged() { this.changed++; }, now: () => NOW };
  const byChallan = c => [...fp.db.values()].filter(o => o.challanNumber === c);
  return { fp, api, ctx, byChallan };
};
const sample = o => ({ challan: '1301', name: 'Rebill Sample', phone: '9800000031', items: [{ item: 'dry_cleaning/men/shirt', qty: 3 }], ...o });
// An order made the way mcq new-order makes it.
async function made(ctx, row) {
  const r = await Agent.handle({ ...ctx, now: undefined }, 'create-orders', { rows: [sample(row)], confirm: true });
  assert.equal(r.created, 1, JSON.stringify(r.results));
  return r.results[0];
}
const writes = fp => fp.log.filter(l => !l.startsWith('GET '));

test('nextChallan: base + next suffix over every order with that base (455 -> 455-2 -> 455-3)', () => {
  assert.equal(Orders.nextChallan('455', ['455']), '455-2');
  assert.equal(Orders.nextChallan('455', ['455', '455-2']), '455-3');
  assert.equal(Orders.nextChallan('455-2', ['455', '455-2']), '455-3', 're-billing 455-2');
  assert.equal(Orders.nextChallan('455', ['455', '455-3']), '455-4', 'gaps are not reused');
  assert.equal(Orders.nextChallan('0455', ['0455', '455-2', '00455-3']), '0455-4', 'leading zeros ignored; the original text is kept');
  assert.equal(Orders.nextChallan('A12', ['A12', 'a12-2']), 'A12-3', 'case ignored');
  assert.equal(Orders.nextChallan('455', ['455', '4550-2', '45-2', '1455-9']), '455-2', 'other challans do not count');
  assert.equal(Orders.nextChallan('455', []), '455-2');
  assert.deepEqual(Orders.challanBase('455-12'), { base: '455', n: 12 });
  assert.throws(() => Orders.nextChallan('', ['1']), e => e.code === 'rebill_no_challan');
  assert.throws(() => Orders.nextChallan('9'.repeat(39), []), e => e.code === 'rebill_no_challan');
});

test('rowFromOrder: items, customer, notes, delivery, express and discount come back as a new-order row', () => {
  const cat = Orders.catalog(Fake.PRICELIST);
  const raw = { customerDisplayName: 'Old Name', customerPhone: '+919800000031', notes: 'fold', scheduledDeliveryAt: '2026-12-29T12:30:00.000Z',
    isExpress: true, expressPercent: 25, discountPercent: 10, metadata: { deliveryPreference: 'delivery', deliveryAddress: { line1: '1 Road', city: 'Testnagar', postalCode: '456001' }, discount: { percent: 10, reason: 'regular' } },
    items: [{ serviceItemId: 'pl-dc-shirt', quantity: 2, pricingType: 'fixed', priceInPaise: 9900, serviceItem: { name: 'Shirt', service: 'dry_cleaning' } },
      { serviceItemId: 'pl-wf', quantity: 1, pricingType: 'variable', estimatedQuantity: 2.5, finalizedQuantity: null, garmentCount: 9, priceInPaise: 8000, serviceItem: { name: 'Wash & Fold', service: 'laundry' } }] };
  const { row, unsupported, warnings } = Orders.rowFromOrder(raw, cat, '2026-12-26');
  assert.deepEqual(row, { challan: '', name: 'Old Name', phone: '9800000031', notes: 'fold', due: '2026-12-29', express: 'yes', express_percent: '25', discount_percent: '10', discount_reason: 'regular',
    delivery: 'home', address: { line1: '1 Road', city: 'Testnagar', postalCode: '456001' },
    items: [{ item: 'dry_cleaning/men/shirt', qty: 2 }, { item: 'laundry/laundry/wash-and-fold', kg: 2.5, pieces: 9 }] });
  assert.deepEqual(unsupported, []);
  assert.deepEqual(warnings.map(w => w.code), ['price_changed'], 'the wash & fold rate changed since');
  assert.equal(Orders.rowFromOrder({ ...raw, scheduledDeliveryAt: '2026-12-20T12:30:00.000Z' }, cat, '2026-12-26').row.due, '2026-12-26', 'a passed due date becomes today');
  const odd = Orders.rowFromOrder({ ...raw, items: [{ serviceItemId: 'pl-custom', quantity: 1, notes: 'Blue curtains', serviceItem: { name: 'Custom Item', service: 'custom' } }, { serviceItemId: 'gone', quantity: 2, serviceItem: { name: 'Coat' } }] }, cat, '2026-12-26');
  assert.deepEqual(odd.unsupported, ['1 Blue curtains', '2 Coat']);
});

test('rebill dry run: old and new bill, new challan, steps; reads only', async () => {
  const { fp, ctx } = setup();
  const o = await made(ctx, {});
  const before = writes(fp).length;
  const d = await Agent.handle(ctx, 'rebill', { order: '1301', final_total: '250' });
  assert.equal(d.dryRun, true); assert.equal(d.refused, false);
  assert.equal(writes(fp).length, before, 'dry run writes nothing');
  assert.deepEqual([d.plan.old.code, d.plan.old.challan, d.plan.old.bill.totalPaise], [o.orderCode, '1301', 29700]);
  assert.deepEqual([d.plan.new.challan, d.plan.new.bill.totalPaise, d.plan.new.bill.subtotalPaise], ['1301-2', 25000, 29700]);
  assert.deepEqual(d.plan.new.items, [{ key: 'dry_cleaning/men/shirt', qty: 3, kg: undefined, pieces: undefined, amountPaise: 29700 }]);
  assert.deepEqual(d.plan.steps, ['create', 'verify_total', 'cancel_old']);
  assert.match(d.plan.cancelReason, /^Re-billed as .* \(challan 1301-2\)$/);
  const d2 = await Agent.handle(ctx, 'rebill', { order: '1301', final_total: '250', to: 'delivered', collect: 'full', method: 'upi', print: true });
  assert.deepEqual(d2.plan.steps, ['create', 'verify_total', 'cancel_old', 'status:processing', 'status:ready_for_delivery', 'status:delivered', 'pay:25000:upi', 'print']);
});

test('rebill confirm: new order first, total checked, then the old one cancelled; again on 1301-2 gives 1301-3', async () => {
  const { fp, ctx, byChallan } = setup();
  const o = await made(ctx, {});
  const d = await Agent.handle(ctx, 'rebill', { order: o.orderCode, final_total: '250', discount_reason: 'regular customer', confirm: true });
  assert.equal(d.failed, false, JSON.stringify(d.error));
  assert.deepEqual(d.steps.map(s => [s.step, s.result]), [['create', 'ok'], ['verify_total', 'ok'], ['cancel_old', 'ok']]);
  const [nu] = byChallan('1301-2'), [old] = byChallan('1301');
  assert.equal(nu.totalInPaise, 25000); assert.equal(nu.status, 'picked_up'); assert.equal(nu.customerId, old.customerId, 'same customer');
  assert.deepEqual(nu.metadata.discount, { percent: d.plan.new.extras.discountPercent, reason: 'regular customer' });
  assert.equal(old.status, 'cancelled');
  assert.deepEqual(fp.cancels.at(-1).body, { reason: `Re-billed as ${nu.orderCode} (challan 1301-2)`, refund: true, version: 1 });
  assert.equal(d.current, nu.orderCode); assert.equal(d.oldCancelled, true); assert.deepEqual(d.newOrder, { id: nu.id, code: nu.orderCode, challan: '1301-2' });
  // Order of writes: the create strictly before the cancel.
  const w = writes(fp).slice(-2);
  assert.deepEqual(w.map(l => l.split(' ')[1].replace(/ord-\d+/, 'X')), ['/orders/walk-in', '/orders/X/cancel']);
  assert.ok(ctx.changed >= 1);
  // Again on the new order: 1301-3, the base and register number unchanged.
  const d2 = await Agent.handle(ctx, 'rebill', { order: '1301-2', final_total: '240', to: 'delivered', collect: 'full', method: 'cash', confirm: true });
  assert.equal(d2.failed, false, JSON.stringify(d2.error));
  const [n3] = byChallan('1301-3');
  assert.deepEqual([n3.totalInPaise, n3.status, n3.balanceInPaise, n3.payments.map(p => [p.method, p.amountInPaise])], [24000, 'delivered', 0, [['cash', 24000]]]);
  assert.equal(nu.status, 'cancelled');
  assert.equal(d2.apply.failed, 0);
  assert.deepEqual(fp.audit(), []);
});

test('rebill keeps the old status (processing / ready) and express, unless told otherwise', async () => {
  const { fp, ctx, byChallan } = setup();
  const o = await made(ctx, { express: 'yes', express_percent: '20' });
  const raw = fp.db.get(o.orderId);
  raw.status = 'ready_for_delivery';                          // as if processed at the counter
  const d = await Agent.handle(ctx, 'rebill', { order: '1301', discount_percent: '10', confirm: true });
  assert.equal(d.failed, false, JSON.stringify(d.error));
  const [nu] = byChallan('1301-2');
  assert.equal(nu.status, 'ready_for_delivery', 'keep: brought to the old status');
  assert.equal(nu.isExpress, true); assert.equal(nu.expressPercent, 20);
  assert.equal(nu.totalInPaise, Fake.portalTotals(29700, 10, 20, 'no_gst').total);
  const d2 = await Agent.handle(ctx, 'rebill', { order: '1301-2', no_express: true });
  assert.equal(d2.plan.new.extras.express, false); assert.equal(d2.plan.new.extras.discountPercent, 10, 'the discount is kept');
  assert.deepEqual(fp.audit(), []);
});

test('rebill refusals write nothing: paid, delivered/cancelled, unsupported lines, unchanged bill, inexact total', async () => {
  const { fp, ctx } = setup();
  const o = await made(ctx, {});
  const n0 = writes(fp).length;
  const ref = async (args, code) => {
    for (const confirm of [false, true]) {
      const d = await Agent.handle(ctx, 'rebill', { ...args, confirm });
      assert.equal(d.refused, true, code); assert.equal(d.plan.refusal.code, code, JSON.stringify(d.plan.refusal));
    }
  };
  await ref({ order: '1301', discount_percent: '0' }, 'no_bill_change');
  await ref({ order: '1301', final_total: '300' }, 'bad_discount');
  await ref({ order: '00440', final_total: '100' }, 'rebill_unsupported_items');       // seeded order: lines not on the price list
  await ref({ order: '1301', final_total: '250', collect: '260', method: 'upi' }, 'amount_exceeds_balance');
  assert.equal(writes(fp).length, n0, 'nothing written by any refusal');
  fp.db.get(o.orderId).payments.push({ id: 'p1', amountInPaise: 5000, method: 'cash', status: 'paid', paidAt: '2026-12-26T10:00:00Z' });
  Object.assign(fp.db.get(o.orderId), { paidInPaise: 5000, balanceInPaise: 24700 });
  await ref({ order: '1301', final_total: '250' }, 'has_payments');
  await ref({ order: '00300', final_total: '50' }, 'bill_closed');                    // delivered
  assert.equal(writes(fp).length, n0);
  // A large exclusive-GST order cannot hit every rupee in 0.1% steps.
  const g = setup({ gstMode: 'exclusive' });
  await made(g.ctx, { challan: '1401', items: [{ item: 'dry_cleaning/men/shirt', qty: 500 }] });
  const d = await Agent.handle(g.ctx, 'rebill', { order: '1401', final_total: '45001' });
  assert.equal(d.plan.refusal.code, 'discount_not_exact'); assert.equal(d.plan.refusal.nearestPaise.length, 2);
  await assert.rejects(Agent.handle(ctx, 'rebill', { order: '1301' }), e => e.code === 'bad_args', 'a bill change is required');
  await assert.rejects(Agent.handle(ctx, 'rebill', { order: '1301', final_total: '250', discount_percent: '5' }), e => e.code === 'bad_args');
});

test('rebill failures: the customer always keeps an open order and the output names the current one', async () => {
  // Create fails -> nothing else happens.
  let s = setup();
  await made(s.ctx, {});
  s.ctx.api = Api.create((u, i) => (/walk-in/.test(u) ? Promise.resolve({ status: 500, ok: false, json: async () => ({ success: false, error: { message: 'Internal error' } }) }) : s.fp.fetch(u, i)));
  let d = await Agent.handle(s.ctx, 'rebill', { order: '1301', final_total: '250', confirm: true });
  assert.deepEqual([d.failed, d.error.step, d.oldCancelled, d.newOrder], [true, 'create', false, null]);
  assert.equal(s.byChallan('1301')[0].status, 'picked_up'); assert.equal(s.fp.cancels.length, 0);

  // The portal's total differs -> the new order exists, the old one is NOT cancelled and stays current.
  s = setup({ faults: { walkInTotalDelta: 100 } });
  const o = await made(s.ctx, {});
  d = await Agent.handle(s.ctx, 'rebill', { order: '1301', final_total: '250', confirm: true });
  assert.deepEqual([d.failed, d.error.code, d.oldCancelled, d.current], [true, 'rebill_total_mismatch', false, o.orderCode]);
  assert.equal(d.newOrder.challan, '1301-2'); assert.equal(s.byChallan('1301')[0].status, 'picked_up'); assert.equal(s.fp.cancels.length, 0);
  assert.match(d.error.message, /was not cancelled and is still current/);

  // The old order is paid between the create and the cancel -> not cancelled; both open, reported.
  s = setup();
  const o2 = await made(s.ctx, {});
  const real = s.ctx.api, raw = s.fp.db.get(o2.orderId);
  s.ctx.api = { ...real, async createOrder(b, k) { const r = await real.createOrder(b, k); raw.payments.push({ id: 'p', amountInPaise: 100, method: 'cash', status: 'paid' }); raw.paidInPaise = 100; raw.balanceInPaise -= 100; raw.version++; return r; } };
  d = await Agent.handle(s.ctx, 'rebill', { order: '1301', final_total: '250', confirm: true });
  assert.deepEqual([d.failed, d.error.step, d.error.code, d.oldCancelled], [true, 'cancel_old', 'has_payments', false]);
  assert.equal(raw.status, 'picked_up'); assert.ok(d.newOrder.code); assert.equal(s.fp.cancels.length, 0);

  // The old order changed after the plan -> nothing written.
  s = setup();
  const o3 = await made(s.ctx, {});
  const r3 = s.ctx.api; let reads = 0;
  s.ctx.api = { ...r3, async getOrderRaw(id) { const x = await r3.getOrderRaw(id); if (id === o3.orderId && ++reads === 1) s.fp.db.get(id).version++; return x; } };
  const w0 = writes(s.fp).length;
  d = await Agent.handle(s.ctx, 'rebill', { order: '1301', final_total: '250', confirm: true });
  assert.deepEqual([d.failed, d.error.step, d.error.code, d.newOrder], [true, 'check_old', 'order_changed', null]);
  assert.equal(writes(s.fp).length, w0);

  // The cancel request fails -> both open, the message says which one to cancel.
  s = setup({ faults: { cancelFail: 1 } });
  await made(s.ctx, {});
  d = await Agent.handle(s.ctx, 'rebill', { order: '1301', final_total: '250', confirm: true });
  assert.deepEqual([d.failed, d.error.step, d.oldCancelled], [true, 'cancel_old', false]);
  assert.match(d.error.message, /may still be open next to/);
});

test('rebill activity and CLI arguments', async () => {
  const { ctx } = setup();
  await made(ctx, {});
  const dry = await Agent.run(ctx, 'rebill', { order: '1301', final_total: '250' });
  const e = Agent.activityEntry('rebill', { order: '1301', final_total: '250' }, dry, 1);
  assert.equal(e.kind, 'rebill_preview'); assert.equal(I18N.en.act(e), `Checked a new bill ${dry.data.plan.old.code}, nothing changed`);
  const done = await Agent.run(ctx, 'rebill', { order: '1301', final_total: '250', confirm: true });
  const e2 = Agent.activityEntry('rebill', { order: '1301', confirm: true }, done, 2);
  assert.match(I18N.en.act(e2), /^Re-billed DEMO01-\d+, DEMO01-\d+ · new total ₹250/);
  assert.match(I18N.hi.act(e2), /^नया बिल बनाया/);

  const p = parse(['rebill', '--order', '455', '--final-total', '300', '--to', 'delivered', '--collect', 'full', '--method', 'UPI', '--print', '--confirm']);
  assert.deepEqual(p.args, { order: '455', to: 'delivered', collect: 'full', method: 'upi', print: true, confirm: true, no_express: false, final_total: '300' });
  assert.deepEqual(parse(['rebill', '--order', '455', '--express-percent', '25', '--discount-reason', 'ok']).args,
    { order: '455', to: 'keep', collect: null, method: null, print: false, confirm: false, no_express: false, express_percent: '25', discount_reason: 'ok' });
  for (const bad of [['rebill'], ['rebill', '--order', '455'], ['rebill', '--order', '455', '--final-total', '1', '--discount-percent', '2'],
    ['rebill', '--order', '455', '--no-express', '--express-percent', '2'], ['rebill', '--order', '455', '--final-total', '1', '--collect', 'full'],
    ['rebill', '--order', '455', '--final-total', '1', '--to', 'cancelled'], ['rebill', '--order', '455', '--final-total', '1', '--dry-run', '--confirm']]) {
    assert.throws(() => parse(bad), UsageError, bad.join(' '));
  }
});
