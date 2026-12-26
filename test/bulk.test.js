'use strict';
// Bulk edit (mock v6): one target for many orders. Plan rules and execution against the in-memory portal.
const test = require('node:test');
const assert = require('node:assert/strict');
const Core = require('../extension/core.js');
const Api = require('../extension/api.js');
const Fake = require('./fakeportal.js');

const setup = faults => { const fp = Fake.create({ faults }); return { fp, api: Api.create(fp.fetch) }; };
const writes = fp => fp.log.filter(l => /^(PATCH|POST) \/orders/.test(l));
// Sample orders by challan; 00412 exists twice (A: ready, F: processing), pick with the customer letter.
const by = (orders, challan, cust) => orders.find(o => o.challan === challan && (!cust || o.name === 'Sample Customer ' + cust));

test('workflow order: pending < processing < ready < delivered; out for delivery sits before delivered', () => {
  assert.equal(Core.isBackward('ready_for_delivery', 'processing'), true);
  assert.equal(Core.isBackward('processing', 'ready_for_delivery'), false);
  assert.equal(Core.isBackward('pending', 'processing'), false);
  assert.equal(Core.isBackward('picked_up', 'processing'), false, 'steps before processing count as pending');
  assert.equal(Core.isBackward('out_for_delivery', 'ready_for_delivery'), true);
  assert.equal(Core.isBackward('out_for_delivery', 'delivered'), false);
  assert.equal(Core.isBackward('processing', 'processing'), false);
  assert.deepEqual(Core.BULK_TARGETS, { proc: 'processing', ready: 'ready_for_delivery', deliv: 'delivered' });
});

test('Delivered: full balance by UPI per order, steps walked, frozen, in challan order', async () => {
  const { api } = setup();
  const orders = await api.listOpen();
  const pick = [by(orders, '00480'), by(orders, '00412', 'A'), by(orders, '00461'), by(orders, '00431'), by(orders, '00471')];
  const plan = Core.buildBulkPlan({ orders: pick, to: 'deliv', print: true });
  assert.equal(plan.bulk, true);
  assert.deepEqual(plan.items.map(i => [i.challan, i.toStatus, i.amountPaise, i.method, i.backward, i.allowed]), [
    ['00412', 'delivered', 54000, 'upi', false, true],
    ['00431', 'delivered', 26000, 'upi', false, true],
    ['00461', 'delivered', 0, null, false, true],          // nothing due: no payment
    ['00471', 'delivered', 5000, 'upi', false, true],
    ['00480', 'delivered', 30000, 'upi', false, true],
  ]);
  assert.deepEqual(plan.items.find(i => i.challan === '00480').steps, ['processing', 'ready_for_delivery', 'delivered']);
  assert.equal(plan.collectPaise, 54000 + 26000 + 5000 + 30000);
  assert.equal(plan.method, 'upi');
  assert.equal(plan.hasBackward, false);
  assert.deepEqual(plan.skipped, []);
  assert.ok(Object.isFrozen(plan) && Object.isFrozen(plan.items) && Object.isFrozen(plan.items[0]) && Object.isFrozen(plan.skipped));
  for (const i of plan.items) assert.ok(i.amountPaise <= i.balPaise, 'never above the balance');
});

test('Processing / Ready collect nothing; already-there orders are skipped; moves back are flagged', async () => {
  const { api } = setup();
  const orders = await api.listOpen();
  const pick = [by(orders, '00455'), by(orders, '00440'), by(orders, '00431'), by(orders, '00471'), by(orders, '00480')];
  const proc = Core.buildBulkPlan({ orders: pick, to: 'proc' });
  assert.deepEqual(proc.items.map(i => [i.challan, i.fromStatus, i.backward, i.allowed, i.amountPaise]), [
    ['00440', 'pending', false, true, 0],
    ['00455', 'ready_for_delivery', true, true, 0],       // the portal lists ready -> processing
    ['00471', 'out_for_delivery', true, false, 0],        // the portal does not: reported, never forced
    ['00480', 'picked_up', false, true, 0],
  ]);
  assert.deepEqual(proc.skipped.map(i => [i.challan, i.reason]), [['00431', 'same']]);
  assert.equal(proc.hasBackward, true);
  assert.equal(proc.collectPaise, 0);
  assert.equal(proc.method, null);

  const ready = Core.buildBulkPlan({ orders: pick, to: 'ready' });
  assert.deepEqual(ready.skipped.map(i => i.challan), ['00455']);
  assert.deepEqual(ready.items.map(i => [i.challan, i.backward, i.steps.join('>')]), [
    ['00431', false, 'ready_for_delivery'], ['00440', false, 'processing>ready_for_delivery'], ['00471', true, 'ready_for_delivery'], ['00480', false, 'processing>ready_for_delivery']]);
  assert.ok(ready.items.every(i => i.amountPaise === 0 && i.method === null));
});

test('bulk plan refuses junk and never changes closed orders', async () => {
  const { api } = setup();
  const orders = await api.listOpen();
  const o = by(orders, '00455');
  assert.throws(() => Core.buildBulkPlan({ orders: [o], to: 'cancelled' }), { code: 'bad_target' });
  assert.throws(() => Core.buildBulkPlan({ orders: [], to: 'deliv' }), { code: 'empty_plan' });
  assert.throws(() => Core.buildBulkPlan({ orders: [o, o], to: 'deliv' }), { code: 'duplicate_order' });
  const closed = { ...o, status: 'cancelled', transitions: [] }, done = { ...by(orders, '00466'), status: 'delivered', transitions: [] };
  const p = Core.buildBulkPlan({ orders: [closed, done], to: 'proc' });
  assert.deepEqual(p.items, []);
  assert.deepEqual(p.skipped.map(i => i.reason), ['closed', 'closed']);
  assert.deepEqual(Core.buildBulkPlan({ orders: [done], to: 'deliv' }).skipped.map(i => i.reason), ['same']);
});

test('executing Delivered: status first, then one UPI payment per order with its key; a re-run writes nothing', async () => {
  const { fp, api } = setup();
  const orders = await api.listOpen();
  const plan = Core.buildBulkPlan({ orders: [by(orders, '00455'), by(orders, '00418'), by(orders, '00461')], to: 'deliv' });
  const res = await Core.executePlan(plan, api);
  assert.deepEqual(res.map(r => [r.code, r.status, r.pay, r.paidPaise, r.balAfterPaise]), plan.items.map(i =>
    [i.code, 'ok', i.amountPaise ? 'ok' : 'none', i.amountPaise, i.amountPaise ? 0 : null]));
  const w = writes(fp).map(l => l.split(' ')[0]);
  // 00418 and 00455 are ready (one step + payment); 00461 is processing with nothing due (two steps, no payment).
  assert.deepEqual(w, ['PATCH', 'POST', 'PATCH', 'POST', 'PATCH', 'PATCH'], 'per order: status before payment; no payment when nothing is due');
  assert.deepEqual([...fp.keys.keys()], plan.items.filter(i => i.amountPaise).map(Core.idemKey));
  for (const i of plan.items) {
    const o = fp.db.get(i.id);
    assert.equal(o.status, 'delivered');
    assert.equal(o.balanceInPaise, 0);
    if (i.amountPaise) assert.equal(o.payments.at(-1).method, 'upi');
  }
  const again = await Core.executePlan(plan, api);
  assert.ok(again.every(r => r.status === 'ok'));
  assert.equal(writes(fp).length, 6, 'same plan again: no second status change or payment');
  assert.deepEqual(fp.audit(), []);
  assert.equal(Core.billIds(plan, res).size, 3, 'a bill per order set to Delivered');
});

test('executing a move back walks only portal-accepted steps and reports the refused order per order', async () => {
  const { fp, api } = setup();
  const orders = await api.listOpen();
  const plan = Core.buildBulkPlan({ orders: [by(orders, '00455'), by(orders, '00471'), by(orders, '00440')], to: 'proc' });
  const res = await Core.executePlan(plan, api);
  const r = c => res.find(x => x.code === plan.items.find(i => i.challan === c).code);
  assert.deepEqual([r('00440').status, r('00455').status, r('00471').status], ['ok', 'ok', 'error']);
  assert.match(r('00471').statusErr, /does not allow out_for_delivery -> processing/);
  assert.equal(fp.db.get(plan.items.find(i => i.challan === '00455').id).status, 'processing');
  assert.equal(fp.db.get(plan.items.find(i => i.challan === '00471').id).status, 'out_for_delivery', 'refused order untouched');
  assert.deepEqual(writes(fp).map(l => l.split(' ')[0]), ['PATCH', 'PATCH'], 'no write for the refused order, no payments');
  assert.equal(Core.billIds(plan, res).size, 0, 'no bill for Processing');
  assert.deepEqual(fp.audit(), []);
});

test('partial failures: one status refusal skips only that payment; a changed balance pays nothing', async () => {
  const { fp, api } = setup();
  const orders = await api.listOpen();
  const plan = Core.buildBulkPlan({ orders: [by(orders, '00412', 'A'), by(orders, '00418'), by(orders, '00455')], to: 'deliv' });
  const [a, b, c] = plan.items;
  const realPatch = api.patchStatus;
  api.patchStatus = async (id, body) => { if (id === b.id) throw new Error('Portal error'); return realPatch(id, body); };
  // Someone records ₹1 on the third order between its status change and our payment.
  const realGet = api.getOrder; let raced = false;
  api.getOrder = async id => { const o = await realGet(id); if (id === c.id && o.status === 'delivered' && !raced) { raced = true; const d = fp.db.get(id); d.balanceInPaise -= 100; d.paidInPaise += 100; d.payments.push({ id: 'x', amountInPaise: 100, method: 'cash', status: 'paid', paidAt: '', createdAt: '' }); return realGet(id); } return o; };
  const res = await Core.executePlan(plan, api);
  const r = id => res.find(x => x.id === id);
  assert.deepEqual([r(a.id).status, r(a.id).pay], ['ok', 'ok']);
  assert.deepEqual([r(b.id).status, r(b.id).pay], ['error', 'skipped']);
  assert.deepEqual([r(c.id).status, r(c.id).pay, !!r(c.id).balanceChanged], ['ok', 'error', true]);
  assert.equal(fp.db.get(c.id).payments.filter(p => p.method === 'upi').length, 0, 'nothing paid after the balance changed');
  assert.equal(fp.db.get(b.id).status, 'ready_for_delivery');
  assert.deepEqual(fp.audit(), []);
});

test('bulk text exists in English and Hindi', () => {
  const I18N = require('../extension/i18n.js');
  const keys = ['bulk', 'bulkTitle', 'bulkList', 'bulkHint', 'nSel', 'selClear', 'bto', 'bulkPayNote', 'backTitle', 'backHint', 'bulkSum', 'movesBack',
    'unchanged', 'closedSkip', 'printingN', 'printedN', 'printFailed', 'backToList', 'checking', 'printBills', 'printTags'];
  for (const l of ['en', 'hi']) for (const k of keys) assert.ok(I18N[l][k], `${l}.${k}`);
  for (const l of ['en', 'hi']) assert.deepEqual(Object.keys(I18N[l].bto), ['proc', 'ready', 'deliv']);
  assert.equal(I18N.en.nSel(3), '<b>3</b> selected');
  assert.equal(I18N.en.nSel('<x>'), '<b>0</b> selected', 'count is always a number');
});
