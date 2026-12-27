/* New orders: item enum, row checks, CSV/JSON input, request body, duplicate challans, execution and the agent
 * command against a fake portal. All data here is made up (no real customers, store or pricelist ids). */
'use strict';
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
  { id: 'pl-tshirt-kids', service: 'steam_ironing', category: 'Kids', name: 'T-Shirt', pricingType: 'fixed', unit: 'item', priceInPaise: 1900 },
  { id: 'pl-choli', service: 'dry_cleaning', category: 'Women', name: 'Choli+Lehanga+Dupatta', pricingType: 'fixed', unit: 'item', priceInPaise: 49900 },
  { id: 'pl-wf', service: 'laundry', category: 'Laundry', name: 'Wash & Fold', pricingType: 'variable', unit: 'kg', priceInPaise: 8900 },
  { id: 'pl-starch', service: 'starch', category: 'Starch', name: 'Starch', pricingType: 'fixed', unit: 'item', priceInPaise: 0 },
  { id: 'pl-sofa', service: 'home_cleaning', category: 'Home Service', name: 'Sofa Cleaning', pricingType: 'fixed', unit: 'seat', priceInPaise: 23500 },
];
const CAT = Orders.catalog(PRICELIST);
const row = o => ({ challan: '1201', name: 'Test Person', phone: '9800000001', items: [{ item: 'steam_ironing/men/shirt', qty: 3 }], ...o });
const check = (rows, cat = CAT) => Orders.checkRows(rows, cat, { now: NOW });
const codes = r => r.errors.map(e => e.code);

/* ---------- Item enum ---------- */
test('catalog: keys are service/category/name slugs, unique, with input kind and supported flag', () => {
  assert.deepEqual(CAT.items.map(i => i.key), [
    'dry_cleaning/men/shirt', 'dry_cleaning/women/choli-plus-lehanga-plus-dupatta', 'home_cleaning/home-service/sofa-cleaning', 'laundry/laundry/wash-and-fold',
    'starch/starch/starch', 'steam_ironing/kids/t-shirt', 'steam_ironing/men/shirt']);
  const wf = CAT.byKey.get('laundry/laundry/wash-and-fold');
  assert.equal(wf.input, 'kg+pieces'); assert.equal(wf.supported, true);
  assert.equal(CAT.byKey.get('starch/starch/starch').supported, false, 'zero price / starch not orderable');
  assert.equal(CAT.byKey.get('home_cleaning/home-service/sofa-cleaning').supported, false, 'home cleaning not orderable');
  assert.equal(Orders.findItem(CAT, 'pl-shirt-dc').key, 'dry_cleaning/men/shirt', 'the pricelist id works too');
  assert.equal(Orders.findItem(CAT, ' Steam_Ironing/Men/Shirt ').id, 'pl-shirt-si', 'keys are case-insensitive');
  // A collision (never seen live) still yields unique keys.
  const c2 = Orders.catalog([...PRICELIST, { ...PRICELIST[0], id: 'pl-dupe-0001' }]);
  assert.equal(new Set(c2.items.map(i => i.key)).size, c2.items.length);
  assert.throws(() => Orders.catalog([{ id: 1 }]), e => e.code === 'bad_response');
  assert.throws(() => Orders.catalog({}), e => e.code === 'bad_response');
});

test('suggest: closest supported keys, same service first, never unsupported ones', () => {
  assert.deepEqual(Orders.suggest(CAT, 'steam_ironing/men/shrt').slice(0, 1), ['steam_ironing/men/shirt']);
  assert.ok(Orders.suggest(CAT, 'shirt').includes('dry_cleaning/men/shirt') && Orders.suggest(CAT, 'shirt').includes('steam_ironing/men/shirt'));
  assert.equal(Orders.suggest(CAT, 'wash fold')[0], 'laundry/laundry/wash-and-fold');
  assert.ok(!Orders.suggest(CAT, 'starch').includes('starch/starch/starch'));
});

/* ---------- Row validation ---------- */
test('checkRows: a valid order gets lines, totals, the default due date and a normalised phone', () => {
  const [r] = check([row({ phone: '+91 98000 00001', items: [{ item: 'steam_ironing/men/shirt', qty: 3 }, { item: 'laundry/laundry/wash-and-fold', kg: 2.5, pieces: 12 }] })]);
  assert.deepEqual(r.errors, []);
  assert.equal(r.phone, '9800000001');
  assert.equal(r.due, '2026-12-29', 'today (India) + 3');
  assert.deepEqual(r.lines.map(l => l.amountPaise), [4500, 22250]);
  assert.equal(r.subtotalPaise, 26750); assert.equal(r.pieces, 15);
  assert.equal(check([row({ phone: '09800000001' })])[0].phone, '9800000001');
});

test('checkRows: every field rule reports a stable code and field', () => {
  const bad = [
    [{ challan: '' }, 'missing_challan'], [{ challan: 'x'.repeat(41) }, 'bad_field'], [{ challan: 'a\tb' }, 'bad_field'],
    [{ name: '  ' }, 'missing_name'], [{ phone: '' }, 'missing_phone'], [{ phone: '12345' }, 'bad_phone'], [{ phone: '5800000001' }, 'bad_phone'],
    [{ due: '2026-12-25' }, 'bad_due'], [{ due: '2026-02-30' }, 'bad_due'], [{ due: '29/12/2026' }, 'bad_due'], [{ due: '2027-12-01' }, 'bad_due'],
    [{ items: [] }, 'missing_items'], [{ items: 'shirt' }, 'missing_items'], [{ items: Array(51).fill({ item: 'steam_ironing/men/shirt', qty: 1 }) }, 'too_many_items'],
    [{ items: [{ item: 'steam_ironing/men/shrt', qty: 1 }] }, 'unknown_item'],
    [{ items: [{ item: 'starch/starch/starch', qty: 1 }] }, 'bad_description'],          // typed: needs description and price
    [{ items: [{ item: 'starch/starch/starch', qty: 1, description: 'Saree', price: '0' }] }, 'bad_price'],
    [{ items: [{ item: 'dry_cleaning/men/shirt', qty: 1, description: 'x', price: '5' }] }, 'bad_item'],
    [{ items: [{ item: 'steam_ironing/men/shirt', qty: 0 }] }, 'bad_quantity'], [{ items: [{ item: 'steam_ironing/men/shirt', qty: 1.5 }] }, 'bad_quantity'],
    [{ items: [{ item: 'steam_ironing/men/shirt', kg: 2, pieces: 3 }] }, 'bad_quantity'],
    [{ items: [{ item: 'laundry/laundry/wash-and-fold', qty: 2 }] }, 'bad_quantity'],
    [{ items: [{ item: 'laundry/laundry/wash-and-fold', kg: 2.555, pieces: 3 }] }, 'bad_quantity'],
    [{ items: [{ item: 'laundry/laundry/wash-and-fold', kg: 2 }] }, 'bad_quantity'],
    [{ items: [{ item: 'steam_ironing/men/shirt', qty: 1 }, { item: 'pl-shirt-si', qty: 2 }] }, 'duplicate_item'],
    [{ items: [{ item: 'steam_ironing/men/shirt', qty: 1, colour: 'red' }] }, 'unknown_field'], [{ extra: 1 }, 'unknown_field'],
    [{ items: ['steam_ironing/men/shirt=1'] }, 'bad_item'],
  ];
  for (const [o, code] of bad) assert.ok(codes(check([row(o)])[0]).includes(code), `${JSON.stringify(o).slice(0, 80)} -> ${code}, got ${codes(check([row(o)])[0])}`);
  const unk = check([row({ items: [{ item: 'steam_ironing/men/shrt', qty: 1 }] })])[0].errors[0];
  assert.equal(unk.field, 'items[0].item'); assert.equal(unk.suggestions[0], 'steam_ironing/men/shirt'); assert.match(unk.message, /did you mean steam_ironing\/men\/shirt/);
  assert.deepEqual(check([row({ due: '2026-12-26' })])[0].errors, [], 'today is fine');
  assert.deepEqual(check(['x'])[0].errors.map(e => e.code), ['bad_row']);
  assert.throws(() => check([]), e => e.code === 'bad_args');
  assert.throws(() => check(Array(201).fill(row())), e => e.code === 'too_many_rows');
});

test('duplicate challans inside the input are refused (leading zeros and case ignored); the first use stays valid', () => {
  const rs = check([row({ challan: '455' }), row({ challan: '0455' }), row({ challan: 'a-7' }), row({ challan: 'A-7' }), row({ challan: '456' })]);
  assert.deepEqual(rs.map(codes), [[], ['challan_duplicate_in_input'], [], ['challan_duplicate_in_input'], []]);
  assert.match(rs[1].errors[0].message, /row 1/);
  assert.equal(Orders.challanKey('000'), '0');
});

test('applyPortal: challans already in the portal are refused; customers are reused by phone with the portal name', () => {
  const rs = Orders.applyPortal(check([
    row({ challan: '300', phone: '9800000001', name: 'Asha' }),
    row({ challan: '301', phone: '9800000002', name: 'Ravi K' }),
    row({ challan: '302', phone: '9800000003', name: 'New One' }),
    row({ challan: '303', phone: '9800000003', name: 'Other Name' }),
  ]), { existing: { 300: [{ code: 'DEMO-00001', status: 'delivered' }] }, customers: { 9800000001: null, 9800000002: { name: 'Ravi Kumar', orderCount: 4 }, 9800000003: null } });
  assert.deepEqual(codes(rs[0]), ['challan_exists']); assert.match(rs[0].errors[0].message, /DEMO-00001 \(delivered\)/);
  assert.deepEqual(rs[1].customer, { existing: true, name: 'Ravi Kumar', orders: 4 });
  assert.deepEqual(rs[1].warnings.map(w => w.code), ['name_differs']);
  assert.deepEqual(rs[2].customer, { existing: false, name: 'New One' });
  assert.equal(rs[3].customer.name, 'New One', 'same phone later in the file -> same customer');
  assert.deepEqual(rs[3].warnings.map(w => w.code), ['name_differs']);
  assert.deepEqual(codes(rs[1]), [], 'a name difference is a warning, not an error');
});

/* ---------- Plan / request ---------- */
test('body: exactly the fields the portal New Order screen sends for a walk-in, pay later', () => {
  const [r] = Orders.applyPortal(check([row({ notes: 'starch light', due: '2026-12-30', items: [{ item: 'laundry/laundry/wash-and-fold', kg: 2.5, pieces: 12 }, { item: 'steam_ironing/men/shirt', qty: 3 }, { item: 'dry_cleaning/men/shirt', qty: 1 }] })]), { existing: {}, customers: {} });
  assert.deepEqual(Orders.body(r, { gstMode: 'no_gst' }), {
    items: [{ serviceItemId: 'pl-wf', quantity: 1, estimatedQuantity: 2.5, garmentCount: 12 }, { serviceItemId: 'pl-shirt-si', quantity: 3 }, { serviceItemId: 'pl-shirt-dc', quantity: 1 }],
    challanAutoAssign: false, challanNumber: '1201', orderMode: 'walk_in', pickupMode: 'walk_in',
    scheduledDeliveryAt: '2026-12-30T12:30:00.000Z', serviceTypes: ['laundry', 'dry_cleaning', 'steam_ironing'], serviceType: 'laundry',
    walkInCustomer: { name: 'Test Person', phone: '9800000001' }, deliveryPreference: 'pickup', express: { enabled: false },
    payment: { method: 'cash', mode: 'pay_later' }, notes: 'starch light',
  });
  assert.equal(Orders.body(r, { gstMode: 'inclusive' }).gstMode, 'inclusive');
  assert.ok(!('notes' in Orders.body(check([row()])[0], {})));
});

test('idemKey: stable for the same order, different for another challan or content', () => {
  const [a] = check([row()]), [b] = check([row({ challan: '1202' })]), [c] = check([row({ items: [{ item: 'steam_ironing/men/shirt', qty: 4 }] })]);
  const k = r => Orders.idemKey('DEMO01', r, Orders.body(r, {}));
  assert.equal(k(a), k(check([row()])[0]));
  assert.notEqual(k(a), k(b)); assert.notEqual(k(a), k(c));
  assert.match(k(a), /^mcq-order-demo01-1201-[0-9a-f]{8}$/);
});

test('rowView/totals: totals count only valid rows', () => {
  const rs = Orders.applyPortal(check([row(), row({ challan: '1202', phone: 'x' })]), { existing: {}, customers: {} });
  assert.deepEqual(Orders.totals(rs), { rows: 2, valid: 1, invalid: 1, pieces: 3, subtotalPaise: 4500, totalPaise: 4500, paidNowPaise: 0 });
  const v = Orders.rowView(rs[0]);
  assert.deepEqual(v.lines, [{ item: 'steam_ironing/men/shirt', name: 'Shirt', qty: 3, unitPaise: 1500, amountPaise: 4500 }]);
  assert.equal(v.customer.phone, '98000 00001'); assert.equal(v.status, 'ok');
  assert.equal(Orders.rowView(rs[1]).status, 'invalid');
});

/* ---------- Execution ---------- */
function fakeApi({ failOn = [], existing = {} } = {}) {
  const posts = [], used = { ...existing };
  return {
    posts, used,
    async createOrder(b, key) {
      posts.push({ b, key });
      if (failOn.includes(b.challanNumber)) throw Object.assign(new Error('Validation failed'), { code: 'portal' });
      const n = posts.length; used[Orders.challanKey(b.challanNumber)] = [{ code: `DEMO-${n}`, status: 'picked_up' }];
      return { id: `ord-${n}`, orderCode: `DEMO-${n}`, totalInPaise: b.items.length * 100 };
    },
  };
}
const valid = (...cs) => Orders.applyPortal(check(cs.map(c => row({ challan: c }))), { existing: {}, customers: {} });

test('create: stops at the first failure unless continueOnError; invalid rows are never sent; recheck refuses a challan used meanwhile', async () => {
  let api = fakeApi({ failOn: ['2'] });
  let res = await Orders.create(valid('1', '2', '3'), api, { store: { storeCode: 'D' } });
  assert.deepEqual(res.map(r => r.result), ['created', 'failed', 'not_run']);
  assert.equal(api.posts.length, 2); assert.equal(res[0].orderCode, 'DEMO-1'); assert.equal(res[1].error.code, 'portal');
  api = fakeApi({ failOn: ['2'] });
  res = await Orders.create(valid('1', '2', '3'), api, { continueOnError: true });
  assert.deepEqual(res.map(r => r.result), ['created', 'failed', 'created']);
  const mixed = Orders.applyPortal(check([row({ challan: '1' }), row({ challan: '2', phone: 'bad' }), row({ challan: '3' })]), { existing: {}, customers: {} });
  api = fakeApi();
  res = await Orders.create(mixed, api, { continueOnError: true });
  assert.deepEqual(res.map(r => r.result), ['created', 'invalid', 'created']);
  assert.deepEqual(api.posts.map(p => p.b.challanNumber), ['1', '3']);
  api = fakeApi();
  res = await Orders.create(valid('1', '2'), api, { recheck: async c => c === '2' ? [{ code: 'DEMO-X', status: 'picked_up' }] : [] });
  assert.deepEqual(res.map(r => r.result), ['created', 'failed']); assert.equal(res[1].error.code, 'challan_exists');
  assert.equal(api.posts.length, 1);
  assert.ok(api.posts.every(p => /^mcq-order-/.test(p.key)), 'every POST has an Idempotency-Key');
});

/* ---------- Agent command against a fake portal ---------- */
function fakePortal(seed = {}) {
  const orders = (seed.orders || []).slice(), customers = (seed.customers || []).slice(), posts = [];
  const api = {
    posts, orders,
    async store() { return { id: 'store-1', storeName: 'Demo Store', storeCode: 'DEMO01', gstMode: 'no_gst' }; },
    async pricelist() { return PRICELIST; },
    async customers(q) { return customers.filter(c => c.phone.includes(q)); },
    searches: 0, listings: 0,
    async allChallans() { api.listings++; return orders.map(o => ({ code: o.orderCode, status: o.status, challan: o.challanNumber })); },
    // Like the portal: substring match, 2+ characters, at most 50 rows (filler orders can push the real one out).
    async ordersWithChallan(q, same) {
      api.searches++;
      if (q.length < 2) return { orders: [], complete: false };
      const hits = orders.filter(o => String(o.challanNumber).includes(q) || String(o.phone || '').includes(q)).slice(0, 50);
      return { complete: hits.length < 50, orders: hits.filter(o => same(o.challanNumber)).map(o => ({ code: o.orderCode, status: o.status })) };
    },
    async createOrder(b, key) {
      if (posts.some(p => p.key === key)) return orders.find(o => o.key === key);          // Idempotency-Key replay
      posts.push({ b, key });
      const o = { id: `ord-${posts.length}`, orderCode: `DEMO01-${String(posts.length).padStart(5, '0')}`, challanNumber: b.challanNumber, status: 'picked_up', key, totalInPaise: 0 };
      orders.push(o);
      if (!customers.some(c => c.phone.endsWith(b.walkInCustomer.phone))) customers.push({ name: b.walkInCustomer.name, phone: '+91' + b.walkInCustomer.phone, orderCount: 1 });
      return o;
    },
  };
  return api;
}
const ctxFor = api => ({ api, lock: { run: fn => fn() }, changed: 0, onChanged() { this.changed++; } });

test('agent create-orders: dry run reads only; confirm creates; re-running the same import creates nothing new', async () => {
  const api = fakePortal({ orders: [{ orderCode: 'DEMO01-00009', challanNumber: '0700', status: 'delivered' }], customers: [{ name: 'Old Customer', phone: '+919800000009', orderCount: 2 }] });
  const rows = [row({ challan: '701' }), row({ challan: '702', phone: '9800000009', name: 'Old Cust' }), row({ challan: '703', items: [{ item: 'laundry/laundry/wash-and-fold', kg: 1.25, pieces: 6 }] })];
  const ctx = ctxFor(api);
  const dry = await Agent.handle(ctx, 'create-orders', { rows });
  assert.equal(dry.dryRun, true); assert.equal(api.posts.length, 0, 'dry run never writes');
  assert.deepEqual(dry.totals, { rows: 3, valid: 3, invalid: 0, pieces: 12, subtotalPaise: 4500 + 4500 + 11125, totalPaise: 4500 + 4500 + 11100, paidNowPaise: 0 }, 'totals round to the rupee per order, as the portal does');
  assert.equal(dry.rows[1].customer.existing, true); assert.equal(dry.rows[1].customer.name, 'Old Customer');
  const done = await Agent.handle(ctx, 'create-orders', { rows, confirm: true });
  assert.equal(done.created, 3); assert.equal(done.failed, 0); assert.equal(api.posts.length, 3); assert.equal(ctx.changed, 1);
  assert.equal(api.posts[1].b.walkInCustomer.name, 'Old Customer', 'existing customer reused by phone');
  const again = await Agent.handle(ctx, 'create-orders', { rows, confirm: true });
  assert.equal(again.refused, true); assert.equal(again.created, 0); assert.equal(api.posts.length, 3, 'nothing new on a re-run');
  assert.deepEqual(again.rows.map(r => r.errors[0].code), ['challan_exists', 'challan_exists', 'challan_exists']);
  const resume = await Agent.handle(ctx, 'create-orders', { rows, confirm: true, continueOnError: true });
  assert.equal(resume.created, 0); assert.equal(api.posts.length, 3, '--continue-on-error does not bypass challan_exists');
});

test('agent create-orders: an existing challan (leading zeros) or any invalid row blocks the whole confirm unless continueOnError', async () => {
  const api = fakePortal({ orders: [{ orderCode: 'DEMO01-00001', challanNumber: '0455', status: 'cancelled' }] });
  const rows = [row({ challan: '800' }), row({ challan: '455' }), row({ challan: '801', items: [{ item: 'steam_ironing/men/sirt', qty: 1 }] })];
  const r = await Agent.handle(ctxFor(api), 'create-orders', { rows, confirm: true });
  assert.equal(r.refused, true); assert.equal(api.posts.length, 0);
  assert.deepEqual(r.results.map(x => x.result), ['not_run', 'invalid', 'invalid']);
  assert.equal(r.rows[1].errors[0].code, 'challan_exists'); assert.equal(r.rows[2].errors[0].code, 'unknown_item');
  const c = await Agent.handle(ctxFor(api), 'create-orders', { rows, confirm: true, continueOnError: true });
  assert.deepEqual(c.results.map(x => x.result), ['created', 'invalid', 'invalid']); assert.equal(api.posts.length, 1);
});

test('agent create-orders: short challans and full search pages fall back to reading every order', async () => {
  // 60 orders whose phone contains "12" fill the search's 50-row page, so a search for challan 12 cannot be trusted.
  const filler = Array.from({ length: 60 }, (_, i) => ({ orderCode: `DEMO01-F${i}`, challanNumber: String(90000 + i), phone: '98120000' + String(i).padStart(2, '0'), status: 'delivered' }));
  const api = fakePortal({ orders: [...filler, { orderCode: 'DEMO01-00012', challanNumber: '012', status: 'delivered' }, { orderCode: 'DEMO01-00007', challanNumber: '7', status: 'picked_up' }] });
  const dry = await Agent.handle(ctxFor(api), 'create-orders', { rows: [row({ challan: '12' }), row({ challan: '07' }), row({ challan: '13' })] });
  assert.deepEqual(dry.rows.map(r => r.errors.map(e => e.code)), [['challan_exists'], ['challan_exists'], []], 'found via the full listing');
  assert.equal(api.listings, 1, 'one full listing for the check');
  // The re-check before a create: short or cut-off searches use the full listing too.
  api.orders.push({ orderCode: 'DEMO01-00013', challanNumber: '13', status: 'picked_up' });      // used meanwhile
  const r = await Agent.handle(ctxFor(api), 'create-orders', { rows: [row({ challan: '13' })], confirm: true });
  assert.equal(r.refused, true, 'the fresh check already sees it');
  const late = fakePortal({ orders: filler });
  let n = 0; const orig = late.allChallans;
  late.allChallans = async () => (++n === 1 ? [] : [...await orig(), { code: 'DEMO01-LATE', status: 'picked_up', challan: '12' }]);
  const r2 = await Agent.handle(ctxFor(late), 'create-orders', { rows: [row({ challan: '12' })], confirm: true });
  assert.deepEqual(r2.results.map(x => [x.result, x.error && x.error.code]), [['failed', 'challan_exists']], 'recheck before POST: search page full -> full listing');
  assert.equal(late.posts.length, 0);
});

test('agent items: supported items by default, filters, --all', async () => {
  const api = fakePortal();
  const all = await Agent.handle(ctxFor(api), 'items', {});
  assert.equal(all.total, 6, 'list-priced items plus the typed starch line'); assert.ok(all.items.every(i => i.supported));
  assert.deepEqual(all.items.filter(i => i.typed).map(i => [i.key, i.typed, i.input]), [['starch/starch/starch', 'starch', 'qty+description+price']]);
  assert.deepEqual((await Agent.handle(ctxFor(api), 'items', { service: 'dry_cleaning' })).items.map(i => i.key), ['dry_cleaning/men/shirt', 'dry_cleaning/women/choli-plus-lehanga-plus-dupatta']);
  assert.deepEqual((await Agent.handle(ctxFor(api), 'items', { search: 'shirt' })).items.map(i => i.key), ['dry_cleaning/men/shirt', 'steam_ironing/kids/t-shirt', 'steam_ironing/men/shirt']);
  assert.equal((await Agent.handle(ctxFor(api), 'items', { all: true })).total, 7);
});

test('activity entries for new orders read as plain words in both languages', () => {
  const I18N = require('../extension/i18n.js');
  const ok = Agent.activityEntry('create-orders', { confirm: true, rows: [{ challan: '1' }] }, { ok: true, data: { created: 1, failed: 0, refused: false, totals: { rows: 1, invalid: 0 }, results: [{ orderCode: 'DEMO-1' }] } }, 1);
  assert.equal(ok.kind, 'orders'); assert.deepEqual(ok.codes, ['DEMO-1']);
  assert.equal(I18N.en.act(ok), 'Created 1 new order DEMO-1');
  const pv = Agent.activityEntry('create-orders', { rows: [{ challan: '7' }, { challan: '8' }] }, { ok: true, data: { totals: { rows: 2, invalid: 1 } } }, 1);
  assert.equal(I18N.en.act(pv), 'Checked 2 new orders 7, 8 · 1 with problems, nothing created');
  for (const e of [ok, pv]) assert.doesNotMatch(I18N.hi.act(e), /Agent request|एजेंट का अनुरोध/);
  assert.equal(I18N.en.act(Agent.activityEntry('items', {}, { ok: true, data: {} }, 1)), 'Looked at the price list');
});

/* ---------- CLI input ---------- */
test('item specs: KEY=QTY and KEY=KGkg:PIECES', () => {
  assert.deepEqual(Input.parseItemSpec('steam_ironing/men/shirt=3'), { item: 'steam_ironing/men/shirt', qty: 3 });
  assert.deepEqual(Input.parseItemSpec(' laundry/laundry/wash-and-fold = 2.5kg:12 '), { item: 'laundry/laundry/wash-and-fold', kg: 2.5, pieces: 12 });
  assert.deepEqual(Input.parseItemSpec('x=2.5 KG : 12 pcs'), { item: 'x', kg: 2.5, pieces: 12 });
  for (const bad of ['shirt', '=3', 'shirt=', 'shirt=-1', 'shirt=2.5', 'shirt=2kg', 'shirt=two']) assert.throws(() => Input.parseItemSpec(bad), Input.InputError, bad);
});

test('CSV: header, quotes, CRLF, BOM, blank lines, one order per line', () => {
  const csv = '\uFEFFchallan,name,phone,items,notes,due\r\n' +
    '1201,"Verma, Asha",98000 00001,"steam_ironing/men/shirt=3;laundry/laundry/wash-and-fold=2.5kg:12","say ""hi""",2026-12-30\r\n' +
    '\r\n1202,Ravi,9800000002,dry_cleaning/men/shirt=1,,\n';
  assert.deepEqual(Input.parseCsv(csv), [
    { challan: '1201', name: 'Verma, Asha', phone: '98000 00001', items: [{ item: 'steam_ironing/men/shirt', qty: 3 }, { item: 'laundry/laundry/wash-and-fold', kg: 2.5, pieces: 12 }], notes: 'say "hi"', due: '2026-12-30' },
    { challan: '1202', name: 'Ravi', phone: '9800000002', items: [{ item: 'dry_cleaning/men/shirt', qty: 1 }] },
  ]);
  assert.deepEqual(Input.parseCsv('items,phone,name,challan\nx=1,9800000001,A,7')[0], { items: [{ item: 'x', qty: 1 }], phone: '9800000001', name: 'A', challan: '7' }, 'any column order');
  assert.deepEqual(Input.parseCsv('challan,name,phone,items\n,A,9800000001,')[0], { challan: '', name: 'A', phone: '9800000001', items: [] }, 'empty required cells reach the row checks');
  for (const [bad, re] of [['', /empty/], ['challan,name,phone\n1,a,b', /missing column "items"/], ['challan,name,phone,items,colour\n', /unknown column/],
    ['challan,name,phone,items\n1,a,b,c=1,extra', /line 2: 5 fields/], ['challan,name,phone,items\n1,"a,b,c=1', /not closed/], ['challan,name,phone,items\n1,a,b,c', /line 2: item "c"/],
    ['challan,challan,name,phone,items\n', /twice/], ['challan,name,phone,items\n1,a"b,c,d=1', /quote inside/]]) assert.throws(() => Input.parseCsv(bad), re, JSON.stringify(bad));
  assert.throws(() => Input.parseCsv('challan,name,phone,items\n' + '1,a,9800000001,x=1\n'.repeat(201)), /at most 200/);
});

test('JSON input: array, { orders }, single order for new-order; file format from the extension', () => {
  const one = row();
  assert.deepEqual(Input.parseJson(JSON.stringify([one])), [one]);
  assert.deepEqual(Input.parseJson(JSON.stringify({ orders: [one] })), [one]);
  assert.deepEqual(Input.parseJson(JSON.stringify(one), { single: true }), [one]);
  for (const bad of ['{', '{}', '{"orders":[],"x":1}', '[]', '"x"']) assert.throws(() => Input.parseJson(bad), Input.InputError, bad);
  assert.throws(() => Input.parseJson('[1]', { single: true }), /one order object/);
  const files = { 'o.json': JSON.stringify([one]), 'o.csv': 'challan,name,phone,items\n1,a,9800000001,x=1', 'o.txt': '[]' };
  const rf = f => { if (!(f in files)) throw Object.assign(new Error('nope'), { code: 'ENOENT' }); return Buffer.from(files[f]); };
  assert.deepEqual(Input.readOrdersFile('o.json', null, rf), [one]);
  assert.equal(Input.readOrdersFile('o.csv', null, rf)[0].challan, '1');
  assert.throws(() => Input.readOrdersFile('o.txt', null, rf), /cannot tell the file format/);
  assert.throws(() => Input.readOrdersFile('o.txt', 'csv', rf), /unknown column "\[\]"/, '--format overrides the extension');
  assert.throws(() => Input.readOrdersFile('missing.json', null, rf), /cannot read missing.json: ENOENT/);
  assert.throws(() => Input.readOrdersFile('big.json', null, () => Buffer.alloc(600 * 1024)), /larger than/);
});

test('args: new-order / import-orders / items / schema', () => {
  const p = parse(['new-order', '--challan', '1201', '--name', 'Asha', '--phone', '9800000001', '--item', 'steam_ironing/men/shirt=3', '--item', 'laundry/laundry/wash-and-fold=2kg:9', '--due', '2026-12-30', '--json']);
  assert.deepEqual(p, { cmd: 'new-order', json: true, help: false, args: { confirm: false, rows: [{ challan: '1201', name: 'Asha', phone: '9800000001', due: '2026-12-30',
    items: [{ item: 'steam_ironing/men/shirt', qty: 3 }, { item: 'laundry/laundry/wash-and-fold', kg: 2, pieces: 9 }] }] } });
  assert.equal(parse(['new-order', '--input', '@o.json', '--confirm']).args.input, '@o.json');
  assert.equal(parse(['new-order', '--input', '@o.json', '--confirm']).args.confirm, true);
  for (const bad of [['new-order'], ['new-order', '--challan', '1', '--name', 'a', '--phone', '9800000001'], ['new-order', '--input', '{}', '--challan', '1'],
    ['new-order', '--challan', '1', '--name', 'a', '--phone', '9800000001', '--item', 'x'], ['new-order', '--input', '{}', '--confirm', '--dry-run'],
    ['import-orders'], ['import-orders', '--file', 'a.csv', '--format', 'xml'], ['import-orders', 'a.csv'], ['items', '--service', 'starch'], ['schema'], ['schema', 'apply']])
    assert.throws(() => parse(bad), UsageError, bad.join(' '));
  assert.deepEqual(parse(['import-orders', '--file', 'a.csv', '--continue-on-error', '--confirm']).args, { file: 'a.csv', format: null, confirm: true, continueOnError: true });
  assert.deepEqual(parse(['items', '--service', 'laundry', '--search', 'wash']).args, { all: false, service: 'laundry', search: 'wash' });
  assert.deepEqual(parse(['schema', 'new-order']).args, { kind: 'new-order' });
});

test('schema: new-order and import-orders describe the same row fields the checks accept', () => {
  const s = Orders.schema('new-order');
  assert.deepEqual(Object.keys(s.properties).sort(), Orders.ROW_FIELDS.slice().sort());
  assert.deepEqual(s.required, ['challan', 'name', 'phone', 'items']);
  const f = Orders.schema('import-orders');
  assert.equal(f.oneOf[0].items.properties.challan.maxLength, 40);
  assert.equal(f.oneOf[1].properties.orders.maxItems, Orders.MAX_ROWS);
});
