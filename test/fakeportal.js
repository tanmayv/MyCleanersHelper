/* In-memory stand-in for the portal's /api/v1 (shapes copied from the real responses, sample data only).
 * create({ seed, faults, gstMode }) -> { fetch, db, keys, audit(), log, addOrder(), walkIns }. faults: { payFail, payLost, payRace, statusFail, cancelFail } rates 0..1;
 * walkInFail (rate) and walkInTotalDelta (paise added to a new order's total, to fake a server-side bill change).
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

  // The store's active price list (GET /stores/{id}/active-pricelist), for walk-in orders.
  const PRICELIST = [
    { id: 'pl-dc-shirt', service: 'dry_cleaning', category: 'Men', name: 'Shirt', pricingType: 'fixed', unit: 'item', priceInPaise: 9900 },
    { id: 'pl-si-shirt', service: 'steam_ironing', category: 'Men', name: 'Shirt', pricingType: 'fixed', unit: 'item', priceInPaise: 1500 },
    { id: 'pl-wf', service: 'laundry', category: 'Laundry', name: 'Wash & Fold', pricingType: 'variable', unit: 'kg', priceInPaise: 8900 },
    // As live: typed lines carry no list price; the order stores them as fixed qty x typed unit price, text in notes.
    { id: 'pl-custom', service: 'custom', category: 'Custom', name: 'Custom Item', pricingType: 'variable', unit: 'job', priceInPaise: 0 },
    { id: 'pl-home-custom', service: 'home_cleaning', category: 'Home Cleaning', name: 'Custom Home Cleaning', pricingType: 'variable', unit: 'job', priceInPaise: 0 },
    { id: 'pl-starch', service: 'starch', category: 'Starch', name: 'Starch Service', pricingType: 'variable', unit: 'piece', priceInPaise: 0 },
    { id: 'pl-sofa', service: 'home_cleaning', category: 'Home Service', name: 'Sofa Cleaning', pricingType: 'fixed', unit: 'seat', priceInPaise: 23500 },
  ];
  // The portal's New Order totals (copied from its bundle; see test/extras.test.js): discount, express on the rest, GST, rupee rounding.
  function portalTotals(sub, discountPercent, expressPercent, gstMode) {
    const d = Math.min(100, Math.max(0, Number(discountPercent || 0))), disc = Math.round(sub * d / 100), base = Math.max(0, sub - disc);
    const fee = Math.round(base * Math.max(0, Number(expressPercent || 0)) / 100), taxable = base + fee;
    const gst = gstMode === 'no_gst' || !gstMode ? 0 : gstMode === 'inclusive' ? Math.round(18 * taxable / 118) : Math.round(18 * taxable / 100);
    const gross = gstMode === 'exclusive' ? taxable + gst : taxable;
    return { disc, fee, gst, total: gross <= 0 ? 0 : 100 * Math.round(gross / 100) };
  }

  function create({ seed = 1, faults = {}, gstMode = 'no_gst' } = {}) {
    let s = seed >>> 0 || 1;
    const rnd = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
    const db = new Map(), keys = new Map(), log = [], violations = [], cancels = [], walkIns = [], walkKeys = new Map();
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
      if (m === 'GET' && p === '/store/me') return ok({ employee: { id: 'e1' }, store: { id: 'store-1', name: 'Demo Store', code: 'DEMO01', gstMode } });
      if (m === 'GET' && p === '/orders/store/customers') {
        const q = (u.searchParams.get('search') || '').toLowerCase(), seen = new Map();
        for (const o of db.values()) if (!seen.has(o.customerId) && (o.customerPhone.includes(q) || o.customerDisplayName.toLowerCase().includes(q))) seen.set(o.customerId, { name: o.customerDisplayName, phone: o.customerPhone, orderCount: [...db.values()].filter(x => x.customerId === o.customerId).length });
        return ok([...seen.values()].slice(0, 25));
      }
      if (m === 'GET' && p === '/stores/store-1/active-pricelist') return ok(PRICELIST.map(x => ({ ...x })));
      // POST /orders/walk-in: a store walk-in order as the New Order screen creates it (starts picked_up, bill locked).
      if (m === 'POST' && p === '/orders/walk-in') {
        const key = hdr['Idempotency-Key'];
        if (!key) violations.push('walk-in order without Idempotency-Key');
        if (walkKeys.has(key)) return ok(view(db.get(walkKeys.get(key))));             // idempotent replay
        if (rnd() < (faults.walkInFail || 0)) return err(500, 'Internal error');
        if ([...db.values()].some(o => o.challanNumber === body.challanNumber)) return err(409, 'Challan number already used', 'CHALLAN_EXISTS');
        const lines = [];
        for (const it of body.items || []) {
          const pl = PRICELIST.find(x => x.id === it.serviceItemId);
          const typed = pl && (pl.service === 'starch' || pl.name === 'Custom Item' || pl.name === 'Custom Home Cleaning');
          if (pl && typed) {
            if (!it.customDescription || !(it.customUnitPriceInPaise > 0) || !(it.quantity >= 1)) return err(400, 'Custom item needs a description and price', 'VALIDATION');
            if (pl.service === 'starch' && it.garmentCount !== it.quantity) violations.push('starch line without garmentCount = quantity');
            lines.push({ id: `line-${walkIns.length}-${lines.length}`, serviceItemId: pl.id, quantity: it.quantity, pricingType: 'fixed', unit: pl.unit, estimatedQuantity: null,
              finalizedQuantity: null, garmentCount: pl.service === 'starch' ? it.garmentCount : null, priceInPaise: it.customUnitPriceInPaise, lineTotalInPaise: it.quantity * it.customUnitPriceInPaise,
              notes: it.customDescription, serviceItem: { id: pl.id, name: pl.name, service: pl.service, category: pl.category, item: pl.name } });
            continue;
          }
          if (it.customDescription != null || it.customUnitPriceInPaise != null) violations.push('custom fields on a list-priced line');
          if (!pl || !pl.priceInPaise) return err(400, 'Unknown service item');
          const variable = pl.pricingType === 'variable', amount = variable ? Math.round(it.estimatedQuantity * pl.priceInPaise) : it.quantity * pl.priceInPaise;
          lines.push({ id: `line-${walkIns.length}-${lines.length}`, serviceItemId: pl.id, quantity: it.quantity, pricingType: pl.pricingType, unit: pl.unit, estimatedQuantity: variable ? it.estimatedQuantity : null,
            finalizedQuantity: null, garmentCount: variable ? it.garmentCount : null, priceInPaise: pl.priceInPaise, lineTotalInPaise: amount, notes: null,
            serviceItem: { id: pl.id, name: pl.name, service: pl.service, category: pl.category, item: pl.name } });
        }
        const sub = lines.reduce((a, l) => a + l.lineTotalInPaise, 0), dp = body.discount ? body.discount.percent : null;
        const ex = body.express && body.express.enabled ? body.express.percent || 0 : 0, t = portalTotals(sub, dp, ex, body.gstMode || gstMode);
        const total = t.total + (faults.walkInTotalDelta || 0), phone = '+91' + body.walkInCustomer.phone;
        const known = [...db.values()].find(o => o.customerPhone === phone);
        n++;
        const id = `ord-${String(n).padStart(4, '0')}`, code = `DEMO01-${String(400 + n).padStart(5, '0')}`;
        const o = { id, version: 1, orderNumber: 'MC-' + id, challanNumber: body.challanNumber, orderCode: code, tagCode: code, status: 'picked_up', orderType: 'walk_in',
          subtotalInPaise: sub, discountPercent: dp, discountInPaise: t.disc, isExpress: !!ex || !!(body.express && body.express.enabled), expressPercent: body.express && body.express.enabled ? body.express.percent : null,
          expressFeeInPaise: t.fee, taxInPaise: t.gst, totalInPaise: total, balanceInPaise: total, paidInPaise: 0, paymentStatus: 'unpaid', gstMode: body.gstMode || gstMode,
          notes: body.notes || null, scheduledDeliveryAt: body.scheduledDeliveryAt, promisedDeliveryAt: body.express && body.express.enabled ? body.express.promisedDeliveryAt : null,
          customerId: known ? known.customerId : `cust-w${n}`, customerDisplayName: known ? known.customerDisplayName : body.walkInCustomer.name, customerPhone: phone,
          customer: { id: known ? known.customerId : `cust-w${n}`, phone, firstName: known ? known.customerDisplayName : body.walkInCustomer.name, lastName: null },
          metadata: { walkInCustomer: body.walkInCustomer, deliveryPreference: body.deliveryPreference, ...(body.deliveryAddress ? { deliveryAddress: body.deliveryAddress } : {}),
            express: body.express, ...(body.discount ? { discount: body.discount } : {}), paymentMode: body.payment && body.payment.mode },
          items: lines, payments: [], billLocked: true, createdAt: new Date(Date.UTC(2026, 11, 1) + n * 3600e3).toISOString(),
          store: { name: 'MyCleaners Demo Town', city: 'Demo Town', code: 'DEMO01' }, clothTags: [], clothTagLabels: [], clothTagDetails: [] };
        db.set(id, o); walkKeys.set(key, id); walkIns.push({ key, body });
        if (body.payment && body.payment.mode === 'paid_full') pay(o, total, body.payment.method, new Date().toISOString());
        else if (body.payment && body.payment.mode === 'partial') pay(o, body.payment.paidNowInPaise, body.payment.method, new Date().toISOString());
        return ok(view(o));
      }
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
      // The portal locks every bill when the order is created (checked live): any billing change is refused.
      mm = /^\/orders\/([^/]+)\/billing$/.exec(p);
      if (m === 'PATCH' && mm) { violations.push('PATCH /billing sent (bills are locked)'); return err(409, 'This bill was already given to the customer and cannot be changed', 'ORDER_BILL_LOCKED'); }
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
    return { fetch, db, keys, audit, log, cancels, walkIns, addOrder, TRANSITIONS };
  }
  return { create, TRANSITIONS, PRICELIST, portalTotals };
});
