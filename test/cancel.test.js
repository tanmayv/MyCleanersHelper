'use strict';
/* mcq cancel: the portal's own POST /orders/{id}/cancel, never for an order with a payment (user decision), any other
 * status but cancelled allowed as in the portal UI (delivered included). Fake portal, sample data only. */
const test = require('node:test');
const assert = require('node:assert/strict');
const Fake = require('./fakeportal.js');
const Api = require('../extension/api.js');
const Agent = require('../extension/agent.js');
const I18N = require('../extension/i18n.js');
const { parse } = require('../cli/args.js');

const setup = (faults) => {
  const fp = Fake.create({ faults }), api = Api.create(fp.fetch);
  const ctx = { api, lock: { run: fn => fn() }, changed: 0, onChanged() { this.changed++; } };
  const byChallan = (c, st) => [...fp.db.values()].find(o => o.challanNumber === c && (!st || o.status === st));
  return { fp, api, ctx, byChallan };
};
const posts = fp => fp.log.filter(l => /^POST \/orders\/[^/]+\/cancel$/.test(l));

test('cancel: dry run plans, reads only; --confirm sends exactly the portal request and verifies', async () => {
  const { fp, ctx, byChallan } = setup();
  const o = byChallan('00455');
  const dry = await Agent.handle(ctx, 'cancel', { orders: ['455'] });
  assert.equal(dry.dryRun, true);
  assert.deepEqual(dry.plan.items.map(i => [i.code, i.action, i.status, i.paidPaise]), [[o.orderCode, 'cancel', 'ready_for_delivery', 0]]);
  assert.equal(dry.plan.reason, 'Cancelled via dashboard');
  assert.ok(fp.log.every(l => l.startsWith('GET ')), 'dry run: GET only');
  assert.equal(o.status, 'ready_for_delivery');

  const v = o.version;
  const done = await Agent.handle(ctx, 'cancel', { orders: ['455'], confirm: true });
  assert.deepEqual([done.cancelled, done.skipped, done.refused, done.failed], [1, 0, 0, 0]);
  assert.deepEqual(done.results, [{ code: o.orderCode, result: 'cancelled' }]);
  assert.deepEqual(fp.cancels, [{ id: o.id, body: { reason: 'Cancelled via dashboard', refund: true, version: v } }], 'body field for field as the portal');
  assert.equal(o.status, 'cancelled'); assert.equal(ctx.changed, 1);
  assert.deepEqual(fp.audit(), []);

  // Again: already cancelled -> skipped, nothing sent.
  const again = await Agent.handle(ctx, 'cancel', { orders: [o.orderCode], confirm: true });
  assert.deepEqual(again.results.map(r => [r.result, r.error && r.error.code]), [['skipped', 'already_cancelled']]);
  assert.equal(posts(fp).length, 1);
});

test('cancel: any order with a payment is refused (partly or fully paid, open or delivered); the rest still cancel', async () => {
  const { fp, ctx, byChallan } = setup();
  const partly = byChallan('00418'), fully = byChallan('00461'), deliveredPaid = byChallan('00300'), free = byChallan('00466');
  const dry = await Agent.handle(ctx, 'cancel', { orders: ['418', '461', '300', '466'] });
  assert.deepEqual(dry.plan.items.map(i => [i.code, i.action, i.refusal && i.refusal.code]), [
    [partly.orderCode, 'refuse', 'has_payments'], [fully.orderCode, 'refuse', 'has_payments'], [deliveredPaid.orderCode, 'refuse', 'has_payments'], [free.orderCode, 'cancel', undefined]]);
  assert.match(dry.plan.items[0].refusal.message, /₹200\.00 paid/);
  const done = await Agent.handle(ctx, 'cancel', { orders: ['418', '461', '300', '466'], confirm: true });
  assert.deepEqual([done.cancelled, done.refused], [1, 3]);
  assert.deepEqual(fp.cancels.map(c => c.id), [free.id], 'only the unpaid order was sent');
  assert.equal(partly.status, 'ready_for_delivery'); assert.equal(free.status, 'cancelled');
  assert.deepEqual(fp.audit(), []);
});

test('cancel: unpaid orders in every non-cancelled status may be cancelled, delivered included (as in the portal)', async () => {
  const { fp, ctx, byChallan } = setup();
  const d = byChallan('00300'); d.payments = []; d.paidInPaise = 0; d.balanceInPaise = d.totalInPaise;   // a delivered, unpaid order
  const keys = ['300', '440', '431', '480', '471'];
  byChallan('00471').payments = []; byChallan('00471').paidInPaise = 0; byChallan('00471').balanceInPaise = byChallan('00471').totalInPaise;
  const before = keys.map(k => byChallan('00' + k).status);
  assert.deepEqual(before, ['delivered', 'pending', 'processing', 'picked_up', 'out_for_delivery']);
  const done = await Agent.handle(ctx, 'cancel', { orders: keys, confirm: true });
  assert.equal(done.cancelled, 5, JSON.stringify(done.results));
  assert.ok(keys.every(k => byChallan('00' + k).status === 'cancelled'));
  assert.deepEqual(fp.audit(), []);
});

test('cancel: changes between plan and request are caught; portal errors reported per order; custom reason', async () => {
  // A payment recorded (or any edit) after the plan was read: re-read before the POST refuses it.
  for (const change of ['pay', 'edit']) {
    const { fp, api, ctx, byChallan } = setup();
    const o = byChallan('00455'); let reads = 0;
    const get = api.getOrder.bind(api);
    ctx.api = { ...api, async getOrder(id) {
      if (id === o.id && ++reads === 2) { if (change === 'pay') { o.payments.push({ id: 'p', amountInPaise: 100, method: 'cash', status: 'paid' }); o.paidInPaise = 100; o.balanceInPaise -= 100; } o.version++; }
      return get(id);
    } };
    const r = await Agent.handle(ctx, 'cancel', { orders: ['455'], confirm: true });
    assert.deepEqual(r.results.map(x => [x.result, x.error.code]), [[change === 'pay' ? 'refused' : 'failed', change === 'pay' ? 'has_payments' : 'order_changed']], change);
    assert.equal(posts(fp).length, 0, `${change}: nothing sent`); assert.equal(o.status, 'ready_for_delivery');
  }
  const { fp, ctx, byChallan } = setup({ cancelFail: 1 });
  const r = await Agent.handle(ctx, 'cancel', { orders: ['455', '466'], confirm: true, reason: 'Customer did not come' });
  assert.deepEqual(r.results.map(x => [x.result, x.error.code]), [['failed', 'portal'], ['failed', 'portal']]);
  assert.equal(r.failed, 2); assert.equal(byChallan('00455').status, 'ready_for_delivery'); assert.equal(ctx.changed, 0);
  assert.ok(fp.cancels.every(c => c.body.reason === 'Customer did not come' && c.body.refund === true));
});

test('cancel: order keys must name exactly one order; bad arguments refused before anything is read', async () => {
  const { fp, ctx } = setup();
  await assert.rejects(Agent.handle(ctx, 'cancel', { orders: ['412'] }), { code: 'ambiguous_order' }, 'challan 00412 is used by two orders');
  await assert.rejects(Agent.handle(ctx, 'cancel', { orders: ['9826012345'] }), { code: 'bad_order' }, 'phone refused');
  await assert.rejects(Agent.handle(ctx, 'cancel', { orders: ['99999'] }), { code: 'order_not_found' });
  await assert.rejects(Agent.handle(ctx, 'cancel', { orders: [] }), { code: 'bad_args' });
  await assert.rejects(Agent.handle(ctx, 'cancel', { orders: ['455'], reason: 'x'.repeat(201) }), { code: 'bad_args' });
  await assert.rejects(Agent.handle(ctx, 'cancel', { orders: ['455', '00455'] }), { code: 'duplicate_order' });
  assert.equal(posts(fp).length, 0);
});

test('cancel: CLI arguments and activity wording', () => {
  assert.deepEqual(parse(['cancel', '--order', '455']).args, { orders: ['455'], confirm: false }, 'dry run unless --confirm');
  assert.deepEqual(parse(['cancel', '--order', '455', '--order', 'A1', '--reason', ' No show ', '--confirm']).args, { orders: ['455', 'A1'], confirm: true, reason: 'No show' });
  for (const b of [['cancel'], ['cancel', '455'], ['cancel', '--order', '455', '--order', '455'], ['cancel', '--order', '455', '--confirm', '--dry-run'],
    ['cancel', '--order', '455', '--reason', ''], ['cancel', '--order', '455', '--reason', 'x'.repeat(201)], ['cancel', '--order', '455', '--allow-paid']]) {
    assert.throws(() => parse(b), { code: 'usage' }, b.join(' '));
  }
  const e = (args, data) => Agent.activityEntry('cancel', args, { ok: true, data }, 1);
  const plan = { items: [{ code: 'DEMO01-00406' }, { code: 'DEMO01-00402' }] };
  const prev = e({ orders: ['455'] }, { dryRun: true, plan });
  const done = e({ orders: ['455'], confirm: true }, { plan, cancelled: 1, skipped: 0, refused: 1, failed: 0, results: [{ code: 'DEMO01-00406', result: 'cancelled' }, { code: 'DEMO01-00402', result: 'refused' }] });
  assert.equal(I18N.en.act(prev), 'Checked cancelling DEMO01-00406, DEMO01-00402, nothing changed');
  assert.equal(I18N.en.act(done), 'Cancelled 1 order DEMO01-00406 · 1 not cancelled');
  assert.equal(I18N.hi.act(done), '1 ऑर्डर रद्द किए DEMO01-00406 · 1 रद्द नहीं हुए');
});
