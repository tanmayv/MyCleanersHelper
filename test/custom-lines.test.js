'use strict';
/* Typed lines (the portal's "Custom Item", "Custom Home Cleaning" and "Starch Service"): a description and a price per
 * unit typed on the New Order screen, stored on the order as qty x unit price with the text in notes. mcq new-order
 * takes them as { item, qty, description, price }, and mcq rebill copies them unchanged. Sample data only. */
const test = require('node:test');
const assert = require('node:assert/strict');
const Fake = require('./fakeportal.js');
const Api = require('../extension/api.js');
const Agent = require('../extension/agent.js');
const Orders = require('../extension/orders.js');

const NOW = new Date('2026-12-26T10:00:00Z');
const CAT = Orders.catalog(Fake.PRICELIST);
const CUSTOM = 'custom/custom/custom-item', HOME = 'home_cleaning/home-cleaning/custom-home-cleaning', STARCH = 'starch/starch/starch-service';
const row = (items, o) => ({ challan: '1501', name: 'Typed Sample', phone: '9800000041', items, ...o });
const check = (items, o) => Orders.checkRows([row(items, o)], CAT, { now: NOW })[0];

test('catalog: Custom Item, Custom Home Cleaning and Starch Service are typed; other zero-price items are not', () => {
  assert.deepEqual([CUSTOM, HOME, STARCH].map(k => [CAT.byKey.get(k).typed, CAT.byKey.get(k).input]),
    [['custom', 'qty+description+price'], ['custom', 'qty+description+price'], ['starch', 'qty+description+price']]);
  assert.equal(CAT.byKey.get('home_cleaning/home-service/sofa-cleaning').typed, null, 'a list-priced home service is not typed');
  assert.equal(CAT.byKey.get('dry_cleaning/men/shirt').typed, null);
  const other = Orders.catalog([{ id: 'x', service: 'custom', category: 'Custom', name: 'Something Else', pricingType: 'variable', unit: 'job', priceInPaise: 0 }]);
  assert.equal(other.items[0].typed, null, 'only the portal\'s own custom item names');
});

test('new order lines: qty x typed price, same item may repeat, every field checked', () => {
  const r = check([{ item: CUSTOM, qty: 2, description: '  JACKET   (DC) ', price: '150' }, { item: CUSTOM, qty: 1, description: 'Blue curtains', price: 99.5 },
    { item: STARCH, qty: 3, description: 'Saree starch', price: '40.25' }, { item: 'dry_cleaning/men/shirt', qty: 1 }]);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.lines.map(l => [l.key, l.qty, l.description || null, l.unitPaise, l.amountPaise]), [
    [CUSTOM, 2, 'JACKET (DC)', 15000, 30000], [CUSTOM, 1, 'Blue curtains', 9950, 9950], [STARCH, 3, 'Saree starch', 4025, 12075], ['dry_cleaning/men/shirt', 1, null, 9900, 9900]]);
  assert.equal(r.subtotalPaise, 30000 + 9950 + 12075 + 9900); assert.equal(r.pieces, 7);
  const codes = items => check(items).errors.map(e => e.code);
  assert.deepEqual(codes([{ item: CUSTOM, qty: 1 }]), ['bad_description', 'bad_price']);
  assert.deepEqual(codes([{ item: CUSTOM, qty: 1, description: 'x'.repeat(101), price: '1' }]), ['bad_description']);
  assert.deepEqual(codes([{ item: CUSTOM, qty: 1, description: 'a\u0007b', price: '1' }]), ['bad_description']);
  for (const price of ['0', '-5', '1.005', 'abc', '100001', '']) assert.deepEqual(codes([{ item: CUSTOM, qty: 1, description: 'x', price }]), ['bad_price'], price);
  assert.deepEqual(codes([{ item: CUSTOM, qty: 0, description: 'x', price: '1' }]), ['bad_quantity']);
  assert.deepEqual(codes([{ item: CUSTOM, kg: 1, pieces: 2, description: 'x', price: '1' }]), ['bad_quantity', 'bad_quantity']);
  assert.deepEqual(codes([{ item: 'dry_cleaning/men/shirt', qty: 1, price: '5' }]), ['bad_item'], 'no typed price on a list-priced item');
  assert.deepEqual(codes([{ item: 'dry_cleaning/men/shirt', qty: 1 }, { item: 'dry_cleaning/men/shirt', qty: 2 }]), ['duplicate_item'], 'list items still at most once');
});

test('walk-in body: typed lines as the portal\'s New Order sends them (starch with garmentCount)', () => {
  const r = check([{ item: CUSTOM, qty: 2, description: 'JACKET (DC)', price: '150' }, { item: HOME, qty: 1, description: 'Kitchen deep clean', price: '1200' },
    { item: STARCH, qty: 3, description: 'Saree starch', price: '40' }, { item: 'dry_cleaning/men/shirt', qty: 1 }]);
  r.customer = { name: r.name };
  const b = Orders.body(r, { gstMode: 'no_gst' });
  assert.deepEqual(b.items, [
    { serviceItemId: 'pl-custom', quantity: 2, customDescription: 'JACKET (DC)', customUnitPriceInPaise: 15000 },
    { serviceItemId: 'pl-home-custom', quantity: 1, customDescription: 'Kitchen deep clean', customUnitPriceInPaise: 120000 },
    { serviceItemId: 'pl-starch', quantity: 3, customDescription: 'Saree starch', customUnitPriceInPaise: 4000, garmentCount: 3 },
    { serviceItemId: 'pl-dc-shirt', quantity: 1 }]);
  assert.deepEqual(b.serviceTypes, ['dry_cleaning', 'starch', 'home_cleaning', 'custom'], 'the portal\'s service order');
});

// A custom line as the live portal returns it (GET /orders/{id}): pricingType fixed, unit price, text in notes.
const liveCustom = (q, price, notes) => ({ serviceItemId: 'pl-custom', quantity: q, pricingType: 'fixed', unit: 'job', estimatedQuantity: null, finalizedQuantity: null, garmentCount: null,
  priceInPaise: price, lineTotalInPaise: q * price, isPricingFinalized: true, notes, serviceItem: { id: 'pl-custom', name: 'Custom Item', service: 'custom', category: 'Custom' } });

test('rowFromOrder: typed lines keep their text, qty and unit price; round trip gives the same body lines', () => {
  const raw = { customerDisplayName: 'Typed Sample', customerPhone: '+919800000041', scheduledDeliveryAt: '2026-12-29T12:30:00.000Z', metadata: {},
    items: [liveCustom(2, 15000, 'JACKET (DC)'), liveCustom(1, 9950, 'Blue curtains'),
      { serviceItemId: 'pl-starch', quantity: 3, pricingType: 'fixed', priceInPaise: 4000, garmentCount: 3, notes: 'Saree starch', serviceItem: { name: 'Starch Service', service: 'starch' } }] };
  const { row: r, unsupported } = Orders.rowFromOrder(raw, CAT, '2026-12-26');
  assert.deepEqual(unsupported, []);
  assert.deepEqual(r.items, [{ item: CUSTOM, qty: 2, description: 'JACKET (DC)', price: '150.00' }, { item: CUSTOM, qty: 1, description: 'Blue curtains', price: '99.50' },
    { item: STARCH, qty: 3, description: 'Saree starch', price: '40.00' }]);
  const c = Orders.checkRows([{ ...r, challan: '1501-2' }], CAT, { now: NOW })[0];
  assert.deepEqual(c.errors, []);
  assert.equal(c.subtotalPaise, raw.items.reduce((s, i) => s + i.quantity * i.priceInPaise, 0), 'same subtotal as the old order');
  c.customer = { name: c.name };
  assert.deepEqual(Orders.body(c).items.map(i => [i.quantity, i.customDescription, i.customUnitPriceInPaise]), raw.items.map(i => [i.quantity, i.notes, i.priceInPaise]));
  // Still refused: a typed line without text or price (the portal never stores one, but mcq never guesses).
  for (const bad of [liveCustom(1, 3000, ''), liveCustom(1, 0, 'x'), { ...liveCustom(1, 3000, 'x'), notes: null }])
    assert.equal(Orders.rowFromOrder({ ...raw, items: [bad] }, CAT, '2026-12-26').unsupported.length, 1);
});

test('rebill end to end: an order with custom lines is re-created with the same lines at the negotiated total', async () => {
  const fp = Fake.create({}), api = Api.create(fp.fetch);
  const ctx = { api, lock: { run: fn => fn() }, onChanged() {}, now: () => NOW };
  const made = await Agent.handle({ ...ctx, now: undefined }, 'create-orders', { confirm: true, rows: [row([
    { item: 'dry_cleaning/men/shirt', qty: 1 }, { item: CUSTOM, qty: 2, description: 'JACKET (DC)', price: '150' }, { item: CUSTOM, qty: 1, description: 'Blue curtains', price: '80' }])] });
  assert.equal(made.created, 1, JSON.stringify(made.results));
  const old = fp.db.get(made.results[0].orderId);
  assert.equal(old.subtotalInPaise, 9900 + 30000 + 8000);
  assert.deepEqual(old.items.map(i => [i.notes, i.priceInPaise, i.quantity]), [[null, 9900, 1], ['JACKET (DC)', 15000, 2], ['Blue curtains', 8000, 1]]);

  const dry = await Agent.handle(ctx, 'rebill', { order: '1501', final_total: '400' });
  assert.equal(dry.plan.refusal, null, JSON.stringify(dry.plan.refusal));
  assert.equal(dry.plan.new.challan, '1501-2'); assert.equal(dry.plan.new.bill.totalPaise, 40000);
  const { human } = require('../cli/mcq.js');
  assert.match(human('rebill', dry), /"JACKET \(DC\)" \(custom\/custom\/custom-item\) x2 @ ₹150\.00 = ₹300\.00\n    "Blue curtains" \(custom\/custom\/custom-item\) x1 @ ₹80\.00 = ₹80\.00/, 'lines by their text');
  const done = await Agent.handle(ctx, 'rebill', { order: '1501', final_total: '400', confirm: true });
  assert.equal(done.oldCancelled, true, JSON.stringify(done.error));
  const nu = [...fp.db.values()].find(o => o.challanNumber === '1501-2');
  assert.equal(nu.totalInPaise, 40000); assert.equal(nu.subtotalInPaise, old.subtotalInPaise);
  assert.deepEqual(nu.items.map(i => [i.serviceItemId, i.notes, i.priceInPaise, i.quantity]), old.items.map(i => [i.serviceItemId, i.notes, i.priceInPaise, i.quantity]), 'same lines, text and prices');
  assert.equal(fp.db.get(old.id).status, 'cancelled');
  assert.deepEqual(fp.audit(), [], 'no fake-portal violations');
});
