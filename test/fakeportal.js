/* In-memory stand-in for the portal's /api/v1 (shapes copied from the real responses, sample data only).
 * create({ seed, faults }) -> { fetch, db, keys, audit(), log, addOrder() }. faults: { payFail, payLost, payRace, statusFail, cancelFail } rates 0..1.
 * Used by the node tests and by the browser fuzz harness. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MCQFakePortal = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const TRANSITIONS = {
    pending: ['pickup_scheduled', 'processing', 'cancelled'],
    pickup_scheduled: ['picked_up', 'cancelled'],
    picked_up: ['pickup_scheduled', 'processing', 'cancelled'],
    processing: ['ready_for_delivery', 'cancelled'],
    ready_for_delivery: ['processing', 'out_for_delivery', 'delivered', 'cancelled'],
    out_for_delivery: ['delivered', 'cancelled'],
    delivered: [], cancelled: [],
  };
  const SAMPLE = [
    ['Sample Customer A', '+919826012345', [['00412', 'ready_for_delivery', 54000, 54000, '2 Shirt (Wash & Iron)'], ['00418', 'ready_for_delivery', 32000, 12000, '1 Saree (Dry Clean)'], ['00431', 'processing', 26000, 26000, '1 Blanket'], ['00440', 'pending', 18000, 18000, '3 Shirt (Iron)'], ['00300', 'delivered', 9000, 0, '1 Shirt']]],
    ['Sample Customer B', '+919827067890', [['00455', 'ready_for_delivery', 41000, 41000, '1 Suit 2pc (Dry Clean)']]],
    ['Sample Customer C', '+919977024680', [['00461', 'processing', 15000, 0, '1 Kurta (Dry Clean)']]],
    ['Sample Customer D', '+919425013579', [['00466', 'pending', 72000, 72000, '1 Lehenga (Dry Clean)']]],
    ['Sample <b>E</b> & "Q"', '+919826099999', [['00470', 'ready_for_delivery', 10050, 10050, '1 Tie <i>silk</i>'], ['00471', 'out_for_delivery', 20000, 5000, '2 Curtain']]],
    ['Sample Customer F', '+919111122222', [['00480', 'picked_up', 30000, 30000, '1 Jacket'], ['00412', 'processing', 11000, 11000, '1 Cap']]],
  ];

  function create({ seed = 1, faults = {} } = {}) {
    let s = seed >>> 0 || 1;
    const rnd = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
    const db = new Map(), keys = new Map(), log = [], violations = [], cancels = [];
    let n = 0;
    function add(name, phone, ci, [challan, status, total, bal, items]) {
      n++;
      const id = `ord-${String(n).padStart(4, '0')}`;
      db.set(id, { id, version: 1, orderNumber: 'MC-' + id, challanNumber: challan, orderCode: `DEMO01-${String(400 + n).padStart(5, '0')}`, tagCode: '', status,
        totalInPaise: total, balanceInPaise: bal, paidInPaise: total - bal, customerId: `cust-${ci}`, customerDisplayName: name, customerPhone: phone,
        customer: { id: `cust-${ci}`, phone, firstName: name, lastName: null },
        items: (q => [{ quantity: q, priceInPaise: Math.round(total / q), lineTotalInPaise: total, serviceItem: { name: items.split(' ').slice(1).join(' '), service: 'dry_clean' } }])(+items.split(' ')[0] || 1),
        subtotalInPaise: total, metadata: { deliveryPreference: 'store_pickup' },
        payments: total - bal ? [{ id: `pay-${id}-0`, amountInPaise: total - bal, method: 'cash', status: 'paid', paidAt: '2026-12-01T10:00:00.000Z', createdAt: '2026-12-01T10:00:00.000Z' }] : [],
        createdAt: new Date(Date.UTC(2026, 11, 1) + n * 3600e3).toISOString() });
      // Cloth tags as the portal returns them: one per piece, with a badge (service) and the piece text.
      const o = db.get(id), pcs = o.items[0].quantity, code = o.orderCode;
      Object.assign(o, { scheduledDeliveryAt: new Date(Date.UTC(2026, 11, 4) + n * 3600e3).toISOString(), promisedDeliveryAt: null, isExpress: n % 5 === 0,
        store: { name: 'MyCleaners Demo Town', city: 'Demo Town', code: 'DEMO01' },
        clothTags: Array.from({ length: pcs }, (_, k) => `${code}-${String(k + 1).padStart(2, '0')}`),
        clothTagLabels: Array.from({ length: pcs }, () => o.items[0].serviceItem.name),
        clothTagDetails: Array.from({ length: pcs }, (_, k) => ({ badge: 'Dry Clean', text: o.items[0].serviceItem.name, pieceIndex: k + 1, pieceTotal: pcs })) });
      return o;
    }
    SAMPLE.forEach(([name, phone, orders], ci) => orders.forEach(order => add(name, phone, ci, order)));
    // A new unpaid order at the counter for one of the sample customers (the fuzz harness keeps the shop busy with it).
    // Deterministic and independent of the fault sequence.
    const NEW = [['ready_for_delivery', 24000, '1 Shirt (Dry Clean)'], ['processing', 36000, '2 Trouser (Wash & Iron)'], ['pending', 12000, '1 Saree']];
    function addOrder() {
      const ci = n % SAMPLE.length, [name, phone] = SAMPLE[ci], [status, total, items] = NEW[n % NEW.length];
      return add(name, phone, ci, [String(500 + n).padStart(5, '0'), status, total, total, items]);
    }
    const view = o => ({ ...o, availableTransitions: TRANSITIONS[o.status].slice(), payments: o.payments.map(p => ({ ...p })), items: o.items.map(i => ({ ...i })) });
    const res = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body });
    const ok = data => res(200, { success: true, data });
    const err = (status, message, code) => res(status, { success: false, error: { code: code || 'ERR', message } });

    function pay(o, amount, method, now) {
      o.payments.push({ id: `pay-${o.id}-${o.payments.length}`, amountInPaise: amount, method, status: 'paid', paidAt: now, createdAt: now });
      o.balanceInPaise -= amount; o.paidInPaise += amount;
      if (o.balanceInPaise < 0) violations.push(`negative balance on ${o.orderCode}`);
    }

    async function fetch(url, init = {}) {
      const u = new URL(url, 'https://www.mycleaners.store'), p = u.pathname.replace(/^\/api\/v1/, ''), m = (init.method || 'GET').toUpperCase();
      const body = init.body ? JSON.parse(init.body) : null, hdr = init.headers || {};
      log.push(`${m} ${p}`);
      if (hdr['x-app-client'] !== 'store') return err(400, 'missing client header');
      if (m === 'GET' && p === '/store/me') return ok({ employee: { id: 'e1' }, store: { name: 'Demo Store', code: 'DEMO01' } });
      if (m === 'POST' && p === '/auth/refresh') return ok({});
      if (m === 'GET' && p === '/orders/store') {
        const st = u.searchParams.get('status'), page = +(u.searchParams.get('page') || 1), size = +(u.searchParams.get('pageSize') || 25);
        if (size > 100 || (st && !(st in TRANSITIONS))) return err(400, 'Request validation failed');
        const all = [...db.values()].filter(o => !st || o.status === st).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        return ok({ items: all.slice((page - 1) * size, page * size).map(view), pagination: { page, pageSize: size, total: all.length } });
      }
      if (m === 'GET' && p === '/orders/search') {
        const q = (u.searchParams.get('q') || '').toLowerCase(), qd = q.replace(/\D/g, '');
        return ok([...db.values()].filter(o => o.challanNumber.includes(q) || o.orderCode.toLowerCase().includes(q) || o.customerDisplayName.toLowerCase().includes(q)
          || (qd.length >= 3 && o.customerPhone.includes(qd))).map(view));
      }
      let mm = /^\/orders\/([^/]+)$/.exec(p);
      if (m === 'GET' && mm) { const o = db.get(decodeURIComponent(mm[1])); return o ? ok(view(o)) : err(404, 'Order not found', 'NOT_FOUND'); }
      mm = /^\/orders\/([^/]+)\/status$/.exec(p);
      if (m === 'PATCH' && mm) {
        const o = db.get(decodeURIComponent(mm[1]));
        if (!o) return err(404, 'Order not found', 'NOT_FOUND');
        if (rnd() < (faults.statusFail || 0)) return err(500, 'Internal error');
        if (body.version !== o.version) return err(409, 'Order was changed by someone else', 'VERSION_CONFLICT');
        if (!TRANSITIONS[o.status].includes(body.toStatus)) { violations.push(`disallowed transition sent ${o.status} -> ${body.toStatus}`); return err(400, 'Invalid status transition'); }
        o.status = body.toStatus; o.version++;
        return ok({});
      }
      // POST /orders/{id}/cancel { reason, refund, version }: the portal's own Cancel order (any status but cancelled).
      mm = /^\/orders\/([^/]+)\/cancel$/.exec(p);
      if (m === 'POST' && mm) {
        const o = db.get(decodeURIComponent(mm[1]));
        if (!o) return err(404, 'Order not found', 'NOT_FOUND');
        cancels.push({ id: o.id, body });
        if (rnd() < (faults.cancelFail || 0)) return err(500, 'Internal error');
        if (!body || body.version !== o.version) return err(409, 'Order was changed by someone else', 'VERSION_CONFLICT');
        if (o.status === 'cancelled') return err(400, 'Order is already cancelled');
        if (o.paidInPaise > 0 || o.payments.length) violations.push(`cancel sent for paid order ${o.orderCode}`);
        if (body.refund !== true || typeof body.reason !== 'string' || !body.reason) violations.push(`cancel body differs from the portal's: ${JSON.stringify(body)}`);
        o.status = 'cancelled'; o.version++; o.cancelledAt = new Date().toISOString();
        return ok({});
      }
      mm = /^\/orders\/([^/]+)\/payments$/.exec(p);
      if (m === 'POST' && mm) {
        const o = db.get(decodeURIComponent(mm[1])), key = hdr['Idempotency-Key'];
        if (!o) return err(404, 'Order not found', 'NOT_FOUND');
        if (!key) violations.push('payment without Idempotency-Key');
        if (!['cash', 'upi', 'card'].includes(body.method)) return err(400, 'bad method');
        if (!Number.isInteger(body.amountInPaise) || body.amountInPaise <= 0) { violations.push('non-positive payment'); return err(400, 'bad amount'); }
        if (keys.has(key)) return ok({ providerPaymentId: keys.get(key) });          // idempotent replay
        const now = new Date().toISOString();
        if (rnd() < (faults.payRace || 0) && o.balanceInPaise > 100) pay(o, 100, 'cash', now);   // someone else took ₹1 first
        if (rnd() < (faults.payFail || 0)) return err(500, 'Payment service unavailable');
        // Only reachable through the injected race (someone paid between our re-read and this POST); the server refuses it.
        if (body.amountInPaise > o.balanceInPaise) return err(400, 'Amount exceeds balance');
        pay(o, body.amountInPaise, body.method, now);
        keys.set(key, 'prov-' + keys.size);
        if (rnd() < (faults.payLost || 0)) return err(502, 'Bad gateway');          // recorded, but the reply is lost
        return ok({ providerPaymentId: keys.get(key) });
      }
      return err(404, 'Not found', 'NOT_FOUND');
    }
    function audit() {
      const out = violations.slice();
      for (const o of db.values()) {
        const sum = o.payments.reduce((a, x) => a + x.amountInPaise, 0);
        if (sum > o.totalInPaise) out.push(`paid more than total on ${o.orderCode}`);
        if (o.balanceInPaise !== o.totalInPaise - sum) out.push(`balance mismatch on ${o.orderCode}`);
      }
      return out;
    }
    return { fetch, db, keys, audit, log, cancels, addOrder, TRANSITIONS };
  }
  return { create, TRANSITIONS };
});
