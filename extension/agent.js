/* Agent commands (REQ-MCQ-8), run in the portal tab's content script on behalf of the local `mcq` CLI.
 * handle(ctx, cmd, args) -> plain JSON. ctx: { api, lock, printBills(bills) / printTags(tags) -> { via, printer?, error? }, onChanged() }.
 * Writes happen only for `apply`, `cancel`, `rebill` and `create-orders` with confirm:true; everything else (print included) is read-only. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./core.js'), require('./orders.js'), require('./tags.js'), require('./lists.js'));
  else root.MCQAgent = factory(root.MCQCore, root.MCQOrders, root.MCQTags, root.MCQLists);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Core, Orders, Tags, Lists) {
  'use strict';
  const { McqError } = Core;
  const MAX_ROWS = 500;
  const LOOKUP_PARALLEL = 4;       // portal reads at a time while checking an import

  // Run fn over xs, n at a time, keeping order.
  async function pool(xs, n, fn) {
    const out = new Array(xs.length); let i = 0;
    await Promise.all(Array.from({ length: Math.min(n, xs.length) }, async () => { while (i < xs.length) { const k = i++; out[k] = await fn(xs[k]); } }));
    return out;
  }

  // challanKey -> [{ code, status }] over every order of the store (any status).
  async function challanIndex(api) {
    const idx = {};
    for (const o of await api.allChallans()) { if (!o.challan) continue; const k = Orders.challanKey(o.challan); (idx[k] = idx[k] || []).push({ code: o.code, status: o.status }); }
    return idx;
  }

  // Orders already carrying this challan, re-read just before a create. The portal search is a substring match
  // (leading zeros are fine), but needs 2+ characters and stops at 50 rows: then read every order instead.
  async function challanUsers(api, challan) {
    const key = Orders.challanKey(challan);
    const r = await api.ordersWithChallan(key, c => Orders.challanKey(c) === key);
    if (r.complete) return r.orders;
    return (await challanIndex(api))[key] || [];
  }

  /* Check rows against the live pricelist, challans and customers (all reads). -> { store, rows } */
  async function checkOrders(api, rawRows) {
    const store = await api.store();
    const cat = Orders.catalog(await api.pricelist(store.id));
    const rows = Orders.checkRows(rawRows, cat, { gstMode: store.gstMode });
    const phones = [...new Set(rows.filter(r => Orders.validPhone(r.phone)).map(r => r.phone))];
    const customers = {}, existing = await challanIndex(api);
    await pool(phones, LOOKUP_PARALLEL, async p => {
      const hit = (await api.customers(p)).find(c => c && Orders.normPhone(c.phone) === p);
      customers[p] = hit ? { name: String(hit.name || '').trim(), orderCount: hit.orderCount } : null;
    });
    return { store, rows: Orders.applyPortal(rows, { existing, customers }) };
  }
  const TO = { ready: 'ready', delivered: 'deliv', keep: null };

  const row = o => ({ code: o.code, challan: o.challan, status: o.status, customer: o.name, phone: Core.phoneShow(o.phone),
    totalPaise: o.totalPaise, balancePaise: o.balPaise, items: o.items, createdAt: o.createdAt,
    allowed: ['ready', 'delivered'].filter(x => Core.canTarget(o, TO[x])) });

  // Resolve one order key (order code or challan) to exactly one open order (any status with any: true), read fresh
  // from the portal.
  async function resolveOrder(api, key, { any = false } = {}) {
    const k = String(key || '').trim();
    if (!k) throw new McqError('bad_order', 'Empty order key');
    if (/^\+?\d{6,}$/.test(k) && k.replace(/^\+/, '').length >= 10) throw new McqError('bad_order', `"${k}" looks like a phone number; name orders by code or challan (use mcq find first)`);
    const found = (await api.search(k)).filter(o => any || Core.isOpen(o));
    const hit = Core.lookup(found, k);
    if (!hit) throw new McqError('order_not_found', `No ${any ? '' : 'open '}order "${k}"`);
    if (hit.kind === 'customer') throw new McqError('bad_order', `"${k}" matches a phone number, not an order; name orders by code or challan`);
    if (hit.kind === 'many') throw new McqError('ambiguous_order', `"${k}" matches orders of more than one customer; use the order code`);
    if (!hit.orderId) throw new McqError('ambiguous_order', `"${k}" matches several orders; use the order code`);
    return api.getOrder(hit.orderId);
  }

  /* ---------- Cancel (mcq cancel) ----------
   * Same rules as the portal's order page, plus one: an order with any payment recorded is never cancelled here (the
   * portal's cancel sends refund: true, and what that does to recorded payments is not visible; the user decided paid
   * orders are cancelled by hand in the portal). Every other status the portal's "Cancel order" button allows. */
  const CANCEL_REASON = 'Cancelled via dashboard';        // what the portal's own Cancel order sends
  const MAX_REASON = 200;
  const paidOf = o => Math.max(o.paidPaise | 0, o.totalPaise - o.balPaise, o.payments.filter(p => p.status === 'paid').reduce((s, p) => s + p.amountPaise, 0));
  // null when the order may be cancelled now, else { code, message }.
  function cancelRefusal(o) {
    if (o.status === 'cancelled') return { code: 'already_cancelled', message: `${o.code} is already cancelled` };
    const paid = paidOf(o);
    if (paid > 0) return { code: 'has_payments', message: `${o.code} has ${Core.rs(paid)} paid; orders with a payment are not cancelled by mcq (cancel it in the portal)` };
    return null;
  }
  const cancelRow = o => ({ id: o.id, code: o.code, challan: o.challan, status: o.status, customer: o.name, phone: Core.phoneShow(o.phone),
    totalPaise: o.totalPaise, paidPaise: paidOf(o), version: o.version, items: o.items });

  async function cancelOrders(ctx, args) {
    const api = ctx.api;
    const keys = Array.isArray(args.orders) ? args.orders.map(s => String(s).trim()).filter(Boolean) : [];
    if (!keys.length) throw new McqError('bad_args', 'cancel needs at least one --order');
    if (keys.length > 20) throw new McqError('bad_args', 'at most 20 orders per cancel');
    const reason = args.reason == null || String(args.reason).trim() === '' ? CANCEL_REASON : String(args.reason).trim();
    if (reason.length > MAX_REASON || /[\x00-\x1f\x7f]/.test(reason)) throw new McqError('bad_args', `reason: at most ${MAX_REASON} characters, no control characters`);
    const orders = [];
    for (const k of keys) {
      const o = await resolveOrder(api, k, { any: true });
      if (orders.some(x => x.id === o.id)) throw new McqError('duplicate_order', `"${k}" names ${o.code} again`);
      orders.push(o);
    }
    const items = orders.map(o => { const r = cancelRefusal(o); return { ...cancelRow(o), action: r ? (r.code === 'already_cancelled' ? 'skip' : 'refuse') : 'cancel', ...(r ? { refusal: r } : {}) }; });
    const plan = { reason, items };
    if (!args.confirm) return { dryRun: true, plan };
    const results = await ctx.lock.run(async () => {
      const out = [];
      for (const it of items) {
        if (it.action !== 'cancel') { out.push({ code: it.code, result: it.action === 'skip' ? 'skipped' : 'refused', error: it.refusal }); continue; }
        try {
          // Re-read just before the write: refuse when the order changed since the plan (paid, cancelled, edited).
          const now = await api.getOrder(it.id), r = cancelRefusal(now);
          if (r) { out.push({ code: it.code, result: r.code === 'already_cancelled' ? 'skipped' : 'refused', error: r }); continue; }
          if (now.version !== it.version) { out.push({ code: it.code, result: 'failed', error: { code: 'order_changed', message: `${it.code} changed since the plan; run the dry run again` } }); continue; }
          await api.cancelOrder(it.id, { reason, refund: true, version: now.version });
          const after = await api.getOrder(it.id);
          out.push(after.status === 'cancelled' ? { code: it.code, result: 'cancelled' }
            : { code: it.code, result: 'failed', error: { code: 'cancel_failed', message: `${it.code} is still ${after.status} after the cancel request` } });
        } catch (e) { out.push({ code: it.code, result: 'failed', error: { code: e.code || 'error', message: String(e.message || e).slice(0, 200) } }); }
      }
      return out;
    });
    if (ctx.onChanged && results.some(r => r.result === 'cancelled')) ctx.onChanged();
    const count = k => results.filter(r => r.result === k).length;
    return { dryRun: false, plan, results, cancelled: count('cancelled'), skipped: count('skipped'), refused: count('refused'), failed: count('failed') };
  }

  /* ---------- Re-bill (mcq rebill) ----------
   * The portal locks an order's bill when it is created, so a negotiated price is a new order: same customer, items,
   * notes and delivery, the new bill, challan with the next suffix (455 -> 455-2). Order of writes on confirm, each
   * stopping the run when it fails: create the new order -> check its total -> cancel the old one -> status steps,
   * payment and print on the new one (as mcq apply). The customer always keeps one open order: the old one stays
   * open until the new one exists with the right total. */
  const REBILL_BILL = ['final_total', 'discount_percent', 'discount_amount'];
  const REBILL_TO = { keep: null, processing: 'proc', ready: 'ready', delivered: 'deliv' };
  const NEW_ORDER_TRANSITIONS = ['pickup_scheduled', 'processing', 'cancelled'];   // a walk-in order starts picked_up
  function rebillRefusal(o) {
    if (o.status === 'cancelled' || o.status === 'delivered') return { code: 'bill_closed', message: `${o.code} is ${o.status}; only open orders are re-billed` };
    const paid = paidOf(o);
    if (paid > 0) return { code: 'has_payments', message: `${o.code} has ${Core.rs(paid)} paid; re-billing would cancel a paid order (change it in the portal)` };
    return null;
  }
  async function rebillOrder(ctx, args) {
    const api = ctx.api;
    const key = String(args.order || '').trim();
    if (!key) throw new McqError('bad_args', 'rebill needs --order');
    const bill = REBILL_BILL.filter(k => args[k] != null && args[k] !== '');
    if (bill.length > 1) throw new McqError('bad_args', `give only one of --final-total, --discount-percent, --discount-amount (got ${bill.length})`);
    if (args.express_percent != null && args.no_express) throw new McqError('bad_args', 'use either --express-percent or --no-express');
    const toKey = args.to == null ? 'keep' : String(args.to);
    if (!(toKey in REBILL_TO)) throw new McqError('bad_args', 'to must be keep, processing, ready or delivered');
    if (!bill.length && args.express_percent == null && !args.no_express) throw new McqError('bad_args', 'rebill needs a bill change: --final-total, --discount-percent, --discount-amount, --express-percent or --no-express');

    // Reads: the old order, store, price list, every challan.
    const found = await resolveOrder(api, key, { any: true });
    const raw = await api.getOrderRaw(found.id), old = Core.normOrder(raw);
    const store = await api.store();
    const cat = Orders.catalog(await api.pricelist(store.id));
    const all = await api.allChallans();
    const today = Orders.istDate(ctx.now ? ctx.now() : new Date());
    const { row, unsupported, warnings } = Orders.rowFromOrder(raw, cat, today);
    const refusal = rebillRefusal(old)
      || (unsupported.length ? { code: 'rebill_unsupported_items', message: `${old.code} has lines mcq cannot order again (${unsupported.slice(0, 5).join(', ')}); change it in the portal` } : null);
    let newChallan = null;
    try { newChallan = Orders.nextChallan(old.challan, all.map(o => o.challan)); } catch (e) { if (!refusal) throw e; }
    // The new bill: the change asked for, everything else as on the old order.
    if (bill.length) { for (const k of REBILL_BILL) delete row[k]; row[bill[0]] = String(args[bill[0]]); }
    if (args.discount_reason != null && args.discount_reason !== '') row.discount_reason = String(args.discount_reason);
    else if (bill.length && row.discount_reason && bill[0] !== 'discount_percent') delete row.discount_reason;
    if (args.no_express) { delete row.express; delete row.express_percent; }
    else if (args.express_percent != null) { row.express = 'yes'; row.express_percent = String(args.express_percent); }
    row.challan = newChallan || '';
    const existing = {};
    for (const o of all) { if (!o.challan) continue; const k = Orders.challanKey(o.challan); (existing[k] = existing[k] || []).push({ code: o.code, status: o.status }); }
    const [r] = Orders.applyPortal(Orders.checkRows([row], cat, { now: ctx.now ? ctx.now() : new Date(), gstMode: store.gstMode }),
      { existing, customers: { [row.phone]: { name: row.name, orderCount: 1 } } });
    r.warnings.unshift(...warnings);
    const oldBill = Orders.orderBill(raw);
    let problem = refusal || (r.errors.length ? { code: r.errors[0].code, message: r.errors[0].message, ...(r.errors[0].nearestPaise ? { nearestPaise: r.errors[0].nearestPaise } : {}) } : null);
    if (!problem && r.bill.totalPaise === oldBill.totalPaise && (r.extras.discountPercent || 0) === (oldBill.discountPercent || 0) && (r.extras.express ? r.extras.expressPercent : 0) === oldBill.expressPercent)
      problem = { code: 'no_bill_change', message: `the new bill would be the same as ${old.code}'s (${Core.rs(oldBill.totalPaise)})` };

    // After the re-create: collect and the status target, checked against the new total.
    const newTotal = r.bill ? r.bill.totalPaise : 0;
    let collectPaise = 0;
    if (args.collect === 'full') collectPaise = newTotal;
    else if (args.collect != null && args.collect !== '') collectPaise = Core.parseRupeesStrict(args.collect);
    if (collectPaise && !problem && collectPaise > newTotal) problem = { code: 'amount_exceeds_balance', message: `collect ${Core.rs(collectPaise)} is more than the new total ${Core.rs(newTotal)}` };
    if (collectPaise && !['upi', 'cash'].includes(args.method)) throw new McqError('bad_method', 'collecting needs method upi or cash');
    const target = toKey === 'keep' ? ({ processing: 'proc', ready_for_delivery: 'ready', out_for_delivery: 'ready' }[old.status] || null) : REBILL_TO[toKey];
    if (toKey === 'keep' && old.status === 'out_for_delivery') r.warnings.push({ code: 'status_differs', message: `${old.code} is out for delivery; the new order goes to ready_for_delivery (mark it out for delivery in the portal)` });
    const steps = target ? Core.statusPath({ status: 'picked_up', transitions: NEW_ORDER_TRANSITIONS }, Core.TARGETS[target]) || [] : [];
    const reason = newChallan ? `Re-billed as <new order code> (challan ${newChallan})` : '';
    const plan = {
      old: { id: old.id, code: old.code, challan: old.challan, status: old.status, customer: old.name, phone: Core.phoneShow(old.phone), version: old.version, items: old.items, bill: oldBill },
      new: { challan: newChallan, due: r.due, bill: r.bill, extras: r.extras, items: r.lines.map(l => ({ key: l.key, qty: l.qty, kg: l.kg, pieces: l.pieces, ...(l.typed ? { description: l.description, unitPaise: l.unitPaise } : {}), amountPaise: l.amountPaise })) },
      steps: ['create', 'verify_total', 'cancel_old', ...steps.map(s => `status:${s}`), ...(collectPaise ? [`pay:${collectPaise}:${args.method}`] : []), ...(args.print ? ['print'] : [])],
      to: target ? Core.TARGETS[target] : null, collectPaise, method: collectPaise ? args.method : null, print: !!args.print,
      cancelReason: reason, warnings: r.warnings, refusal: problem,
    };
    if (!args.confirm || problem) return { dryRun: !args.confirm, refused: !!problem, plan };

    return ctx.lock.run(async () => {
      const done = [], out = { dryRun: false, refused: false, plan, steps: done, current: old.code, newOrder: null, oldCancelled: false, failed: false };
      const fail = (step, code, message) => { done.push({ step, result: 'failed', error: { code, message: String(message).slice(0, 300) } }); out.failed = true; out.error = { step, code, message: String(message).slice(0, 300) }; return out; };
      // 1. The old order must be as planned.
      const now0 = Core.normOrder(await api.getOrderRaw(old.id)), r0 = rebillRefusal(now0);
      if (r0) return fail('check_old', r0.code, r0.message);
      if (now0.version !== old.version) return fail('check_old', 'order_changed', `${old.code} changed since the plan; run the dry run again`);
      // 2. Create the new order (re-checks the challan; Idempotency-Key from its content).
      const [c] = await Orders.create([r], api, { store, recheck: ch => challanUsers(api, ch) });
      if (c.result !== 'created' || !c.orderId) return fail('create', (c.error && c.error.code) || 'create_failed', (c.error && c.error.message) || 'The new order was not created');
      out.newOrder = { id: c.orderId, code: c.orderCode, challan: newChallan };
      done.push({ step: 'create', result: 'ok', code: c.orderCode });
      if (ctx.onChanged) ctx.onChanged();
      // 3. Its total must be the planned one, or the old order stays the current one.
      const fresh = await api.getOrderRaw(c.orderId);
      if (fresh.totalInPaise !== r.bill.totalPaise) return fail('verify_total', 'rebill_total_mismatch', `${c.orderCode} has total ${Core.rs(fresh.totalInPaise)}, expected ${Core.rs(r.bill.totalPaise)}; ${old.code} was not cancelled and is still current (cancel ${c.orderCode} with mcq cancel)`);
      done.push({ step: 'verify_total', result: 'ok', totalPaise: fresh.totalInPaise });
      // 4. Cancel the old order (re-read: unpaid and unchanged since step 1).
      const cancelReason = `Re-billed as ${c.orderCode} (challan ${newChallan})`.slice(0, MAX_REASON);
      out.plan = { ...plan, cancelReason };
      try {
        const now1 = Core.normOrder(await api.getOrderRaw(old.id)), r1 = rebillRefusal(now1);
        if (r1 || now1.version !== now0.version) return fail('cancel_old', r1 ? r1.code : 'order_changed', `${old.code} changed after ${c.orderCode} was created, so it was not cancelled; both are open: cancel one with mcq cancel`);
        await api.cancelOrder(old.id, { reason: cancelReason, refund: true, version: now1.version });
        const after = await api.getOrder(old.id);
        if (after.status !== 'cancelled') return fail('cancel_old', 'cancel_failed', `${old.code} is still ${after.status}; both orders are open: cancel ${old.code} with mcq cancel`);
      } catch (e) { return fail('cancel_old', e.code || 'error', `${e.message || e}; ${old.code} may still be open next to ${c.orderCode}: check with mcq find`); }
      out.oldCancelled = true; out.current = c.orderCode;
      done.push({ step: 'cancel_old', result: 'ok', code: old.code });
      // 5. Status, payment and print on the new order, as mcq apply.
      if (target || collectPaise) {
        let p;
        try {
          const o = Core.normOrder(fresh);
          p = Core.buildPlan({ customer: Core.customers([o])[0], items: [{ order: o, to: target, amt: collectPaise }], method: plan.method, print: plan.print, source: 'agent' });
        } catch (e) { return fail('apply', e.code || 'error', `${e.message || e}; ${c.orderCode} is the current order (finish it with mcq apply)`); }
        const results = await Core.executePlan(p, api);
        const a = await afterApply(ctx, p, results);
        out.apply = { plan: planSummary(p), ...a };
        done.push({ step: 'apply', result: a.failed ? 'failed' : 'ok' });
        if (a.failed) { out.failed = true; const x = results[0]; out.error = { step: 'apply', code: x.status === 'error' ? 'status_failed' : 'payment_failed', message: (x.statusErr || x.payErr || '') + `; ${c.orderCode} is the current order (finish it with mcq apply)` }; }
      } else if (plan.print) {
        const bills = ctx.printBills ? [Core.billModel(await api.getOrderRaw(c.orderId), { storeName: store.storeName })] : [];
        const pr = bills.length ? await ctx.printBills(bills).catch(e => ({ via: null, error: { code: e.code || 'print_failed', message: String(e.message || e).slice(0, 200) } })) : { via: null, error: { code: 'print_unavailable', message: 'Printing is not available here' } };
        out.printed = !!pr.via; out.printedVia = pr.via || null; out.printError = pr.error || null;
        done.push({ step: 'print', result: pr.via ? 'ok' : 'failed' });
      }
      return out;
    });
  }

  function planSummary(plan) {
    return {
      customer: plan.name, phone: Core.phoneShow(plan.phone), method: plan.method, collectPaise: plan.collectPaise,
      items: plan.items.map(i => ({ code: i.code, challan: i.challan, fromStatus: i.fromStatus, toStatus: i.toStatus, steps: i.steps.slice(), amountPaise: i.amountPaise, method: i.method, balancePaise: i.balPaise })),
    };
  }

  // After an executed apply plan: the receipt and, when asked, the final bills printed. -> { results, failed, printed, ... }
  async function afterApply(ctx, plan, results) {
    const api = ctx.api;
    let store = {}; try { store = await api.me(); } catch { /* receipt header falls back */ }
    const receipt = Core.receiptLines(plan, results, store);
    let printed = false, printedVia = null, printError = null;
    if (plan.print && ctx.printBills && Core.billIds(plan, results).size) {
      const bills = await Core.finalBills(api, plan, results, store);
      if (bills.length) {
        const p = await ctx.printBills(bills).catch(e => ({ via: null, error: { code: e.code || 'print_failed', message: String(e.message || e).slice(0, 200) } }));
        printed = !!p.via; printedVia = p.via || null; printError = p.error || null;
      }
    }
    const failed = results.filter(r => r.status === 'error' || r.pay === 'error' || r.pay === 'skipped').length;
    return { results, failed, printed, printedVia, printError, receipt: receipt.paidCount ? receipt.text : null };
  }

  async function handle(ctx, cmd, args) {
    const api = ctx.api; args = args || {};
    switch (cmd) {
      case 'status': {
        let me = null, signedIn = true, open = null;
        try { me = await api.me(); const orders = await api.listOpen(); open = {}; for (const o of orders) open[o.status] = (open[o.status] || 0) + 1; }
        catch (e) { if (e.code === 'signed_out') signedIn = false; else throw e; }
        return { signedIn, store: me, open, openTotal: open ? Object.values(open).reduce((a, b) => a + b, 0) : null };
      }
      case 'list': {
        let orders = await api.listOpen();
        if (args.status) orders = orders.filter(o => o.status === args.status);
        const limit = Math.min(Math.max(1, args.limit | 0 || MAX_ROWS), MAX_ROWS);
        return { total: orders.length, orders: orders.slice(0, limit).map(row) };
      }
      case 'find': {
        const q = String(args.query || '').trim();
        if (!q) throw new McqError('bad_query', 'find needs a challan, order code or phone');
        let orders = await api.listOpen(), hit = Core.lookup(orders, q);
        if (!hit) {
          const known = new Set(orders.map(o => o.id));
          orders = orders.concat((await api.search(q)).filter(o => Core.isOpen(o) && !known.has(o.id)));
          hit = Core.lookup(orders, q);
        }
        if (!hit) return { kind: 'none', query: q };
        if (hit.kind === 'many') return { kind: 'many', orders: hit.orders.slice(0, MAX_ROWS).map(row) };
        const c = Core.customers(orders.filter(o => o.custId === hit.custId))[0];
        return { kind: hit.kind, customer: { name: c.name, phone: Core.phoneShow(c.phone) }, matched: (hit.orderIds || []).map(id => c.orders.find(o => o.id === id).code), orders: c.orders.map(row) };
      }
      case 'apply': {
        const keys = Array.isArray(args.orders) ? args.orders : [];
        if (!keys.length) throw new McqError('bad_args', 'apply needs at least one --order');
        if (!(args.to in TO) && args.to != null) throw new McqError('bad_args', 'to must be ready, delivered or keep');
        const orders = [];
        for (const k of keys) orders.push(await resolveOrder(api, k));
        const customer = Core.customers(orders)[0];
        const items = orders.map(o => {
          let amt = 0;
          if (args.collect === 'full') amt = o.balPaise;
          else if (args.collect != null && args.collect !== '') amt = Core.parseRupeesStrict(args.collect);
          return { order: o, to: args.to == null ? null : TO[args.to], amt };
        });
        const plan = Core.buildPlan({ customer, items, method: args.method, print: !!args.print, source: 'agent' });
        if (!args.confirm) return { dryRun: true, plan: planSummary(plan) };
        const results = await ctx.lock.run(() => Core.executePlan(plan, api));
        const out = await afterApply(ctx, plan, results);
        if (ctx.onChanged) ctx.onChanged();
        return { dryRun: false, plan: planSummary(plan), ...out };
      }
      case 'print': {
        // Print only, for orders named by code or challan, as the portal has them now (any status; reads only):
        // the final bill (ESC/POS, one per order) and/or the cloth tags (one 55 x 55 mm label per piece).
        const keys = Array.isArray(args.orders) ? args.orders : [];
        if (!keys.length) throw new McqError('bad_args', 'print needs at least one --order');
        const kinds = Array.isArray(args.kinds) && args.kinds.length ? [...new Set(args.kinds)] : ['bill'];
        if (kinds.some(k => k !== 'bill' && k !== 'tag')) throw new McqError('bad_args', 'print kinds are bill and tag');
        const raws = [];
        for (const k of keys) {
          const s = String(k).trim(), hits = (await api.search(s)).filter(o => Core.lookup([o], s) && Core.lookup([o], s).kind === 'order');
          if (hits.length !== 1) throw new McqError(hits.length ? 'ambiguous_order' : 'order_not_found', hits.length ? `"${s}" matches several orders; use the order code` : `No order "${s}"`);
          if (!raws.some(r => r.id === hits[0].id)) raws.push(await api.getOrderRaw(hits[0].id));
        }
        const wantBill = kinds.includes('bill'), wantTag = kinds.includes('tag');
        let store = {};
        if (wantBill) { try { store = await api.me(); } catch { /* header falls back */ } }
        const bills = wantBill ? raws.map(r => Core.billModel(r, { storeName: store.storeName })) : [];
        const tags = wantTag ? raws.flatMap(r => Tags.tagModels(r)) : [];
        if (wantTag && !tags.length) throw new McqError('no_tags', 'The order(s) have no cloth tags');
        const out = { kinds, printed: false, bills: bills.length, tags: tags.length,
          receipt: wantBill ? bills.map(b => Core.billText(Core.billLines(b))).join('\n\n') : null, tagText: wantTag ? Tags.tagText(tags) : null };
        if (args.textOnly) return out;
        const fail = (p, what) => new McqError((p.error && p.error.code) || 'print_failed', (p.error && p.error.message) || `The ${what} could not be printed`);
        if (wantBill) {
          if (!ctx.printBills) throw new McqError('print_unavailable', 'Printing is not available here (use --text)');
          const p = await ctx.printBills(bills);
          if (!p.via) throw fail(p, 'bill');
          Object.assign(out, { printedVia: p.via, printer: p.printer || null });
        }
        if (wantTag) {
          if (!ctx.printTags) throw new McqError('print_unavailable', 'Printing tags is not available here (use --text)');
          const p = await ctx.printTags(tags);
          if (!p.via) throw fail(p, 'tag');
          Object.assign(out, { tagPrintedVia: p.via, tagPrinter: p.printer || null });
        }
        out.printed = true;
        return out;
      }
      case 'items': {
        // The pricelist as the item enum for new orders. Read-only.
        const store = await api.store();
        const cat = Orders.catalog(await api.pricelist(store.id));
        let items = cat.items.filter(i => i.supported || i.typed || args.all);
        if (args.service) items = items.filter(i => i.service === args.service);
        if (args.search) { const q = String(args.search).toLowerCase(); items = items.filter(i => i.key.includes(Orders.slug(q)) || i.name.toLowerCase().includes(q)); }
        return { total: items.length, items: items.map(i => ({ key: i.key, id: i.id, name: i.name, service: i.service, category: i.category, pricingType: i.pricingType, unit: i.unit, pricePaise: i.pricePaise, input: i.input, supported: i.supported || !!i.typed, typed: i.typed || null })) };
      }
      // Read-only lists with filters and pagination (extension/lists.js); GET requests only.
      case 'orders-list': return Lists.ordersList(api.getList, args);
      case 'customers-list': return Lists.customersList(api.getList, args);
      case 'leads-list': return Lists.leadsList(api.getList, args);
      case 'cancel': return cancelOrders(ctx, args);
      case 'rebill': return rebillOrder(ctx, args);
      case 'create-orders': {
        // New orders (mcq new-order / import-orders). Checks every row first (reads only); writes only with confirm.
        const raw = Array.isArray(args.rows) ? args.rows : null;
        if (!raw || !raw.length) throw new McqError('bad_args', 'No orders given');
        const { store, rows } = await checkOrders(api, raw);
        const t = Orders.totals(rows), view = rows.map(Orders.rowView);
        if (!args.confirm) return { dryRun: true, store: { storeName: store.storeName, storeCode: store.storeCode }, totals: t, rows: view };
        if (t.invalid && !args.continueOnError) {
          return { dryRun: false, refused: true, created: 0, failed: 0, totals: t, rows: view,
            results: rows.map(r => ({ row: r.row, challan: r.challan, result: r.errors.length ? 'invalid' : 'not_run', ...(r.errors.length ? { error: r.errors[0] } : {}) })) };
        }
        const results = await ctx.lock.run(() => Orders.create(rows, api, { store, continueOnError: !!args.continueOnError, recheck: c => challanUsers(api, c) }));
        if (ctx.onChanged && results.some(r => r.result === 'created')) ctx.onChanged();
        return { dryRun: false, refused: false, created: results.filter(r => r.result === 'created').length, failed: results.filter(r => r.result === 'failed').length,
          totals: t, rows: view, results };
      }
      default:
        throw new McqError('unknown_command', `Unknown command ${cmd}`);
    }
  }

  const LIST_KINDS = { 'orders-list': 'orders', 'customers-list': 'customers', 'leads-list': 'leads' };

  /* Activity log entry for one agent call (REQ-MCQ-8): what happened, in fields the panel turns into plain words.
   * kind: status | list | find | preview | apply | print | other; codes: order codes involved (max 5). */
  function activityEntry(cmd, args, res, at) {
    const a = args || {}, d = (res && res.ok && res.data) || {};
    const kind = cmd === 'apply' ? (a.confirm ? 'apply' : 'preview') : cmd === 'create-orders' ? (a.confirm ? 'orders' : 'orders_preview')
      : cmd === 'cancel' ? (a.confirm ? 'cancel' : 'cancel_preview')
      : cmd === 'rebill' ? (a.confirm ? 'rebill' : 'rebill_preview')
      : ['status', 'list', 'find', 'print', 'items'].includes(cmd) ? cmd : LIST_KINDS[cmd] ? 'list' : 'other';
    const planCodes = d.plan && Array.isArray(d.plan.items) ? d.plan.items.map(i => i.code) : null;
    // New orders: the created order codes; for a preview or a failure, the challans asked for.
    const orderCodes = cmd === 'create-orders' ? (Array.isArray(d.results) && d.results.some(r => r.orderCode) ? d.results.filter(r => r.orderCode).map(r => r.orderCode)
      : (Array.isArray(a.rows) ? a.rows : []).map(r => r && r.challan).filter(Boolean)) : null;
    const cancelCodes = cmd === 'cancel' && d.plan && Array.isArray(d.plan.items)
      ? (Array.isArray(d.results) ? d.results.filter(r => r.result === 'cancelled').map(r => r.code) : d.plan.items.map(i => i.code)) : null;
    const e = { at, ok: !!(res && res.ok), kind, codes: (orderCodes || cancelCodes || planCodes || (Array.isArray(a.orders) ? a.orders : [])).slice(0, 5).map(s => String(s).slice(0, 24)) };
    if (cmd === 'rebill') {
      const nc = d.newOrder && d.newOrder.code;
      e.codes = [d.plan && d.plan.old && d.plan.old.code, nc].filter(Boolean).map(x => String(x).slice(0, 24));
      if (!e.codes.length && a.order) e.codes = [String(a.order).slice(0, 24)];
      if (e.ok && a.confirm) Object.assign(e, { rebilled: !!d.oldCancelled, created: !!nc, failed: !!d.failed || !!d.refused, totalPaise: d.plan && d.plan.new && d.plan.new.bill ? d.plan.new.bill.totalPaise : null });
    }
    if (e.ok && cmd === 'cancel' && a.confirm) Object.assign(e, { cancelled: d.cancelled | 0, notCancelled: (d.skipped | 0) + (d.refused | 0) + (d.failed | 0) });
    if (e.ok && cmd === 'create-orders') Object.assign(e, { rows: (d.totals && d.totals.rows) | 0, created: d.created | 0, failed: d.failed | 0, invalid: (d.totals && d.totals.invalid) | 0, refused: !!d.refused });
    if (cmd === 'find' && a.query) e.query = String(a.query).slice(0, 24);
    if (cmd === 'list' && a.status) e.status = String(a.status);
    if (LIST_KINDS[cmd]) { e.what = LIST_KINDS[cmd]; if (Array.isArray(a.statuses) && a.statuses.length) e.status = a.statuses.slice(0, 3).map(s => String(s).slice(0, 20)).join(','); }
    if (!e.ok) e.err = String((res && res.error && res.error.code) || 'error').slice(0, 40);
    if (e.ok && cmd === 'apply' && a.confirm) {
      const rs = Array.isArray(d.results) ? d.results : [], items = d.plan.items;
      const to = s => rs.some(r => r.status === 'ok' && (items.find(i => i.code === r.code) || {}).toStatus === s);
      Object.assign(e, { ready: to('ready_for_delivery'), delivered: to('delivered'), paidPaise: rs.reduce((s, r) => s + (r.paidPaise || 0), 0),
        method: d.plan.method || null, failed: d.failed | 0, printed: !!d.printed });
    }
    if (e.ok && cmd === 'print') {
      const kinds = Array.isArray(a.kinds) && a.kinds.length ? a.kinds : ['bill'];
      Object.assign(e, { textOnly: !!a.textOnly, bill: kinds.includes('bill'), tag: kinds.includes('tag') });
    }
    return e;
  }

  // Wrap for transport: never let an exception escape; never include stack traces.
  async function run(ctx, cmd, args) {
    try { return { ok: true, data: await handle(ctx, cmd, args) }; }
    catch (e) { return { ok: false, error: { code: (e && e.code) || 'error', message: String((e && e.message) || e).slice(0, 300) } }; }
  }

  return { handle, run, resolveOrder, planSummary, activityEntry };
});
