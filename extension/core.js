/* MyCleaners Quick deliver & pay: pure logic shared by the panel, the agent handler and the Node tests.
 * No DOM, no chrome.* and no network here; the executor takes an `api` object so tests can stub the portal.
 * Money is always integer paise inside this module. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MCQCore = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // Portal order statuses that still need work at the counter (from the portal bundle's ORDER_STATUSES).
  const OPEN_STATUSES = ['pending', 'pickup_scheduled', 'picked_up', 'processing', 'ready_for_delivery', 'out_for_delivery'];
  // Panel targets -> portal status values. 'ready' is the portal's "Ready for Delivery" ("Ready for pickup" in the panel).
  // proc is used only by mcq rebill (to bring a re-created order back to Processing); the panel offers ready and deliv.
  const TARGETS = { proc: 'processing', ready: 'ready_for_delivery', deliv: 'delivered' };
  const METHODS = { UPI: 'upi', Cash: 'cash' };            // panel label -> portal payment method
  const METHOD_LABEL = { upi: 'UPI', cash: 'Cash' };

  class McqError extends Error {
    constructor(code, message, extra) { super(message); this.code = code; if (extra) Object.assign(this, extra); }
  }

  const isInt = n => typeof n === 'number' && Number.isInteger(n);

  /* ---------- Orders ---------- */
  // Strictly map a portal order into the small shape the panel needs; reject anything unexpected
  // so a changed private API fails loudly instead of paying the wrong amount.
  function normOrder(o) {
    if (!o || typeof o !== 'object') throw new McqError('bad_response', 'Unexpected order data from the portal');
    const need = { id: 'string', status: 'string', version: 'number', totalInPaise: 'number', balanceInPaise: 'number' };
    for (const [k, t] of Object.entries(need)) if (typeof o[k] !== t) throw new McqError('bad_response', `Unexpected order data from the portal (${k})`);
    if (!isInt(o.balanceInPaise) || !isInt(o.totalInPaise)) throw new McqError('bad_response', 'Unexpected order amounts from the portal');
    const c = o.customer || {};
    const name = String(o.customerDisplayName || [c.firstName, c.lastName].filter(Boolean).join(' ') || (o.metadata && o.metadata.walkInCustomer && o.metadata.walkInCustomer.name) || 'Customer').trim();
    const phone = String(o.customerPhone || c.phone || (o.metadata && o.metadata.walkInCustomer && o.metadata.walkInCustomer.phone) || '');
    return {
      id: o.id,
      version: o.version,
      code: String(o.orderCode || o.tagCode || o.orderNumber || o.id),
      challan: String(o.challanNumber || ''),
      status: o.status,
      totalPaise: o.totalInPaise,
      balPaise: Math.max(0, o.balanceInPaise),
      paidPaise: isInt(o.paidInPaise) ? o.paidInPaise : 0,
      custId: String(o.customerId || (c && c.id) || 'walkin:' + phoneDigits(phone)),
      name,
      phone,
      items: (Array.isArray(o.items) ? o.items : []).map(i => `${i.quantity ?? ''} ${customTitle(i) || (i.serviceItem && i.serviceItem.name) || ''}`.trim()).filter(Boolean).join(', '),
      transitions: Array.isArray(o.availableTransitions) ? o.availableTransitions.filter(x => typeof x === 'string') : [],
      payments: (Array.isArray(o.payments) ? o.payments : []).filter(p => p && isInt(p.amountInPaise))
        .map(p => ({ amountPaise: p.amountInPaise, method: String(p.method || ''), status: String(p.status || ''), at: String(p.paidAt || p.createdAt || '') })),
      createdAt: String(o.createdAt || ''),
    };
  }
  const isOpen = o => OPEN_STATUSES.includes(o.status);
  const phoneDigits = p => String(p || '').replace(/\D/g, '');
  // National (last 10) digits; Indian numbers come back as +91XXXXXXXXXX.
  const phoneNational = p => { const d = phoneDigits(p); return d.length > 10 ? d.slice(-10) : d; };
  const phoneShow = p => { const n = phoneNational(p); return n.length === 10 ? n.slice(0, 5) + ' ' + n.slice(5) : String(p || ''); };
  const newestFirst = (a, b) => (b.createdAt.localeCompare(a.createdAt)) || b.code.localeCompare(a.code);
  const stripZeros = s => String(s).replace(/^0+/, '');

  // Challan as shown in the UI (rev 15): leading zeros dropped ('00455' -> '455', '000451' -> '451', '000' -> '0').
  // Display only: API calls, mcq JSON, Idempotency-Keys and the printed bill keep the portal's challanNumber.
  const challanShow = c => { const s = String(c == null ? '' : c); return /^\d+$/.test(s) ? s.replace(/^0+(?=\d)/, '') : s; };
  // Order age from the portal's createdAt (rev 9): { unit: 'now'|'min'|'hr'|'day', n, old: >= 1 day } or null.
  const DAY_MS = 86400000;
  function orderAge(createdAt, now) {
    const t = Date.parse(createdAt), ms = (now == null ? Date.now() : +new Date(now)) - t;
    if (!createdAt || Number.isNaN(t)) return null;
    const m = Math.floor(Math.max(0, ms) / 60000);
    if (m < 1) return { unit: 'now', n: 0, old: false };
    if (m < 60) return { unit: 'min', n: m, old: false };
    if (ms < DAY_MS) return { unit: 'hr', n: Math.floor(m / 60), old: false };
    return { unit: 'day', n: Math.floor(ms / DAY_MS), old: true };
  }

  // Group orders by customer: [{ custId, name, phone, orders:[...] }] (orders newest first).
  function customers(orders) {
    const m = new Map();
    for (const o of orders) {
      if (!m.has(o.custId)) m.set(o.custId, { custId: o.custId, name: o.name, phone: o.phone, orders: [] });
      m.get(o.custId).orders.push(o);
    }
    for (const c of m.values()) c.orders.sort(newestFirst);
    return [...m.values()];
  }

  /* Lookup over open orders (REQ-MCQ-3): exact challan (leading zeros optional) or order code, else a phone prefix of 5+ digits.
   * Returns null, { kind:'order', custId, orderId }, { kind:'customer', custId } or { kind:'many', orders } when the key
   * matches more than one customer (the caller shows those orders to pick from). */
  function lookup(orders, raw) {
    const k = String(raw || '').trim().toUpperCase().replace(/\s+/g, '');
    if (!k) return null;
    const exact = orders.filter(o => k === o.code.toUpperCase() || (o.challan && (k === o.challan || (/^\d+$/.test(k) && stripZeros(k) !== '' && stripZeros(k) === stripZeros(o.challan)))));
    if (exact.length) {
      const ids = new Set(exact.map(o => o.custId));
      if (ids.size === 1) { const o = exact.sort(newestFirst)[0]; return { kind: 'order', custId: o.custId, orderId: exact.length === 1 ? o.id : null, orderIds: exact.map(x => x.id) }; }
      return { kind: 'many', orders: exact.sort(newestFirst) };
    }
    const digits = k.replace(/^\+/, '');
    if (/^\d{5,}$/.test(digits)) {
      const hit = orders.filter(o => { const n = phoneNational(o.phone), all = phoneDigits(o.phone); return (n && n.startsWith(digits)) || (all && all.startsWith(digits)); });
      const ids = new Set(hit.map(o => o.custId));
      if (ids.size === 1) return { kind: 'customer', custId: hit[0].custId };
      if (ids.size > 1) return { kind: 'many', orders: hit.sort(newestFirst) };
    }
    return null;
  }

  // Live filter for the open-orders list (REQ-MCQ-2): substring of code, challan or name; phone once 3+ digits are typed.
  function filterOrders(orders, filter) {
    const f = String(filter || '').trim().toLowerCase(), fd = f.replace(/\D/g, '');
    const all = orders.slice().sort(newestFirst);
    if (!f) return all;
    return all.filter(o => o.code.toLowerCase().includes(f) || (o.challan && o.challan.includes(f)) || o.name.toLowerCase().includes(f)
      || (fd.length >= 3 && fd.length === f.replace(/[\s+-]/g, '').length && phoneDigits(o.phone).includes(fd)));
  }

  /* ---------- Amounts ---------- */
  // Rupee text -> paise, clamped to 0..balance; anything unparsable or negative counts as 0 (REQ-MCQ-4).
  function clampPaise(raw, balPaise) {
    const v = Math.round(parseFloat(String(raw).replace(/,/g, '')) * 100);
    if (!(v >= 0)) return 0;
    return Math.min(v, Math.max(0, balPaise | 0));
  }
  // Strict rupee parser for agents: returns paise or throws (no silent clamping on the CLI path).
  function parseRupeesStrict(raw) {
    const s = String(raw).trim();
    if (!/^\d+(\.\d{1,2})?$/.test(s)) throw new McqError('bad_amount', `Amount must be rupees with up to 2 decimals, got "${raw}"`);
    const [r, p = ''] = s.split('.');
    const v = Number(r) * 100 + Number((p + '00').slice(0, 2));
    if (!Number.isSafeInteger(v)) throw new McqError('bad_amount', 'Amount too large');
    return v;
  }
  const rs = paise => '₹' + (paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const rsPlain = paise => 'Rs ' + (paise / 100).toFixed(2);

  /* ---------- Selections and plan ---------- */
  // The portal moves one step at a time (e.g. picked_up -> processing -> ready_for_delivery -> delivered).
  // statusPath returns the steps to reach the target, or null. The first step must be one the portal lists for the
  // order now; each later step is checked against the portal again when it is applied.
  const FORWARD = ['processing', 'ready_for_delivery', 'delivered'];
  const BEFORE_PROCESSING = ['pending', 'pickup_scheduled', 'picked_up'];
  function statusPath(o, target) {
    if (!target || target === o.status) return [];
    if (o.transitions.includes(target)) return [target];
    const ti = FORWARD.indexOf(target);
    if (ti < 0) return null;
    let from;
    if (BEFORE_PROCESSING.includes(o.status)) from = 0;
    else { const i = FORWARD.indexOf(o.status); if (i < 0 || i >= ti) return null; from = i + 1; }
    const steps = FORWARD.slice(from, ti + 1);
    return steps.length && o.transitions.includes(steps[0]) ? steps : null;
  }
  // A target is allowed when it keeps the status or a path of portal-accepted steps reaches it.
  function canTarget(o, to) {
    const s = TARGETS[to];
    return !!s && statusPath(o, s) !== null;
  }
  // Default for a freshly selected order (rev 11): Ready for Delivery -> Delivered + full balance by UPI;
  // else Ready for pickup, Unpaid. pay: 'unpaid' | 'cash' | 'upi' (Unpaid always means amt 0).
  function defaults(o) {
    if (o.status === 'ready_for_delivery') {
      const to = canTarget(o, 'deliv') ? 'deliv' : 'ready';
      return to === 'deliv' && o.balPaise > 0 ? { to, amt: o.balPaise, pay: 'upi' } : { to, amt: 0, pay: 'unpaid' };
    }
    if (canTarget(o, 'ready')) return { to: 'ready', amt: 0, pay: 'unpaid' };
    return { to: null, amt: 0, pay: 'unpaid' };
  }
  // The per-challan payment tracker (rev 11) kept in sync with the amount: Unpaid locks it at 0, typing 0 means Unpaid,
  // and typing an amount while Unpaid switches to UPI. Returns the new { pay, amt } (amt clamped to the balance).
  function syncPay(o, { pay, amt }, change) {
    const bal = Math.max(0, o.balPaise | 0);
    if (bal === 0) return { pay: 'unpaid', amt: 0 };
    if (change === 'pay') {
      if (pay === 'unpaid') return { pay, amt: 0 };
      return { pay, amt: amt > 0 ? Math.min(amt, bal) : bal };        // Cash/UPI from Unpaid collect the full balance
    }
    const v = Math.min(Math.max(0, amt | 0), bal);
    if (v === 0) return { pay: 'unpaid', amt: 0 };
    return { pay: pay === 'unpaid' || !pay ? 'upi' : pay, amt: v };
  }
  // 'UPI', 'Cash' or 'UPI + Cash' for a set of methods (a plan's, or a list).
  const methodsLabel = ms => [...new Set(ms || [])].filter(m => METHOD_LABEL[m]).sort((a, b) => (a === 'upi' ? -1 : b === 'upi' ? 1 : 0)).map(m => METHOD_LABEL[m]).join(' + ');
  // Orders that would change: a status change or something to collect.
  function picked(orders, sel) {
    return orders.map(o => sel.has(o.id) ? { o, s: sel.get(o.id) } : null).filter(Boolean)
      .filter(({ o, s }) => s.amt > 0 || (s.to && TARGETS[s.to] !== o.status));
  }

  /* Freeze exactly what Apply will do (REQ-MCQ-4/5). items: [{ order, to: 'ready'|'deliv'|null, amt: paise, method? }].
   * Each item is paid with its own method (rev 11: chosen per challan); `method` is the default for items without one
   * (the CLI's single --method). plan.methods lists the methods used; plan.method is the only one, or 'mixed'. */
  const lowerOrNull = m => (m == null ? null : String(m).toLowerCase());
  function buildPlan({ customer, items, method, print, source }) {
    if (!customer || !Array.isArray(items) || !items.length) throw new McqError('empty_plan', 'Nothing to apply');
    const out = items.map(({ order: o, to, amt, method: im }) => {
      const m = lowerOrNull(im != null ? im : method);
      if (o.custId !== customer.custId) throw new McqError('orders_span_customers', 'All orders in one apply must belong to one customer');
      if (!isOpen(o)) throw new McqError('not_open', `${o.code} is ${o.status}; only open orders can be changed`);
      if (!isInt(amt) || amt < 0) throw new McqError('bad_amount', `${o.code}: bad amount`);
      if (amt > o.balPaise) throw new McqError('amount_exceeds_balance', `${o.code}: ${rsPlain(amt)} is more than the balance ${rsPlain(o.balPaise)}`);
      if (to != null && !TARGETS[to]) throw new McqError('bad_target', `${o.code}: unknown target ${to}`);
      if (to != null && !canTarget(o, to)) throw new McqError('transition_not_allowed', `${o.code}: the portal does not allow ${o.status} -> ${TARGETS[to]}`);
      const toStatus = to && TARGETS[to] !== o.status ? TARGETS[to] : null;
      const steps = toStatus ? statusPath(o, toStatus) : [];
      if (amt > 0 && !Object.values(METHODS).includes(m)) throw new McqError('bad_method', `${o.code}: choose UPI or Cash for the payment`);
      return Object.freeze({ id: o.id, code: o.code, challan: o.challan, items: o.items, fromStatus: o.status, toStatus, to: toStatus ? to : null,
        steps: Object.freeze(steps), amountPaise: amt, method: amt > 0 ? m : null, balPaise: o.balPaise, totalPaise: o.totalPaise });
    }).filter(i => i.toStatus || i.amountPaise > 0);
    if (!out.length) throw new McqError('empty_plan', 'Nothing would change');
    if (new Set(out.map(i => i.id)).size !== out.length) throw new McqError('duplicate_order', 'An order is listed twice');
    const collect = out.reduce((a, i) => a + i.amountPaise, 0);
    const methods = Object.values(METHODS).filter(m => out.some(i => i.method === m));
    return Object.freeze({ custId: customer.custId, name: customer.name, phone: customer.phone,
      method: methods.length > 1 ? 'mixed' : methods[0] || null, methods: Object.freeze(methods),
      print: !!print, source: source || 'panel', items: Object.freeze(out), collectPaise: collect });
  }

  /* ---------- Bulk edit (mock v6): one target for many orders, across customers ---------- */
  // Bulk targets -> portal status. 'proc' and 'ready' collect nothing; 'deliv' collects the full balance by UPI.
  const BULK_TARGETS = { proc: 'processing', ready: 'ready_for_delivery', deliv: 'delivered' };
  // Order of the counter workflow: pending < processing < ready_for_delivery < delivered. The steps before processing
  // count as pending; out_for_delivery sits between ready and delivered (moving it to Ready is a move back).
  const STATUS_RANK = { pending: 0, pickup_scheduled: 0, picked_up: 0, processing: 1, ready_for_delivery: 2, out_for_delivery: 2.5, delivered: 3 };
  const isBackward = (from, to) => from in STATUS_RANK && to in STATUS_RANK && STATUS_RANK[to] < STATUS_RANK[from];
  /* buildBulkPlan({ orders, to, print }) freezes what a bulk button does, in challan order:
   * - items: orders that would change. backward marks a move to an earlier status (the panel asks first);
   *   allowed is false when no portal-accepted path reaches the target now (the executor re-reads, refuses and reports it,
   *   writing nothing). Delivered pays the whole balance by UPI; the other targets pay nothing.
   * - skipped: { reason: 'same' } already at the target, { reason: 'closed' } no longer open (never changed by bulk). */
  const byChallan = (a, b) => (stripZeros(a.challan) || a.code).localeCompare(stripZeros(b.challan) || b.code, 'en', { numeric: true }) || a.code.localeCompare(b.code);
  function buildBulkPlan({ orders, to, print, source }) {
    const target = BULK_TARGETS[to];
    if (!target) throw new McqError('bad_target', `Unknown bulk target ${to}`);
    if (!Array.isArray(orders) || !orders.length) throw new McqError('empty_plan', 'No orders selected');
    if (new Set(orders.map(o => o.id)).size !== orders.length) throw new McqError('duplicate_order', 'An order is listed twice');
    const items = [], skipped = [];
    for (const o of orders.slice().sort(byChallan)) {
      const base = { id: o.id, code: o.code, challan: o.challan, name: o.name, phone: o.phone, items: o.items, fromStatus: o.status, balPaise: o.balPaise, totalPaise: o.totalPaise };
      if (o.status === target) { skipped.push(Object.freeze({ ...base, reason: 'same' })); continue; }
      if (!isOpen(o)) { skipped.push(Object.freeze({ ...base, reason: 'closed' })); continue; }
      const steps = statusPath(o, target), amt = to === 'deliv' ? o.balPaise : 0;
      items.push(Object.freeze({ ...base, toStatus: target, to, steps: Object.freeze(steps || [target]), allowed: steps !== null,
        backward: isBackward(o.status, target), amountPaise: amt, method: amt > 0 ? METHODS.UPI : null }));
    }
    const collect = items.reduce((a, i) => a + i.amountPaise, 0);
    return Object.freeze({ bulk: true, to, toStatus: target, method: collect ? METHODS.UPI : null, methods: Object.freeze(collect ? [METHODS.UPI] : []),
      print: !!print, source: source || 'panel', items: Object.freeze(items), skipped: Object.freeze(skipped), collectPaise: collect,
      hasBackward: items.some(i => i.backward) });
  }

  // One key per order + amount + balance at confirm time: a retry or double click of the same plan reuses it,
  // while a later, separate payment of the same amount (different balance) gets a new key.
  const idemKey = item => `mcq-${item.id}-${item.amountPaise}-${item.balPaise}`;

  /* ---------- Executor (REQ-MCQ-5) ---------- */
  // api: { getOrder(id) -> normalized order, patchStatus(id, { toStatus, version }), postPayment(id, { method, amountInPaise }, key) }
  // Returns one result per plan item; never throws for portal errors (they are reported per order).
  async function executePlan(plan, api, onStep) {
    const results = [];
    for (const item of plan.items) {
      const r = { id: item.id, code: item.code, status: item.toStatus ? 'pending' : 'none', statusErr: '', pay: item.amountPaise > 0 ? 'pending' : 'none', payErr: '', paidPaise: 0, balAfterPaise: null };
      results.push(r);
      if (item.toStatus) {
        // Walk the confirmed steps; re-read before each one and stop at the first the portal refuses.
        const steps = item.steps && item.steps.length ? item.steps : [item.toStatus];
        try {
          for (let guard = 0; ; guard++) {
            const cur = await api.getOrder(item.id);
            if (guard > steps.length) { r.status = 'error'; r.statusErr = `Status did not move past ${cur.status}`; break; }
            r.reached = cur.status;
            if (cur.status === item.toStatus) { r.status = 'ok'; break; }
            const at = steps.indexOf(cur.status), next = steps[at + 1];   // at = -1 before the first step
            if (!next || !cur.transitions.includes(next)) { r.status = 'error'; r.statusErr = `Portal does not allow ${cur.status} -> ${next || item.toStatus}`; break; }
            await api.patchStatus(item.id, { toStatus: next, version: cur.version });
          }
        } catch (e) { r.status = 'error'; r.statusErr = errText(e); }
      }
      if (item.amountPaise > 0) {
        if (r.status === 'error') { r.pay = 'skipped'; r.payErr = 'Payment not attempted because the status change failed'; }
        else await payOnce(plan, item, r, api);
      }
      if (onStep) onStep(r);
    }
    return results;
  }
  // The method an item is paid with (its own; plans frozen before rev 11 carried one plan-wide method).
  const itemMethod = (plan, item) => item.method || (plan.method !== 'mixed' ? plan.method : null);
  // Pay one plan item: re-read the balance first and pay only if it is still what was confirmed.
  async function payOnce(plan, item, r, api) {
    try {
      const cur = await api.getOrder(item.id);
      if (cur.balPaise === item.balPaise) {
        await api.postPayment(item.id, { method: itemMethod(plan, item), amountInPaise: item.amountPaise }, idemKey(item));
        r.pay = 'ok'; r.payErr = ''; r.paidPaise = item.amountPaise;
        try { r.balAfterPaise = (await api.getOrder(item.id)).balPaise; } catch { r.balAfterPaise = item.balPaise - item.amountPaise; }
      } else if (cur.balPaise === item.balPaise - item.amountPaise && cur.payments.some(p => p.amountPaise === item.amountPaise && p.method === itemMethod(plan, item))) {
        // An earlier attempt of this same plan went through (e.g. the response was lost): count it, do not pay again.
        r.pay = 'ok'; r.payErr = ''; r.paidPaise = item.amountPaise; r.balAfterPaise = cur.balPaise; r.already = true;
      } else {
        r.pay = 'error'; r.balAfterPaise = cur.balPaise;
        r.payErr = `Balance changed since confirm (now ${rsPlain(cur.balPaise)}); nothing paid`;
        r.balanceChanged = true;
      }
    } catch (e) { r.pay = 'error'; r.payErr = errText(e); }
    return r;
  }
  // Retry only the payment of one failed item (same key, same re-read rule).
  async function retryPayment(plan, results, code, api) {
    const item = plan.items.find(i => i.code === code), r = results.find(x => x.code === code);
    if (!item || !r || r.pay !== 'error' || r.balanceChanged) return r;
    return payOnce(plan, item, r, api);
  }
  const errText = e => (e && e.message ? String(e.message) : String(e)).slice(0, 300);

  /* ---------- Receipt (REQ-MCQ-6) ---------- */
  // 80 mm thermal receipt, English, 36 columns (as in the approved mock).
  const W = 36;
  const center = s => { s = String(s).slice(0, W); return ' '.repeat(Math.max(0, Math.floor((W - s.length) / 2))) + s; };
  const row = (l, r) => { l = String(l); r = String(r); return l.slice(0, Math.max(1, W - r.length - 1)).padEnd(W - r.length) + r; };
  function receiptLines(plan, results, { now, storeName, storeCode } = {}) {
    const ok = new Set((results || []).filter(r => r.pay === 'ok').map(r => r.id));
    const paidRows = plan.items.filter(i => i.amountPaise > 0 && ok.has(i.id));
    const dash = '-'.repeat(W);
    const when = (now || new Date()).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' });
    const lines = [center(`${String(storeName || 'MyCleaners').toUpperCase()}${storeCode ? ` (${storeCode})` : ''}`), center('PAYMENT RECEIPT'), dash, when,
      'Customer: ' + plan.name, 'Phone:    ' + phoneShow(plan.phone), dash];
    let paid = 0;
    for (const i of paidRows) {
      paid += i.amountPaise;
      lines.push(row(`${i.code} (${METHOD_LABEL[itemMethod(plan, i)] || '-'})`, rs(i.amountPaise)));
      if (i.items) lines.push('  ' + i.items.slice(0, W - 4));
    }
    const due = plan.items.reduce((a, i) => a + (ok.has(i.id) ? i.balPaise - i.amountPaise : i.balPaise), 0);
    const ms = methodsLabel(paidRows.map(i => itemMethod(plan, i))) || '-';
    lines.push(dash, row(`PAID (${ms})`, rs(paid)), row('Balance due', rs(due)), dash, center('Thank you! Visit again.'));
    return { text: lines.join('\n'), paidPaise: paid, duePaise: due, paidCount: paidRows.length };
  }

  /* ---------- Final bill: bold RAW ESC/POS, 48 columns (receipt printer template, 80 mm) ---------- */
  // One bill per order (paid now, or set to Ready to pick up / Delivered), built from the order as the portal reports it after Apply.
  // billModel() is plain JSON (it travels extension -> helper); billLines() lays it out; escposBytes() encodes it.
  const BW = 48, BRAND = 'mycleaners.in';
  const SIZE = { normal: 0x00, tall: 0x01, big: 0x11 };   // GS ! n: normal / double height / double width + height
  const ascii = s => String(s == null ? '' : s).replace(/₹/g, 'Rs.').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[\r\n\t]+/g, ' ').replace(/[^\x20-\x7e]/g, '?');
  const money = p => (p / 100).toFixed(2);
  const intOr = (v, d) => (isInt(v) ? v : d);
  const ist = t => { const d = new Date(new Date(t).getTime() + 330 * 60000); return Number.isNaN(d.getTime()) ? null : d; };
  const two = n => String(n).padStart(2, '0');
  const dmy = t => { const d = ist(t); return d ? `${two(d.getUTCDate())}/${two(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}` : ''; };
  // Header stamp as on the store's receipt: mm/dd/yy, h:mm AM/PM (IST).
  const mdyTime = t => {
    const d = ist(t); if (!d) return '';
    const h = d.getUTCHours();
    return `${two(d.getUTCMonth() + 1)}/${two(d.getUTCDate())}/${two(d.getUTCFullYear() % 100)}, ${(h % 12) || 12}:${two(d.getUTCMinutes())} ${h < 12 ? 'AM' : 'PM'}`;
  };
  const words = s => String(s || '').replace(/_/g, ' ').trim().toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase());

  // The typed description of a custom, starch or custom home-cleaning line (the portal keeps it in the line's notes
  // and titles the line by it, on the order page and in its own bill), else ''. Other lines are titled by their item.
  function customTitle(i) {
    const si = (i && i.serviceItem) || {}, name = String(si.name || ''), notes = String((i && i.notes) || '').trim();
    const byNote = (si.service === 'home_cleaning' && name.includes('Custom Home Cleaning')) || (si.service === 'custom' && name.includes('Custom Item')) || si.service === 'starch';
    return byNote ? notes : '';
  }

  // Item lines of a raw portal order, grouped by service (e.g. CUSTOM, DRY CLEAN).
  function billItems(raw) {
    const groups = new Map();
    for (const i of Array.isArray(raw && raw.items) ? raw.items : []) {
      if (!i || typeof i !== 'object') continue;
      const si = i.serviceItem || {};
      // Wt/Qty as the portal has it (finalized weight/quantity first); null prints as '-'.
      const qty = typeof i.finalizedQuantity === 'number' ? i.finalizedQuantity : typeof i.quantity === 'number' ? i.quantity : null;
      const rate = intOr(i.priceInPaise, 0);
      const amount = intOr(i.lineTotalInPaise, Math.round(rate * (qty == null ? 1 : qty)));
      const g = String(si.service || si.category || 'Items').replace(/_/g, ' ').toUpperCase();
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push({ name: String(customTitle(i) || si.name || si.item || 'Item').toUpperCase(), qty, ratePaise: rate, amountPaise: amount });
    }
    return [...groups].map(([name, lines]) => ({ name, lines }));
  }

  /* billModel(rawOrder, { storeName, method, now }) -> JSON bill. rawOrder is the portal's order (re-read after Apply);
   * method is the payment method just used (else the latest paid payment's method). */
  function billModel(raw, { storeName, method, now } = {}) {
    const o = normOrder(raw), md = (raw && raw.metadata) || {};
    const groups = billItems(raw);
    const lineSum = groups.reduce((a, g) => a + g.lines.reduce((b, l) => b + l.amountPaise, 0), 0);
    const qtySum = groups.reduce((a, g) => a + g.lines.reduce((b, l) => b + (isInt(l.qty) ? l.qty : 1), 0), 0);
    const paid = isInt(raw.paidInPaise) ? raw.paidInPaise : Math.max(0, o.totalPaise - o.balPaise);
    const lastPaid = o.payments.filter(p => p.status === 'paid').sort((a, b) => b.at.localeCompare(a.at))[0];
    return {
      v: 1,
      when: new Date(now || Date.now()).toISOString(),
      // The portal's order number when it is short enough for the header (it is often a long MC-<uuid>), else the challan.
      receiptNo: typeof raw.orderNumber === 'string' && raw.orderNumber && raw.orderNumber.length <= 20 ? raw.orderNumber : (o.challan || o.code),
      storeName: String(storeName || (raw.store && raw.store.name) || ''),
      code: o.code, challan: o.challan, createdAt: o.createdAt,
      name: o.name, phone: phoneNational(o.phone) || o.phone,
      delivery: words(md.deliveryPreference || raw.orderType || ''),
      groups,
      subtotalPaise: intOr(raw.subtotalInPaise, lineSum),
      totalPaise: o.totalPaise,
      pieces: intOr(md.garmentCount, intOr(raw.clothCount, qtySum)),
      paidPaise: paid,
      balPaise: o.balPaise,
      method: paid > 0 ? (method || (lastPaid && lastPaid.method) || null) : null,
    };
  }

  const fitLR = (l, r, w = BW) => { r = String(r).slice(0, w); l = String(l).slice(0, Math.max(0, w - r.length - 1)); return l + r.padStart(w - l.length); };
  // Word-wrap an item name into the 20-column field (long words are split; at most 3 rows, the last one cut).
  function wrapName(s, w = 20, max = 3) {
    const out = []; let cur = '';
    for (const word of String(s).split(/\s+/).filter(Boolean)) {
      let wd = word;
      while (wd.length > w) { if (cur) { out.push(cur); cur = ''; } out.push(wd.slice(0, w)); wd = wd.slice(w); }
      if (!cur) cur = wd;
      else if (cur.length + 1 + wd.length <= w) cur += ' ' + wd;
      else { out.push(cur); cur = wd; }
    }
    if (cur || !out.length) out.push(cur);
    return out.slice(0, max);
  }
  // Wt/Qty value: at most 5 characters, so a full 20-character name still has a space before it.
  const qtyText = q => (q == null || typeof q !== 'number' || !Number.isFinite(q) ? '-' : isInt(q) ? String(q) : q.toFixed(3).replace(/0+$/, '').replace(/\.$/, '')).slice(0, 5);
  const itemRow = (name, qty, rate, amt) => name.padEnd(20).slice(0, 20) + qty.slice(0, 6).padStart(6) + rate.slice(-10).padStart(11) + amt.slice(-10).padStart(11);
  const statusWord = m => (m.balPaise <= 0 ? 'PAID' : m.paidPaise > 0 ? 'PARTLY PAID' : 'UNPAID');

  /* billLines(model, cfg) -> [{ t, b, h, a, f, lb }] following the store's receipt photo (spec v2):
   * t text (ASCII, <= 48 cols, <= 24 at double width), b bold line, lb bold label ranges [[from, to)], h GS ! size,
   * a align (1 = centre), f font (1 = Font B, small). Only the line items are bold + double height.
   * cfg (from the helper's config): { brand, storeName, address } override or fill in the header. */
  function billLines(m, cfg = {}) {
    const L = [];
    const put = (t, { b = false, h = SIZE.normal, a = 0, f = 0, labels } = {}) => {
      const w = h === SIZE.big ? BW / 2 : BW, text = ascii(t).slice(0, w);
      const lb = (labels || []).map(s => { const i = text.indexOf(s); return i < 0 ? null : [i, i + s.length]; }).filter(Boolean);
      L.push({ t: text, b, h, a, f, ...(lb.length ? { lb } : {}) });
    };
    const DOT = '.'.repeat(BW), SOLID = '-'.repeat(BW);
    put(fitLR(mdyTime(m.when), `Receipt ${ascii(m.receiptNo)}`));
    put('');
    put(cfg.brand || BRAND, { a: 1, b: true, h: SIZE.big });
    put('');
    put(cfg.storeName || m.storeName || 'MyCleaners', { a: 1, b: true, h: SIZE.tall });
    for (const part of String(cfg.address || '').split(/\n|\s*\|\s*/).filter(Boolean)) for (const r of wrapName(ascii(part), BW, 3)) put(r, { a: 1, f: 1 });
    put(DOT);
    put(fitLR(`Order: ${ascii(m.code)}`, m.createdAt ? `Date: ${dmy(m.createdAt)}` : ''), { labels: ['Order:', 'Date:'] });
    if (m.challan) put(`Challan: ${ascii(m.challan)}`, { labels: ['Challan:'] });
    put(DOT);
    put(`Customer: ${ascii(m.name).toUpperCase()}`, { labels: ['Customer:'] });
    put(`Mobile: ${ascii(m.phone)}`, { labels: ['Mobile:'] });
    put(`Delivery: ${ascii(m.delivery) || '-'}`, { labels: ['Delivery:'] });
    put(DOT);
    put(itemRow('Item', 'Wt/Qty', 'Rate', 'Amt'), { b: true });
    put(SOLID);
    for (const g of m.groups || []) {
      put(g.name, { b: true });
      for (const l of g.lines || []) {
        const rows = wrapName(ascii(l.name));
        put(itemRow(rows[0], qtyText(l.qty), money(l.ratePaise), money(l.amountPaise)), { b: true, h: SIZE.tall });
        for (const r of rows.slice(1)) put(r, { b: true, h: SIZE.tall });
      }
    }
    put(SOLID);
    put(fitLR('Subtotal', money(m.subtotalPaise)));
    put(DOT);
    put(fitLR(`Total (${m.pieces} pcs)`, `Rs. ${money(m.totalPaise)}`), { b: true, h: SIZE.tall });
    put(fitLR('Paid', money(m.paidPaise)));
    // Status and Bal share one line, as on the photo; the method is added only if it fits.
    const bal = `Bal: Rs. ${money(Math.max(0, m.balPaise))}`, st = `Status: ${statusWord(m)}`;
    const withMethod = m.method && m.paidPaise > 0 ? `${st} (${METHOD_LABEL[m.method] || ascii(m.method).toUpperCase()})` : st;
    put(fitLR(withMethod.length + 1 + bal.length <= BW ? withMethod : st, bal), { b: true });
    put(DOT);
    put('Thank you for choosing MyCleaners!', { a: 1, b: true });
    put('Terms and conditions apply', { a: 1, f: 1 });
    return L;
  }

  // ESC/POS encoding of billLines(): init, PC437, extra density, per-line style changes, feed 5, partial cut.
  function escposBytes(lines) {
    const out = [0x1b, 0x40, 0x1b, 0x74, 0x00, 0x1d, 0x45, 0x01];
    let a = 0, b = 0, h = 0, f = 0;
    const bold = nb => { if (nb !== b) { out.push(0x1b, 0x45, nb); b = nb; } };
    const style = (na, nf, nh) => {
      if (na !== a) { out.push(0x1b, 0x61, na); a = na; }
      if (nf !== f) { out.push(0x1b, 0x4d, nf); f = nf; }
      if (nh !== h) { out.push(0x1d, 0x21, nh); h = nh; }
    };
    for (const l of lines) {
      const text = ascii(l.t), lb = l.lb || [];
      style(l.a ? 1 : 0, l.f ? 1 : 0, l.h & 0x11);
      for (let i = 0; i < text.length; i++) {
        bold(l.b || lb.some(([s, e]) => i >= s && i < e) ? 1 : 0);
        out.push(text.charCodeAt(i));
      }
      if (!text.length) bold(l.b ? 1 : 0);
      out.push(0x0a);
    }
    bold(0); style(0, 0, 0);
    out.push(0x1b, 0x64, 0x05, 0x1d, 0x56, 0x42, 0x00);
    return Uint8Array.from(out);
  }

  // Plain-text view of billLines() for `mcq print --text`: centred lines padded within 48 columns, sizes and fonts ignored.
  const billText = lines => lines.map(l => (l.a ? ' '.repeat(Math.max(0, Math.floor((BW - l.t.length) / 2))) + l.t : l.t)).join('\n');

  // Which plan items get a bill (rev 6): orders paid now, and orders moved to Ready to pick up or Delivered
  // (a Ready bill is usually printed before delivery and shows what is still due).
  const billIds = (plan, results) => new Set((results || []).filter(r => {
    const i = plan.items.find(x => x.id === r.id);
    return i && (r.pay === 'ok' || (r.status === 'ok' && (i.toStatus === TARGETS.ready || i.toStatus === TARGETS.deliv)));
  }).map(r => r.id));

  // Bills read fresh from the portal, so Paid / Status / Bal include what was just recorded.
  async function finalBills(api, plan, results, { storeName, now } = {}) {
    const ids = billIds(plan, results), paidNow = new Set((results || []).filter(r => r.pay === 'ok').map(r => r.id));
    const bills = [];
    for (const i of plan.items) {
      if (!ids.has(i.id) || !api.getOrderRaw) continue;
      try { bills.push(billModel(await api.getOrderRaw(i.id), { storeName, method: paidNow.has(i.id) ? itemMethod(plan, i) : null, now })); } catch { /* skip this bill */ }
    }
    return bills;
  }

  return { OPEN_STATUSES, TARGETS, METHODS, METHOD_LABEL, McqError, normOrder, isOpen, phoneDigits, phoneNational, phoneShow, customers, customTitle,
    lookup, filterOrders, clampPaise, parseRupeesStrict, rs, rsPlain, statusPath, canTarget, defaults, syncPay, methodsLabel, itemMethod, picked, buildPlan, idemKey,
    BULK_TARGETS, STATUS_RANK, isBackward, buildBulkPlan,
    executePlan, payOnce, retryPayment, receiptLines, newestFirst, orderAge, challanShow,
    billModel, billLines, escposBytes, billText, billIds, finalBills, wrapName, BILL_WIDTH: BW };
});
