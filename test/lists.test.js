'use strict';
/* mcq orders list / customers list / leads list: argument rules, time ranges, status fan-out and merge, pagination,
 * against the stub portal in test/listportal.js (the live API's rules, synthetic data). */
const test = require('node:test');
const assert = require('node:assert/strict');
const Lists = require('../extension/lists.js');
const Api = require('../extension/api.js');
const Agent = require('../extension/agent.js');
const { parse } = require('../cli/args.js');
const { stubPortal, fixture, uuid } = require('./listportal.js');

const NOW = Date.parse('2026-12-27T06:00:00.000Z');
const run = (s, cmd, args) => Agent.handle({ api: s.api }, cmd, args);
const envelope = ['items', 'page', 'pageSize', 'total', 'hasMore', 'nextPage'];

/* ---------- Arguments ---------- */
test('lists args: two-word commands, filters, paging defaults and rejections', () => {
  const p = parse(['orders', 'list', '--status', 'ready', '--status', 'processing,ready', '--from', '7d', '--to', '2026-12-26', '--customer', '+91 98000 00001'], { now: NOW });
  assert.equal(p.cmd, 'orders list'); assert.equal(p.wire, 'orders-list');
  assert.deepEqual(p.args, { statuses: ['ready_for_delivery', 'processing'], from: '2026-12-20T06:00:00.000Z', to: '2026-12-26T18:30:00.000Z', customer: { phone: '9800000001' }, page: 1, pageSize: 25, all: false });
  assert.deepEqual(parse(['orders', 'list', '--status', 'open'], { now: NOW }).args.statuses, ['pending', 'pickup_scheduled', 'picked_up', 'processing', 'ready_for_delivery', 'out_for_delivery']);
  assert.deepEqual(parse(['orders', 'list', '--all'], { now: NOW }).args, { statuses: [], from: null, to: null, customer: null, page: 1, pageSize: 1000, all: true });
  assert.equal(parse(['orders', 'list', '--all', '--limit', '5000', '--page', '2'], { now: NOW }).args.pageSize, 5000);
  assert.equal(parse(['orders', 'list', '--page-size=100', '--page=3'], { now: NOW }).args.page, 3);
  assert.deepEqual(parse(['orders', 'list', '--customer', uuid(7).toUpperCase()], { now: NOW }).args.customer, { id: uuid(7) });
  assert.deepEqual(parse(['orders', 'list', '--customer', 'asha'], { now: NOW }).args.customer, { name: 'asha' });
  assert.deepEqual(parse(['orders', 'list', '--customer', '09800000001'], { now: NOW }).args.customer, { phone: '9800000001' });
  assert.deepEqual(parse(['customers', 'list', '--search', 'asha', '--page-size', '10'], { now: NOW }).args, { search: 'asha', page: 1, pageSize: 10, all: false });
  const l = parse(['leads', 'list', '--status', 'new,contacted', '--type', 'service_lead', '--source', 'IVR_CALL', '--sort', 'pickup_asc', '--from', 'yesterday'], { now: NOW });
  assert.deepEqual(l.args, { statuses: ['new', 'contacted'], type: 'service_lead', source: 'ivr_call', search: null, from: '2026-12-25T18:30:00.000Z', to: null, sort: 'pickup_asc', page: 1, pageSize: 25, all: false });
  assert.equal(parse(['orders', '--help']).cmd, 'orders list'); assert.equal(parse(['help', 'leads', 'list']).help, true);
  const bad = [['orders'], ['orders', 'show'], ['orders', 'list', 'x'], ['orders', 'list', '--status', 'done'], ['orders', 'list', '--page', '0'], ['orders', 'list', '--page-size', '101'],
    ['orders', 'list', '--limit', '5'], ['orders', 'list', '--all', '--page-size', '5'], ['orders', 'list', '--all', '--limit', '5001'], ['orders', 'list', '--from', '2026-02-30'],
    ['orders', 'list', '--from', 'last week'], ['orders', 'list', '--from', '0d'], ['orders', 'list', '--from', '2026-12-10', '--to', '2026-12-01'], ['orders', 'list', '--from', '2026-12-10T10:00:00'],
    ['orders', 'list', '--customer', '12345'], ['orders', 'list', '--customer', 'a'], ['orders', 'list', '--status', 'ready', '--status'], ['customers', 'list', '--status', 'new'],
    ['customers', 'list', '--search', ''], ['leads', 'list', '--status', 'ready'], ['leads', 'list', '--type', 'x'], ['leads', 'list', '--source', 'tv'], ['leads', 'list', '--sort', 'name'],
    ['leads', 'list', '--customer', 'x'], ['toString'], ['orders', 'list', '--constructor']];
  for (const b of bad) assert.throws(() => parse(b, { now: NOW }), { code: 'usage' }, b.join(' '));
});

test('lists time: store days are IST, --to day inclusive, relative and ISO forms', () => {
  const w = (s, e) => Lists.parseWhen(s, e, NOW);
  assert.equal(w('2026-12-01', 'from'), '2026-11-30T18:30:00.000Z');
  assert.equal(w('2026-12-01', 'to'), '2026-12-01T18:30:00.000Z', 'whole day: next IST midnight, exclusive');
  assert.equal(w('2024-02-29', 'from'), '2024-02-28T18:30:00.000Z'); assert.throws(() => w('2026-02-29', 'from'), { code: 'bad_date' });
  assert.equal(w('7d', 'from'), '2026-12-20T06:00:00.000Z'); assert.equal(w('12h', 'from'), '2026-12-26T18:00:00.000Z'); assert.equal(w('2w', 'from'), '2026-12-13T06:00:00.000Z');
  assert.equal(w('now', 'to'), '2026-12-27T06:00:00.000Z');
  assert.equal(w('today', 'from'), '2026-12-26T18:30:00.000Z'); assert.equal(w('today', 'to'), '2026-12-27T18:30:00.000Z');
  assert.equal(Lists.parseWhen('today', 'from', Date.parse('2026-12-27T19:00:00Z')), '2026-12-27T18:30:00.000Z', 'after 00:00 IST it is already the next store day');
  assert.equal(w('2026-12-23T00:00:00+05:30', 'from'), '2026-12-22T18:30:00.000Z'); assert.equal(w('2026-12-23T10:00Z', 'to'), '2026-12-23T10:00:00.000Z');
  for (const s of ['', '2026-1-5', '2026-12-23T10:00', 'yesterdayish', '5m', '10000d']) assert.throws(() => w(s, 'from'), { code: 'bad_date' }, s);
  assert.throws(() => Lists.range('1d', '2d', NOW), { code: 'bad_date' }); assert.throws(() => Lists.range('2026-12-01', '2026-11-30', NOW), { code: 'bad_date' });
  assert.deepEqual(Lists.range('2026-12-01', '2026-12-01', NOW), { from: '2026-11-30T18:30:00.000Z', to: '2026-12-01T18:30:00.000Z' }, 'one whole day');
});

/* ---------- Orders ---------- */
test('orders list: one query maps straight to the portal page (one GET), envelope and items', async () => {
  const s = stubPortal();
  const d = await run(s, 'orders-list', { statuses: ['delivered'], page: 2, pageSize: 10 });
  for (const k of envelope) assert.ok(k in d, k);
  const all = s.fx.orders.filter(o => o.status === 'delivered');
  assert.deepEqual([d.page, d.pageSize, d.total, d.hasMore, d.nextPage], [2, 10, all.length, true, 3]);
  assert.deepEqual(d.items.map(o => o.code), all.slice(10, 20).map(o => o.orderCode));
  assert.deepEqual(s.log.map(l => [l.method, l.path, l.q.status, l.q.page, l.q.pageSize]), [['GET', '/orders/store', 'delivered', '2', '10']]);
  const o = d.items[0], src = all[10];
  assert.deepEqual(Object.keys(o).sort(), ['balancePaise', 'challan', 'code', 'completedAt', 'createdAt', 'customer', 'customerId', 'dueAt', 'id', 'items', 'paidPaise', 'paymentStatus', 'phone', 'pieces', 'status', 'totalPaise'].sort());
  assert.equal(o.phone, src.customerPhone.slice(3, 8) + ' ' + src.customerPhone.slice(8)); assert.equal(o.customerId, src.customerId); assert.equal(o.totalPaise, src.totalInPaise);
  const last = await run(s, 'orders-list', { statuses: ['delivered'], page: Math.ceil(all.length / 10), pageSize: 10 });
  assert.equal(last.hasMore, false); assert.equal(last.nextPage, null); assert.equal(last.items.length, all.length % 10 || 10);
  const past = await run(s, 'orders-list', { page: 99, pageSize: 25 });
  assert.deepEqual([past.items.length, past.total, past.hasMore, past.nextPage], [0, 230, false, null]);
  assert.ok(s.log.every(l => l.method === 'GET'), 'reads only');
});

test('orders list: several statuses fan out (one query each) and merge newest first; totals add up; no duplicates', async () => {
  const s = stubPortal();
  const want = ['ready_for_delivery', 'processing', 'picked_up'];
  const all = s.fx.orders.filter(o => want.includes(o.status));           // the fixture is newest first
  const seen = [];
  for (let page = 1; ; page++) {
    s.log.length = 0;
    const d = await run(s, 'orders-list', { statuses: want, page, pageSize: 40 });
    assert.equal(d.total, all.length);
    assert.deepEqual(new Set(s.log.map(l => l.q.status)), new Set(want), 'one portal query per status');
    assert.ok(s.log.every(l => +l.q.pageSize <= 100));
    assert.deepEqual(d.items.map(o => o.code), all.slice((page - 1) * 40, page * 40).map(o => o.orderCode), `page ${page} = the merged list`);
    seen.push(...d.items.map(o => o.id));
    if (!d.hasMore) { assert.equal(d.nextPage, null); break; }
    assert.equal(d.nextPage, page + 1);
  }
  assert.equal(seen.length, all.length); assert.equal(new Set(seen).size, seen.length, 'every order exactly once across pages');
  // A status nobody has merges to nothing.
  const none = await run(s, 'orders-list', { statuses: ['out_for_delivery', 'pending'] });
  assert.deepEqual([none.total, none.items.length, none.hasMore], [0, 0, false]);
  // Each sub-query reads only as far as the window needs: page 1 of 10 rows -> one portal page per status.
  s.log.length = 0; await run(s, 'orders-list', { statuses: want, page: 1, pageSize: 10 });
  assert.equal(s.log.length, 3);
});

test('orders list: --from/--to go to the portal (from inclusive, to exclusive) and combine with status and phone', async () => {
  const s = stubPortal(), o = s.fx.orders;
  const r = Lists.range('2026-12-20', '2026-12-22', NOW);
  const d = await run(s, 'orders-list', { from: r.from, to: r.to, pageSize: 100 });
  const exp = o.filter(x => x.createdAt >= r.from && x.createdAt < r.to);
  assert.ok(exp.length > 5);
  assert.deepEqual(d.items.map(x => x.id), exp.map(x => x.id)); assert.equal(d.total, exp.length);
  assert.equal(s.log[0].q.from, '2026-12-19T18:30:00.000Z'); assert.equal(s.log[0].q.to, '2026-12-22T18:30:00.000Z');
  assert.deepEqual(d.filters, { statuses: [], from: r.from, to: r.to, customer: null });
  // An order exactly at "from" is in, one exactly at "to" is out.
  const edge = stubPortal(fixture()); edge.fx.orders[5].createdAt = r.from; edge.fx.orders[6].createdAt = r.to;
  edge.fx.orders.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const e = await run(edge, 'orders-list', { from: r.from, to: r.to, pageSize: 100 });
  assert.ok(e.items.some(x => x.id === uuid(6))); assert.ok(!e.items.some(x => x.id === uuid(7)));
  // Status + range + phone together.
  s.log.length = 0;
  const phone = o[3].customerPhone.slice(3);
  const c = await run(s, 'orders-list', { statuses: ['delivered', 'cancelled'], from: '2026-12-01T00:00:00Z', customer: { phone }, pageSize: 100 });
  const ce = o.filter(x => ['delivered', 'cancelled'].includes(x.status) && x.createdAt >= '2026-12-01T00:00:00.000Z' && x.customerPhone === '+91' + phone);
  assert.ok(ce.length > 0); assert.deepEqual(c.items.map(x => x.id), ce.map(x => x.id));
  assert.ok(s.log.every(l => l.q.customerPhone === phone && l.q.from === '2026-12-01T00:00:00.000Z'));
  // Raw strings from the CLI: phone in any common form.
  const c2 = await run(s, 'orders-list', { customer: '+91 ' + phone, pageSize: 100 });
  assert.equal(c2.total, o.filter(x => x.customerPhone === '+91' + phone).length);
  await assert.rejects(run(s, 'orders-list', { from: 'garbage' }), { code: 'bad_date' });
  await assert.rejects(run(s, 'orders-list', { from: '2026-12-10T00:00:00Z', to: '2026-12-01T00:00:00Z' }), { code: 'bad_date' });
  await assert.rejects(run(s, 'orders-list', { statuses: ['done'] }), { code: 'bad_status' });
  for (const c of [{ phone: '123' }, { id: 'x' }, { name: 'a' }, { phone: '9800000001', name: 'x' }, {}]) await assert.rejects(run(s, 'orders-list', { customer: c }), { code: 'bad_customer' }, JSON.stringify(c));
});

test('orders list: customerId and name filter over every matching order; paging after the filter', async () => {
  const s = stubPortal(), o = s.fx.orders, cust = s.fx.customers[2];
  const byId = o.filter(x => x.customerId === cust.id);
  const d = await run(s, 'orders-list', { customer: { id: cust.id }, page: 2, pageSize: 5 });
  assert.equal(d.total, byId.length); assert.deepEqual(d.items.map(x => x.id), byId.slice(5, 10).map(x => x.id));
  assert.equal(d.hasMore, byId.length > 10);
  assert.equal(s.log.length, 3, 'all 230 orders read (3 pages of 100), filtered here');
  const name = await run(s, 'orders-list', { customer: 'ASHA demo', statuses: ['delivered', 'processing'], pageSize: 100 });
  const ne = o.filter(x => /asha demo/i.test(x.customerDisplayName) && ['delivered', 'processing'].includes(x.status));
  assert.ok(ne.length > 3); assert.deepEqual(name.items.map(x => x.id), ne.map(x => x.id)); assert.equal(name.total, ne.length);
  assert.deepEqual(name.filters.customer, { name: 'ASHA demo' });
});

test('orders list: --all follows portal pages (100 each) up to the limit; hasMore and nextPage when cut', async () => {
  const s = stubPortal(), o = s.fx.orders;
  let d = await run(s, 'orders-list', { page: 1, pageSize: 1000 });
  assert.deepEqual([d.items.length, d.total, d.hasMore, d.nextPage], [230, 230, false, null]);
  assert.deepEqual(s.log.map(l => [l.q.page, l.q.pageSize]), [['1', '100'], ['2', '100'], ['3', '100']]);
  assert.deepEqual(d.items.map(x => x.id), o.map(x => x.id));
  s.log.length = 0;
  d = await run(s, 'orders-list', { page: 1, pageSize: 150 });
  assert.deepEqual([d.items.length, d.hasMore, d.nextPage], [150, true, 2]); assert.equal(s.log.length, 2);
  d = await run(s, 'orders-list', { page: 2, pageSize: 150 });
  assert.deepEqual([d.items.length, d.hasMore, d.nextPage], [80, false, null]);
  assert.deepEqual(d.items.map(x => x.id), o.slice(150).map(x => x.id), 'the second window continues where the first stopped');
  // With a status fan-out the window is cut after the merge.
  d = await run(s, 'orders-list', { statuses: ['delivered', 'cancelled'], page: 1, pageSize: 50 });
  const dc = o.filter(x => ['delivered', 'cancelled'].includes(x.status));
  assert.deepEqual(d.items.map(x => x.id), dc.slice(0, 50).map(x => x.id)); assert.equal(d.total, dc.length);
  await assert.rejects(run(s, 'orders-list', { pageSize: 5001 }), { code: 'bad_args' });
  await assert.rejects(run(s, 'orders-list', { page: 0 }), { code: 'bad_args' });
});

test('orders list: a bounded scan refuses instead of truncating; portal errors and odd shapes surface', async () => {
  const big = fixture();
  big.orders = Array.from({ length: Lists.MAX_SCAN + 1 }, (_, i) => ({ ...big.orders[0], id: uuid(90000 + i), createdAt: new Date(Date.parse('2026-12-25T00:00:00Z') - i * 60e3).toISOString() }));
  const s = stubPortal(big);
  await assert.rejects(run(s, 'orders-list', { customer: 'asha' }), { code: 'too_many' });
  const ok = await run(s, 'orders-list', { page: 1, pageSize: 100 });
  assert.equal(ok.total, Lists.MAX_SCAN + 1, 'a plain page needs no scan');
  const weird = Api.create(async () => ({ status: 200, ok: true, json: async () => ({ success: true, data: { rows: [] } }) }), 'https://portal.test');
  await assert.rejects(Agent.handle({ api: weird }, 'orders-list', {}), { code: 'bad_response' });
  const refused = Api.create(async () => ({ status: 400, ok: false, json: async () => ({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Request validation failed' } }) }), 'https://portal.test');
  await assert.rejects(Agent.handle({ api: refused }, 'orders-list', {}), { code: 'portal' });
  await assert.rejects(s.api.getList('/orders/123/status'), { code: 'bad_args' }, 'getList reads list endpoints only');
});

/* ---------- Customers ---------- */
test('customers list: search and pagination map to the portal; --all reads 100 per page', async () => {
  const s = stubPortal(), c = s.fx.custs;
  let d = await run(s, 'customers-list', { page: 2, pageSize: 20 });
  assert.deepEqual([d.page, d.pageSize, d.total, d.hasMore, d.nextPage], [2, 20, 130, true, 3]);
  assert.deepEqual(d.items.map(x => x.name), c.slice(20, 40).map(x => x.name));
  assert.deepEqual(Object.keys(d.items[0]).sort(), ['lastOrderAt', 'name', 'orderCount', 'phone']);
  assert.match(d.items[0].phone, /^\d{5} \d{5}$/);
  d = await run(s, 'customers-list', { search: 'asha', page: 1, pageSize: 1000 });
  const asha = c.filter(x => x.name.toLowerCase().includes('asha'));
  assert.deepEqual([d.items.length, d.total, d.hasMore], [asha.length, asha.length, false]);
  assert.equal(s.log.at(-1).q.search, 'asha');
  d = await run(s, 'customers-list', { page: 1, pageSize: 100 });
  assert.deepEqual([d.items.length, d.hasMore, d.nextPage], [100, true, 2]);
  assert.deepEqual(d.filters, { search: null });
});

/* ---------- Leads ---------- */
test('leads list: statuses in one call, type/source/sort to the portal, --from/--to applied here', async () => {
  const s = stubPortal(), L = s.fx.leads;
  let d = await run(s, 'leads-list', { statuses: ['new', 'contacted'], type: 'service_lead', pageSize: 10 });
  const exp = L.filter(l => ['new', 'contacted'].includes(l.status) && l.type === 'service_lead');
  assert.equal(s.log.length, 1); assert.deepEqual([s.log[0].q.statuses, s.log[0].q.type, s.log[0].q.sort, s.log[0].q.pageSize], ['new,contacted', 'service_lead', 'created_desc', '10']);
  assert.deepEqual(d.items.map(l => l.id), exp.slice(0, 10).map(l => l.id)); assert.equal(d.total, exp.length);
  assert.deepEqual(Object.keys(d.items[0]).sort(), ['confirmedAt', 'contactedAt', 'convertedOrderId', 'createdAt', 'id', 'lostReason', 'name', 'phone', 'pincode', 'query', 'remarks', 'scheduledPickupAt', 'slot', 'source', 'status', 'type'].sort());
  s.log.length = 0;
  const r = Lists.range('2026-12-01', '2026-12-10', NOW);
  d = await run(s, 'leads-list', { from: r.from, to: r.to, source: 'whatsapp', page: 2, pageSize: 3 });
  const er = L.filter(l => l.source === 'whatsapp' && l.createdAt >= r.from && l.createdAt < r.to);
  assert.ok(er.length > 6);
  assert.deepEqual(d.items.map(l => l.id), er.slice(3, 6).map(l => l.id)); assert.equal(d.total, er.length);
  assert.ok(!('from' in s.log[0].q) && !('to' in s.log[0].q), 'the portal gets no time filter for leads');
  assert.ok(s.log.every(l => l.q.pageSize === '100'), 'a filtered scan reads 100 per page');
  d = await run(s, 'leads-list', { sort: 'pickup_asc', pageSize: 100 });
  const withPickup = d.items.filter(l => l.scheduledPickupAt).map(l => l.scheduledPickupAt);
  assert.deepEqual(withPickup, withPickup.slice().sort(), 'portal order kept');
  await assert.rejects(run(s, 'leads-list', { statuses: ['ready'] }), { code: 'bad_status' });
  await assert.rejects(run(s, 'leads-list', { type: 'x' }), { code: 'bad_args' });
  assert.ok(s.log.every(l => l.method === 'GET'));
});

test('lists activity: logged as list entries in plain words', () => {
  const I18N = require('../extension/i18n.js');
  const e = Agent.activityEntry('orders-list', { statuses: ['ready_for_delivery'] }, { ok: true, data: {} }, 1);
  assert.deepEqual([e.kind, e.what, e.status], ['list', 'orders', 'ready_for_delivery']);
  assert.equal(I18N.en.act(e), 'Listed orders');
  assert.equal(I18N.en.act(Agent.activityEntry('leads-list', {}, { ok: true, data: {} }, 1)), 'Listed pickups & leads');
  assert.equal(I18N.hi.act(Agent.activityEntry('customers-list', {}, { ok: true, data: {} }, 1)), 'ग्राहक देखे');
  assert.equal(I18N.en.act(Agent.activityEntry('list', {}, { ok: true, data: {} }, 1)), 'Listed open orders', 'mcq list unchanged');
});
