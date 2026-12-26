'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Core = require('../extension/core.js');
const Api = require('../extension/api.js');
const Agent = require('../extension/agent.js');
const Fake = require('./fakeportal.js');

const setup = (faults) => { const fp = Fake.create({ faults }); return { fp, api: Api.create(fp.fetch) }; };
const lock = { run: fn => fn() };
const writes = fp => fp.log.filter(l => /^(PATCH|POST) \/orders/.test(l));

async function planFor(api, challans, sel, method = 'cash') {
  const orders = await api.listOpen();
  const items = challans.map((c, i) => ({ order: orders.find(o => o.challan === c && !(c === '00412' && o.name === 'Sample Customer F')), ...sel[i] }));
  return Core.buildPlan({ customer: Core.customers(items.map(i => i.order))[0], items, method });
}

test('api.listOpen pages through every open status and keeps only open orders', async () => {
  const { fp, api } = setup();
  const orders = await api.listOpen();
  assert.equal(orders.length, [...fp.db.values()].filter(o => Core.OPEN_STATUSES.includes(o.status)).length);
  assert.ok(orders.every(Core.isOpen));
  assert.ok(fp.log.every(l => !/pageSize=(\d{4,}|[2-9]\d\d|1\d[1-9])/.test(l)));
});

test('status first, then one payment per order, with the per-order key', async () => {
  const { fp, api } = setup();
  const plan = await planFor(api, ['00412', '00418'], [{ to: 'deliv', amt: 54000 }, { to: 'deliv', amt: 12000 }]);
  const res = await Core.executePlan(plan, api);
  assert.deepEqual(res.map(r => [r.status, r.pay, r.paidPaise, r.balAfterPaise]), [['ok', 'ok', 54000, 0], ['ok', 'ok', 12000, 0]]);
  const w = writes(fp);
  assert.deepEqual(w.map(l => l.split(' ')[0]), ['PATCH', 'POST', 'PATCH', 'POST'], 'status before payment for each order');
  assert.deepEqual([...fp.keys.keys()], plan.items.map(Core.idemKey));
  assert.deepEqual(fp.audit(), []);
  const o = fp.db.get(plan.items[0].id);
  assert.equal(o.status, 'delivered');
  assert.equal(o.payments.at(-1).method, 'cash');
});

test('a picked-up order walks processing -> ready -> delivered, then is paid', async () => {
  const { fp, api } = setup();
  const plan = await planFor(api, ['00480'], [{ to: 'deliv', amt: 30000 }]);
  assert.deepEqual(plan.items[0].steps, ['processing', 'ready_for_delivery', 'delivered']);
  const res = await Core.executePlan(plan, api);
  assert.deepEqual([res[0].status, res[0].pay], ['ok', 'ok']);
  assert.deepEqual(writes(fp).map(l => l.split(' ')[0]), ['PATCH', 'PATCH', 'PATCH', 'POST']);
  assert.equal(fp.db.get(plan.items[0].id).status, 'delivered');
  const again = await Core.executePlan(plan, api);          // re-run: nothing more is written
  assert.equal(again[0].status, 'ok');
  assert.equal(writes(fp).length, 4);
  assert.deepEqual(fp.audit(), []);
});

test('a walk stops at the first step that fails and skips the payment', async () => {
  const { fp, api } = setup();
  const plan = await planFor(api, ['00480'], [{ to: 'deliv', amt: 30000 }]);
  const realPatch = api.patchStatus;
  let n = 0;
  api.patchStatus = async (id, body) => { if (++n === 2) throw new Error('Portal error'); return realPatch(id, body); };
  const res = await Core.executePlan(plan, api);
  assert.equal(res[0].status, 'error');
  assert.equal(res[0].reached, 'processing');
  assert.equal(res[0].pay, 'skipped');
  assert.equal(fp.db.get(plan.items[0].id).status, 'processing');
  assert.equal(fp.keys.size, 0);
});

test('running the same plan twice never pays twice', async () => {
  const { fp, api } = setup();
  const plan = await planFor(api, ['00455'], [{ to: 'deliv', amt: 41000 }], 'upi');
  await Core.executePlan(plan, api);
  const again = await Core.executePlan(plan, api);
  assert.equal(again[0].status, 'ok');
  assert.equal(again[0].pay, 'ok');
  assert.equal(again[0].already, true);
  const o = fp.db.get(plan.items[0].id);
  assert.equal(o.payments.filter(p => p.method === 'upi').length, 1);
  assert.equal(o.balanceInPaise, 0);
  assert.deepEqual(fp.audit(), []);
});

test('a lost payment reply is recovered by retry without a second payment', async () => {
  const { fp, api } = setup({ payLost: 1 });
  const plan = await planFor(api, ['00455'], [{ to: null, amt: 41000 }], 'upi');
  const res = await Core.executePlan(plan, api);
  assert.equal(res[0].pay, 'error');
  const r = await Core.retryPayment(plan, res, plan.items[0].code, api);
  assert.equal(r.pay, 'ok');
  assert.equal(r.already, true);
  assert.equal(fp.db.get(plan.items[0].id).payments.length, 1);
  assert.deepEqual(fp.audit(), []);
});

test('a failed payment is reported, retried with the same key, and nothing is charged twice', async () => {
  const { fp, api } = setup({ payFail: 1 });
  const plan = await planFor(api, ['00412', '00418'], [{ to: 'deliv', amt: 54000 }, { to: null, amt: 5000 }]);
  const res = await Core.executePlan(plan, api);
  assert.deepEqual(res.map(r => [r.status, r.pay]), [['ok', 'error'], ['none', 'error']], 'partial failure: status applied, payments failed');
  assert.match(res[0].payErr, /Payment service unavailable/);
  assert.equal(fp.db.get(plan.items[0].id).status, 'delivered');
  assert.equal(fp.log.filter(l => l.startsWith('POST /orders')).length, 2, 'one attempt per order');
  assert.equal(fp.db.get(plan.items[0].id).payments.length, 0);
  assert.deepEqual(fp.audit(), []);
});

test('retry after the portal recovers pays exactly once', async () => {
  const faults = { payFail: 1 };
  const fp = Fake.create({ faults }), api = Api.create(fp.fetch);
  const plan = await planFor(api, ['00455'], [{ to: null, amt: 41000 }]);
  const res = await Core.executePlan(plan, api);
  assert.equal(res[0].pay, 'error');
  faults.payFail = 0;                                          // portal is back
  await Core.retryPayment(plan, res, plan.items[0].code, api);
  await Core.retryPayment(plan, res, plan.items[0].code, api); // a second click is a no-op (already ok)
  assert.equal(res[0].pay, 'ok');
  assert.equal(fp.db.get(plan.items[0].id).payments.length, 1);
  assert.deepEqual([...fp.keys.keys()], [Core.idemKey(plan.items[0])]);
  assert.deepEqual(fp.audit(), []);
});

test('balance changed after confirm: no payment, clear message', async () => {
  const { fp, api } = setup();
  const plan = await planFor(api, ['00418'], [{ to: null, amt: 12000 }]);
  const o = fp.db.get(plan.items[0].id);
  o.payments.push({ amountInPaise: 2000, method: 'cash', status: 'paid', paidAt: 'x' }); o.balanceInPaise -= 2000; o.paidInPaise += 2000;  // someone paid at the counter
  const res = await Core.executePlan(plan, api);
  assert.equal(res[0].pay, 'error');
  assert.equal(res[0].balanceChanged, true);
  assert.match(res[0].payErr, /Balance changed since confirm/);
  assert.equal(fp.keys.size, 0, 'no payment request was sent');
  const r = await Core.retryPayment(plan, res, plan.items[0].code, api);
  assert.equal(fp.keys.size, 0, 'retry does not pay a changed balance either');
  assert.equal(r.pay, 'error');
});

test('a status change the portal rejects skips that order\'s payment', async () => {
  const { fp, api } = setup();
  const plan = await planFor(api, ['00455'], [{ to: 'deliv', amt: 41000 }]);
  fp.db.get(plan.items[0].id).status = 'processing';      // moved back meanwhile
  const res = await Core.executePlan(plan, api);
  assert.equal(res[0].status, 'error');
  assert.match(res[0].statusErr, /does not allow processing -> delivered/);
  assert.equal(res[0].pay, 'skipped');
  assert.equal(writes(fp).length, 0);
  assert.deepEqual(fp.audit(), []);
});

test('api: signed-out and portal errors are typed; refresh is tried once', async () => {
  let calls = 0;
  const api = Api.create(async (url) => { calls++; return { status: 401, ok: false, json: async () => ({}) }; });
  await assert.rejects(api.listOpen(), { code: 'signed_out' });
  const api2 = Api.create(async () => ({ status: 500, ok: false, json: async () => ({ success: false, error: { message: 'boom' } }) }));
  await assert.rejects(api2.getOrder('x'), { code: 'portal', message: 'boom' });
  const api3 = Api.create(async () => ({ status: 200, ok: true, json: async () => ({ success: true, data: { id: 1 } }) }));
  await assert.rejects(api3.getOrder('x'), { code: 'bad_response' });
  await assert.rejects(Api.create(async () => { throw new Error('offline'); }).getOrder('x'), { code: 'network' });
  await assert.rejects(api3.postPayment('x', {}, ''), { code: 'no_idempotency_key' });
  assert.ok(calls >= 2);
});

/* ---------- Agent commands ---------- */
const agentCtx = api => { const printed = []; return { api, lock, printBills: async b => { printed.push(b); return { via: 'raw', printer: 'Stub' }; }, onChanged: () => {}, printed }; };

test('agent apply is a dry run unless confirm is set', async () => {
  const { fp, api } = setup();
  const ctx = agentCtx(api);
  const r = await Agent.run(ctx, 'apply', { orders: ['455'], to: 'delivered', collect: 'full', method: 'cash', confirm: false });
  assert.equal(r.ok, true);
  assert.equal(r.data.dryRun, true);
  assert.equal(r.data.plan.collectPaise, 41000);
  assert.equal(writes(fp).length, 0, 'dry run made no write');
  const c = await Agent.run(ctx, 'apply', { orders: ['455'], to: 'delivered', collect: 'full', method: 'cash', confirm: true, print: true });
  assert.equal(c.ok, true);
  assert.equal(c.data.failed, 0);
  assert.match(c.data.receipt, /PAID \(Cash\)\s+₹410\.00/);
  assert.equal(ctx.printed.length, 1, 'one print call');
  assert.equal(ctx.printed[0].length, 1, 'one final bill per paid order');
  const bill = ctx.printed[0][0];
  assert.deepEqual([bill.paidPaise, bill.balPaise, bill.method, bill.challan], [41000, 0, 'cash', '00455'], 'bill reflects the payment just recorded');
  assert.equal(c.data.printedVia, 'raw');
  assert.deepEqual(writes(fp).map(l => l.split(' ')[0]), ['PATCH', 'POST']);
});

test('agent apply --print: a bill also prints when an order is set to Ready to pick up (shows what is due)', async () => {
  const { api } = setup();
  const ctx = agentCtx(api);
  const r = await Agent.run(ctx, 'apply', { orders: ['431'], to: 'ready', confirm: true, print: true });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.data.printedVia, 'raw');
  const [bill] = ctx.printed[0];
  assert.deepEqual([bill.challan, bill.paidPaise, bill.balPaise, bill.method], ['00431', 0, 26000, null]);
  assert.match(Core.billText(Core.billLines(bill)), /^Status: UNPAID +Bal: Rs\. 260\.00$/m);
  const quiet = await Agent.run(ctx, 'apply', { orders: ['440'], to: 'ready', confirm: true });
  assert.equal(quiet.data.printed, false, 'no --print, no bill');
  assert.equal(ctx.printed.length, 1);
});

test('agent apply refuses unsafe requests', async () => {
  const { fp, api } = setup();
  const ctx = agentCtx(api);
  const err = async (args, code) => { const r = await Agent.run(ctx, 'apply', { confirm: true, ...args }); assert.equal(r.ok, false, JSON.stringify(r)); assert.equal(r.error.code, code); };
  await err({ orders: ['418'], collect: '120.01', method: 'cash' }, 'amount_exceeds_balance');
  await err({ orders: ['471'], to: 'ready' }, 'transition_not_allowed');
  await err({ orders: ['412'], to: 'delivered' }, 'ambiguous_order');
  await err({ orders: ['9826012345'], to: 'delivered' }, 'bad_order');
  await err({ orders: ['98270'], to: 'delivered' }, 'bad_order');
  await err({ orders: ['00300'], to: 'delivered' }, 'order_not_found');
  await err({ orders: ['455', '466'], to: 'ready' }, 'orders_span_customers');
  await err({ orders: ['455'], collect: '10', method: 'card' }, 'bad_method');
  await err({ orders: [] }, 'bad_args');
  assert.equal(writes(fp).length, 0);
});

test('agent status, list, find and print', async () => {
  const { api } = setup();
  const ctx = agentCtx(api);
  const s = await Agent.run(ctx, 'status', {});
  assert.equal(s.data.signedIn, true);
  assert.equal(s.data.store.storeCode, 'DEMO01');
  assert.equal(s.data.open.ready_for_delivery, 4);
  const l = await Agent.run(ctx, 'list', { status: 'processing' });
  assert.ok(l.data.orders.length && l.data.orders.every(o => o.status === 'processing'));
  assert.deepEqual(l.data.orders.find(o => o.challan === '00431').allowed, ['ready', 'delivered']);
  const f = await Agent.run(ctx, 'find', { query: '98260 12345' });
  assert.equal(f.data.kind, 'customer');
  assert.equal(f.data.customer.name, 'Sample Customer A');
  assert.equal(f.data.orders.length, 4);
  assert.equal((await Agent.run(ctx, 'find', { query: '00000' })).data.kind, 'none');
  assert.equal((await Agent.run(ctx, 'find', { query: '412' })).data.kind, 'many');
  const unpaid = await Agent.run(ctx, 'print', { orders: ['455'], textOnly: true });
  assert.match(unpaid.data.receipt, /^Status: UNPAID {19}Bal: Rs\. 410\.00$/m);
  await Agent.run(ctx, 'apply', { orders: ['455'], collect: '100', method: 'upi', confirm: true });
  const p = await Agent.run(ctx, 'print', { orders: ['455'], textOnly: true });
  assert.match(p.data.receipt, /^Status: PARTLY PAID \(UPI\) {8}Bal: Rs\. 310\.00$/m);
  assert.match(p.data.receipt, /^Paid {38}100\.00$/m);
  assert.match(p.data.receipt, /^SUIT 2PC \(DRY CLEAN\) {5}1 {5}410\.00 {5}410\.00$/m, 'Wt/Qty from the portal');
  assert.ok(p.data.receipt.split('\n').every(l => l.length <= 48), 'nothing past 48 columns');
  assert.equal(ctx.printed.length, 0, '--text does not print');
  const sent = await Agent.run(ctx, 'print', { orders: ['455', 'DEMO01-00406'] });
  assert.equal(sent.ok, true, JSON.stringify(sent));
  assert.deepEqual([sent.data.printedVia, sent.data.bills, ctx.printed[0].length], ['raw', 1, 1], 'same order named twice prints once');
  const noPrinter = await Agent.run({ api }, 'print', { orders: ['455'] });
  assert.equal(noPrinter.error.code, 'print_unavailable');
  const failed = await Agent.run({ api, printBills: async () => ({ via: null, error: { code: 'printer_not_configured', message: 'No receipt printer set' } }) }, 'print', { orders: ['455'] });
  assert.equal(failed.error.code, 'printer_not_configured');
  const signedOut = await Agent.run({ api: Api.create(async () => ({ status: 401, ok: false, json: async () => ({}) })) }, 'status', {});
  assert.equal(signedOut.data.signedIn, false);
});
