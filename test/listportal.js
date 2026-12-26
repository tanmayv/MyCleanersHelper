'use strict';
/* A stub portal for the list commands (test/lists.test.js, test/helper-cli.test.js). It follows the live API's rules,
 * checked read-only on 2026-12-27 (README "Portal endpoints used"):
 *  - GET /orders/store: one status, from inclusive / to exclusive, customerPhone exact 10 digits, pageSize <= 100,
 *    newest first, data: { items, pagination }
 *  - GET /orders/store/customers: search, pageSize clamped to 100, data: [] + pagination
 *  - GET /leads: statuses=a,b, type, source, search, sort; no time filter; pageSize <= 100; data: [] + pagination
 * All data is synthetic. Anything but GET is refused. */
const Api = require('../extension/api.js');

const STATUSES = ['picked_up', 'processing', 'ready_for_delivery', 'delivered', 'cancelled'];
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function fixture() {
  const customers = Array.from({ length: 12 }, (_, i) => ({ id: uuid(1000 + i), name: ['Asha Demo', 'Ravi Sample', 'Meena Test', 'Kiran Demo'][i % 4] + ' ' + i, phone: '+9198000000' + String(i).padStart(2, '0') }));
  const orders = Array.from({ length: 230 }, (_, i) => {
    const c = customers[i % customers.length];
    return { id: uuid(i + 1), version: 1, orderCode: 'DEMO01-' + String(1000 - i).padStart(5, '0'), challanNumber: String(500 - i), status: STATUSES[(i * 7) % 5],
      paymentStatus: 'unpaid', customerId: c.id, customerDisplayName: c.name, customerPhone: c.phone, totalInPaise: 10000 + i, balanceInPaise: i % 3 ? 10000 + i : 0, paidInPaise: 0,
      clothCount: 1 + (i % 4), items: [{ quantity: 1, serviceItem: { name: 'Shirt' } }], createdAt: new Date(Date.parse('2026-12-25T15:00:00.000Z') - i * 3 * 3600e3).toISOString(), promisedDeliveryAt: null };
  });
  const custs = Array.from({ length: 130 }, (_, i) => ({ name: (i % 2 ? 'Asha ' : 'Ravi ') + i, phone: '+9197000' + String(i).padStart(5, '0'), lastOrderAt: new Date(Date.parse('2026-12-25T00:00:00Z') - i * 3600e3).toISOString(), orderCount: 1 + (i % 5), addresses: [] }));
  const LS = ['new', 'contacted', 'confirmed', 'converted', 'lost'];
  const leads = Array.from({ length: 140 }, (_, i) => ({ id: uuid(5000 + i), type: i % 4 ? 'service_lead' : 'query_lead', source: i % 2 ? 'ivr_call' : 'whatsapp', status: LS[i % 5],
    name: 'Lead ' + i, phone: '+9196000' + String(i).padStart(5, '0'), pincode: null, slot: null, scheduledPickupAt: i % 3 ? new Date(Date.parse('2026-12-28T05:00:00Z') + i * 3600e3).toISOString() : null,
    createdAt: new Date(Date.parse('2026-12-26T00:00:00Z') - i * 12 * 3600e3).toISOString(), remarks: [], _count: { remarks: i % 2 } }));
  return { orders, customers, custs, leads };
}

// A fetch() for the portal API, by the live rules above. Records every request.
function stubPortal(fx = fixture()) {
  const log = [];
  const reply = (status, j) => ({ status, ok: status < 400, json: async () => j });
  const bad = field => reply(400, { success: false, error: { code: 'VALIDATION_ERROR', message: 'Request validation failed', details: { fieldErrors: { [field]: ['invalid'] } } } });
  async function fetch(url, init = {}) {
    const method = init.method || 'GET';
    const u = new URL(url, 'https://portal.test'), q = u.searchParams, p = u.pathname.replace(/^\/api\/v1/, '');
    log.push({ method, path: p, q: Object.fromEntries(q) });
    if (method !== 'GET') return reply(405, { success: false, error: { code: 'NO', message: 'read-only stub' } });
    const page = +(q.get('page') || 1), size = q.has('pageSize') ? +q.get('pageSize') : 25;
    if (p === '/orders/store') {
      if (size > 100) return bad('pageSize');
      let xs = fx.orders;
      if (q.has('status')) { if (!STATUSES.concat('pending', 'pickup_scheduled', 'out_for_delivery').includes(q.get('status'))) return bad('status'); xs = xs.filter(o => o.status === q.get('status')); }
      for (const k of ['from', 'to']) if (q.has(k) && Number.isNaN(Date.parse(q.get(k)))) return bad(k);
      if (q.has('from')) xs = xs.filter(o => Date.parse(o.createdAt) >= Date.parse(q.get('from')));
      if (q.has('to')) xs = xs.filter(o => Date.parse(o.createdAt) < Date.parse(q.get('to')));
      if (q.has('customerPhone')) xs = xs.filter(o => o.customerPhone === '+91' + q.get('customerPhone'));   // exact 10 digits only
      return reply(200, { success: true, data: { items: xs.slice((page - 1) * size, page * size), pagination: { page, pageSize: size, total: xs.length } } });
    }
    if (p === '/orders/store/customers') {
      const s = Math.min(size || 25, 100), qq = (q.get('search') || '').toLowerCase();
      const xs = fx.custs.filter(c => !qq || c.name.toLowerCase().includes(qq) || c.phone.includes(qq));
      return reply(200, { success: true, data: xs.slice((page - 1) * s, page * s), pagination: { page, pageSize: s, total: xs.length, totalPages: Math.ceil(xs.length / s) } });
    }
    if (p === '/leads') {
      if (size > 100) return bad('pageSize');
      let xs = fx.leads;
      if (q.has('statuses')) xs = xs.filter(l => q.get('statuses').split(',').includes(l.status));
      if (q.has('type')) xs = xs.filter(l => l.type === q.get('type'));
      if (q.has('source')) xs = xs.filter(l => l.source === q.get('source'));
      if (q.has('search')) xs = xs.filter(l => l.name.toLowerCase().includes(q.get('search').toLowerCase()));
      const sort = q.get('sort') || 'created_desc';
      xs = xs.slice().sort(sort === 'created_asc' ? (a, b) => a.createdAt.localeCompare(b.createdAt) : sort === 'pickup_asc' ? (a, b) => String(a.scheduledPickupAt || '~').localeCompare(String(b.scheduledPickupAt || '~')) : (a, b) => b.createdAt.localeCompare(a.createdAt));
      return reply(200, { success: true, data: xs.slice((page - 1) * size, page * size), pagination: { page, pageSize: size, total: xs.length } });
    }
    return reply(404, { success: false, error: { code: 'NOT_FOUND', message: 'no route' } });
  }
  return { fetch, log, fx, api: Api.create(fetch, 'https://portal.test') };
}

module.exports = { stubPortal, fixture, uuid, STATUSES };
