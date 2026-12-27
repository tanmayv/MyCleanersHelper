/* New orders for `mcq new-order` / `mcq import-orders`: pure logic shared by the extension and the Node tests.
 * No DOM, no chrome.*, no network. The portal creates an order with POST /api/v1/orders/walk-in (the portal's own
 * New Order screen uses the same call); this module turns input rows into checked plans and request bodies.
 * Money is integer paise. Input rows are plain JSON (the CLI turns flags and CSV into the same shape). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./core.js'));
  else root.MCQOrders = factory(root.MCQCore);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Core) {
  'use strict';
  const { McqError } = Core;

  const MAX_ROWS = 200;             // per import
  const MAX_LINES = 50;             // line items per order
  const MAX_QTY = 999, MAX_KG = 100, MAX_PIECES = 999;
  const MAX_CHALLAN = 40;           // the portal's input maxLength
  const MAX_NAME = 80, MAX_NOTES = 500;
  const DEFAULT_DUE_DAYS = 3;       // the portal's New Order default (today + 3)
  const MAX_DUE_DAYS = 90;
  // Services an agent may order from. Custom, starch and home-cleaning lines need a typed description/price in the
  // portal; they are refused here rather than guessed.
  const SERVICES = ['laundry', 'dry_cleaning', 'steam_ironing'];
  // The portal's order of service types (bundle constant) for serviceTypes[].
  const SERVICE_ORDER = ['laundry', 'dry_cleaning', 'steam_ironing', 'starch', 'home_cleaning', 'custom'];
  const ROW_FIELDS = ['challan', 'name', 'phone', 'items', 'notes', 'due',
    'express', 'express_percent', 'discount_percent', 'discount_amount', 'final_total', 'discount_reason', 'pay', 'method', 'delivery', 'address'];
  const MAX_REASON = 200, MAX_ADDR = 120;
  const EXPRESS_DUE_DAYS = 1;       // the portal's Express toggle: due tomorrow (18:00)
  const LINE_FIELDS = ['item', 'qty', 'kg', 'pieces', 'description', 'price'];
  const MAX_DESC = 100, MAX_UNIT_PAISE = 10000000;            // ₹1,00,000 per unit

  const err = (code, message, field) => ({ code, message, ...(field ? { field } : {}) });
  const hasCtl = s => /[\x00-\x1f\x7f]/.test(s);

  /* ---------- Pricelist -> item enum ---------- */
  const slug = s => String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/\+/g, ' plus ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

  // catalog(pricelist) -> { items: [item], byKey: Map, byId: Map }. key = service/category/name, all slugged; stable
  // as long as the portal keeps the names. Throws bad_response on an unexpected shape.
  function catalog(pricelist) {
    if (!Array.isArray(pricelist)) throw new McqError('bad_response', 'Unexpected pricelist from the portal');
    const items = [], byKey = new Map(), byId = new Map();
    for (const p of pricelist) {
      if (!p || typeof p.id !== 'string' || typeof p.name !== 'string' || typeof p.priceInPaise !== 'number' || !Number.isInteger(p.priceInPaise)) throw new McqError('bad_response', 'Unexpected pricelist item from the portal');
      const service = String(p.service || ''), variable = p.pricingType === 'variable';
      let key = [slug(service.replace(/_/g, ' ')).replace(/-/g, '_'), slug(p.category), slug(p.name)].join('/');
      if (byKey.has(key)) key += '-' + p.id.slice(0, 8);          // never seen live; keeps keys unique if it happens
      const supported = SERVICES.includes(service) && p.priceInPaise > 0 && (p.pricingType === 'fixed' || variable);
      // Lines the portal's New Order screen takes with a typed text and price (its "Custom Item", "Custom Home
      // Cleaning" and "Starch Service"); stored on the order as qty x unit price with the text in notes.
      const typed = service === 'starch' ? 'starch' : (service === 'custom' && p.name === 'Custom Item') || (service === 'home_cleaning' && p.name === 'Custom Home Cleaning') ? 'custom' : null;
      const it = { key, id: p.id, name: p.name, service, category: String(p.category || ''), pricingType: variable ? 'variable' : 'fixed',
        unit: String(p.unit || (variable ? 'kg' : 'item')), pricePaise: p.priceInPaise, input: typed ? 'qty+description+price' : variable ? 'kg+pieces' : 'qty', supported, typed };
      items.push(it); byKey.set(key, it); byId.set(p.id, it);
    }
    items.sort((a, b) => a.key.localeCompare(b.key));
    return { items, byKey, byId };
  }

  function levenshtein(a, b) {
    if (a === b) return 0;
    const m = a.length, n = b.length; if (!m || !n) return m || n;
    let prev = Array.from({ length: n + 1 }, (_, j) => j);
    for (let i = 1; i <= m; i++) {
      const cur = [i];
      for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
    return prev[n];
  }

  // Closest supported keys for an unknown item: name containment first, then edit distance on the key and on its last part.
  function suggest(cat, raw, n = 3) {
    const q = String(raw || '').toLowerCase().trim(), qs = slug(q.split('/').pop());
    const scored = cat.items.filter(i => i.supported).map(i => {
      const last = i.key.split('/').pop();
      let s = Math.min(levenshtein(q, i.key), levenshtein(qs, last) + 1);
      if (qs && last.includes(qs)) s = Math.min(s, 0.5 + (last.length - qs.length) / 100);
      if (q.includes('/') && i.key.startsWith(q.split('/')[0] + '/')) s -= 0.25;   // same service first
      return { key: i.key, s };
    });
    scored.sort((a, b) => a.s - b.s || a.key.localeCompare(b.key));
    return scored.slice(0, n).map(x => x.key);
  }

  function findItem(cat, raw) {
    const k = String(raw || '').trim();
    return cat.byKey.get(k.toLowerCase()) || cat.byId.get(k) || null;
  }

  /* ---------- Field rules ---------- */
  // The portal's phone rule: last 10 digits of +91/0-prefixed input, Indian mobile.
  function normPhone(raw) {
    let t = String(raw == null ? '' : raw).replace(/\D/g, '');
    if (t.length >= 12 && t.startsWith('91')) t = t.slice(-10);
    else if (t.length >= 11 && t[0] === '0') t = t.slice(-10);
    return t;
  }
  const validPhone = p => /^[6-9]\d{9}$/.test(p);
  // Challans compare without leading zeros (the portal shows 0455 and 455 as the same slip) and case-insensitively.
  const challanKey = c => { const s = String(c == null ? '' : c).trim(); return /^\d+$/.test(s) ? (s.replace(/^0+(?=\d)/, '')) : s.toUpperCase(); };

  // Today in the store's time zone (India) as YYYY-MM-DD.
  const istDate = now => new Date(now.getTime() + 330 * 60000).toISOString().slice(0, 10);
  const addDays = (ymd, d) => new Date(Date.parse(ymd + 'T00:00:00Z') + d * 86400000).toISOString().slice(0, 10);
  const validYmd = s => /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;
  // The portal stores the due date as 18:00 local (India) on that day.
  const dueIso = ymd => new Date(ymd + 'T18:00:00+05:30').toISOString();

  const isNum = v => typeof v === 'number' && Number.isFinite(v);
  const num = v => (typeof v === 'string' && v.trim() !== '' && /^\d+(\.\d+)?$/.test(v.trim()) ? Number(v.trim()) : v);

  // One line item -> { line } or { errors }. Unknown items carry suggestions.
  function checkLine(cat, raw, idx) {
    const f = `items[${idx}]`, errors = [];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { errors: [err('bad_item', 'A line item must be an object { item, qty } or { item, kg, pieces }', f)] };
    for (const k of Object.keys(raw)) if (!LINE_FIELDS.includes(k)) errors.push(err('unknown_field', `Unknown field "${k}" in a line item`, `${f}.${k}`));
    const it = findItem(cat, raw.item);
    if (!it) {
      const sug = suggest(cat, raw.item);
      return { errors: [...errors, { ...err('unknown_item', `Unknown item "${String(raw.item == null ? '' : raw.item).slice(0, 80)}"${sug.length ? '; did you mean ' + sug.join(', ') + '?' : ''}`, `${f}.item`), suggestions: sug }] };
    }
    const qty = num(raw.qty), kg = num(raw.kg), pieces = num(raw.pieces);
    if (it.typed) return typedLine(it, raw, qty, f, errors);
    if (raw.description != null || raw.price != null) errors.push(err('bad_item', `"${it.key}" has a list price; description and price are only for ${TYPED_HINT}`, f));
    if (!it.supported) return { errors: [...errors, err('item_not_supported', `"${it.key}" needs a typed price in the portal; mcq orders laundry, dry cleaning and steam ironing items with a list price, and ${TYPED_HINT} with description and price`, `${f}.item`)] };
    let line;
    if (it.pricingType === 'fixed') {
      if (raw.kg != null || raw.pieces != null) errors.push(err('bad_quantity', `"${it.key}" is priced per ${it.unit}; give qty, not kg/pieces`, f));
      if (!(Number.isInteger(qty) && qty >= 1 && qty <= MAX_QTY)) errors.push(err('bad_quantity', `qty for "${it.key}" must be a whole number 1..${MAX_QTY}`, `${f}.qty`));
      else line = { key: it.key, id: it.id, name: it.name, service: it.service, pricingType: 'fixed', qty, unitPaise: it.pricePaise, amountPaise: qty * it.pricePaise };
    } else {
      if (raw.qty != null) errors.push(err('bad_quantity', `"${it.key}" is priced per kg; give kg and pieces, not qty`, `${f}.qty`));
      if (!(isNum(kg) && kg > 0 && kg <= MAX_KG && Math.round(kg * 100) === kg * 100)) errors.push(err('bad_quantity', `kg for "${it.key}" must be more than 0 and at most ${MAX_KG}, up to 2 decimals`, `${f}.kg`));
      if (!(Number.isInteger(pieces) && pieces >= 1 && pieces <= MAX_PIECES)) errors.push(err('bad_quantity', `pieces (garment count) for "${it.key}" must be a whole number 1..${MAX_PIECES}`, `${f}.pieces`));
      if (!errors.length) line = { key: it.key, id: it.id, name: it.name, service: it.service, pricingType: 'variable', kg, pieces, unitPaise: it.pricePaise, amountPaise: Math.round(kg * it.pricePaise) };
    }
    return errors.length ? { errors } : { line };
  }

  const TYPED_HINT = 'Custom Item, Custom Home Cleaning and Starch Service';
  // A typed line: { item, qty, description, price } (price: rupees per unit, up to 2 decimals).
  function typedLine(it, raw, qty, f, errors) {
    if (raw.kg != null || raw.pieces != null) errors.push(err('bad_quantity', `"${it.key}" takes qty, description and price, not kg/pieces`, f));
    if (!(Number.isInteger(qty) && qty >= 1 && qty <= MAX_QTY)) errors.push(err('bad_quantity', `qty for "${it.key}" must be a whole number 1..${MAX_QTY}`, `${f}.qty`));
    const d = typeof raw.description === 'string' ? raw.description.trim().replace(/\s+/g, ' ') : '';
    if (!d || d.length > MAX_DESC || hasCtl(d)) errors.push(err('bad_description', `"${it.key}" needs a description of 1..${MAX_DESC} characters (what the bill shows)`, `${f}.description`));
    const ps = typeof raw.price === 'number' ? String(raw.price) : typeof raw.price === 'string' ? raw.price.trim() : '';
    const unit = RUPEES_RE.test(ps) ? Math.round(parseFloat(ps) * 100) : NaN;
    if (!(unit > 0 && unit <= MAX_UNIT_PAISE)) errors.push(err('bad_price', `"${it.key}" needs a price per unit in rupees, more than 0 and at most ₹1,00,000, up to 2 decimals`, `${f}.price`));
    if (errors.length) return { errors };
    return { line: { key: it.key, id: it.id, name: it.name, service: it.service, pricingType: 'fixed', typed: it.typed, description: d, qty, unitPaise: unit, amountPaise: qty * unit } };
  }

  /* ---------- Money: the portal's New Order totals (Extras & Payment step), in paise ----------
   * Read from the portal bundle (Dec 2026): discount = round(subtotal x d%), base = subtotal - discount,
   * express fee = round(base x e%) when express is on, taxable = base + fee; GST 18%: none, inclusive (gst = round(18 x
   * taxable / 118), gross = taxable) or exclusive (gst = round(18 x taxable / 100), gross = taxable + gst); total = gross
   * rounded to the nearest rupee (100 x Math.round(p / 100)). Paid now: the total (paid_full), the amount (partial,
   * at most the total) or 0. Percent inputs are 0..100 in steps of 0.1, as the portal's inputs allow. */
  const roundRupee = p => (!Number.isFinite(p) || p <= 0 ? 0 : 100 * Math.round(p / 100));
  const PCT_STEPS = 1000;                                   // 0.0 .. 100.0 in 0.1 steps
  function bill(subtotalPaise, o = {}) {
    const d = Math.min(100, Math.max(0, Number(o.discountPercent) || 0));
    const discountPaise = Math.round(subtotalPaise * d / 100), base = Math.max(0, subtotalPaise - discountPaise);
    const e = o.express ? Math.max(0, Number(o.expressPercent) || 0) : 0, expressFeePaise = Math.round(base * e / 100), taxablePaise = base + expressFeePaise;
    let gstPaise = 0, gross = taxablePaise;
    if (o.gstMode === 'inclusive') gstPaise = Math.round(18 * taxablePaise / 118);
    else if (o.gstMode === 'exclusive') { gstPaise = Math.round(18 * taxablePaise / 100); gross = taxablePaise + gstPaise; }
    const totalPaise = roundRupee(gross), grossPaise = gross;
    const paid = o.payMode === 'paid_full' ? totalPaise : o.payMode === 'partial' ? Math.max(0, o.paidNowPaise | 0) : 0;
    const paidNowPaise = Math.min(totalPaise, paid);
    return { subtotalPaise, discountPercent: d, discountPaise, expressPercent: e, expressFeePaise, taxablePaise, gstPaise, grossPaise, totalPaise, paidNowPaise, balancePaise: Math.max(0, totalPaise - paidNowPaise) };
  }
  /* The discount percent (0.1 steps) whose portal total is exactly targetPaise. Of several, the one whose total before
   * rounding is closest to the target (so the printed discount looks like the agreed one), or with wantDiscountPaise the
   * one whose discount is closest to it. null plus the nearest reachable totals otherwise. */
  function discountFor(subtotalPaise, targetPaise, o = {}, wantDiscountPaise) {
    let best = null; const reach = new Set();
    const score = b => (wantDiscountPaise == null ? Math.abs(b.grossPaise - targetPaise) : Math.abs(b.discountPaise - wantDiscountPaise));
    for (let t = 0; t <= PCT_STEPS; t++) {
      const d = t / 10, b = bill(subtotalPaise, { ...o, discountPercent: d });
      reach.add(b.totalPaise);
      if (b.totalPaise === targetPaise && (!best || score(b) < score(best.bill))) best = { percent: d, bill: b };
    }
    if (best) return best;
    const all = [...reach].sort((a, b) => a - b), below = all.filter(x => x < targetPaise).pop(), above = all.find(x => x > targetPaise);
    return { percent: null, nearest: [below, above].filter(x => x != null) };
  }
  const RUPEES_RE = /^\d+(\.\d{1,2})?$/;
  const toPaise = v => { const s = typeof v === 'number' ? String(v) : String(v == null ? '' : v).trim(); return RUPEES_RE.test(s) ? Math.round(parseFloat(s) * 100) : null; };
  const pctOk = v => isNum(v) && v >= 0 && v <= 100 && Math.abs(Math.round(v * 10) - v * 10) < 1e-9;
  const bool = v => (v === true || v === false ? v : v == null || v === '' ? null : /^(yes|y|true|1)$/i.test(String(v).trim()) ? true : /^(no|n|false|0)$/i.test(String(v).trim()) ? false : undefined);

  /* Extras of one row (express, discount, payment, delivery), after its lines and subtotal are known. Adds errors and
   * warnings to r and sets r.extras + r.bill. gstMode: the store's (none unless inclusive/exclusive). */
  function checkExtras(r, raw, gstMode, today) {
    const E = (code, msg, f) => r.errors.push(err(code, msg, f)), W = (code, msg, f) => r.warnings.push(err(code, msg, f));
    const x = { express: false, expressPercent: 0, discountPercent: 0, discountReason: '', payMode: 'pay_later', method: null, paidNowPaise: 0, delivery: 'pickup', address: null, discountFrom: null };
    const ex = bool(raw.express);
    if (ex === undefined) E('bad_express', 'express must be yes/no (true/false)', 'express');
    x.express = !!ex;
    if (raw.express_percent != null && raw.express_percent !== '') {
      const e = num(raw.express_percent);
      if (!x.express) E('bad_express', 'express_percent needs express: yes', 'express_percent');
      else if (!pctOk(e)) E('bad_express', 'express_percent must be 0..100 in steps of 0.1', 'express_percent');
      else x.expressPercent = e;
    } else if (x.express) W('express_no_markup', 'express is on with no express_percent: the due date is earlier but no express charge is added', 'express_percent');
    const given = ['discount_percent', 'discount_amount', 'final_total'].filter(k => raw[k] != null && raw[k] !== '');
    if (given.length > 1) E('discount_conflict', `give only one of discount_percent, discount_amount, final_total (got ${given.join(', ')})`, given[1]);
    const g = { express: x.express, expressPercent: x.expressPercent, gstMode };
    const plain = bill(r.subtotalPaise, g);
    if (given.length === 1 && r.subtotalPaise > 0 && !r.errors.some(e => e.code === 'bad_express' || e.code === 'discount_conflict')) {
      const k = given[0];
      if (k === 'discount_percent') {
        const d = num(raw.discount_percent);
        if (!pctOk(d)) E('bad_discount', 'discount_percent must be 0..100 in steps of 0.1', k); else x.discountPercent = d;
      } else {
        const want = toPaise(raw[k]);
        if (want == null) E('bad_discount', `${k} must be rupees with up to 2 decimals`, k);
        else if (k === 'final_total' && want % 100) E('bad_discount', 'final_total must be whole rupees (the portal rounds totals to the rupee)', k);
        else if (k === 'final_total' && want > plain.totalPaise) E('bad_discount', `final_total ${Core.rs(want)} is above the total without discount (${Core.rs(plain.totalPaise)}); use express for a charge`, k);
        else if (k === 'discount_amount' && (want <= 0 || want > r.subtotalPaise)) E('bad_discount', `discount_amount must be more than 0 and at most the subtotal ${Core.rs(r.subtotalPaise)}`, k);
        else {
          // discount_amount: the total with exactly that much off (portal rounding), then the percent that gives it.
          const target = k === 'final_total' ? want : bill(r.subtotalPaise - want, g).totalPaise;
          const hit = discountFor(r.subtotalPaise, target, g, k === 'discount_amount' ? want : undefined);
          if (hit.percent == null) r.errors.push({ ...err('discount_not_exact', `no discount in 0.1% steps gives a total of exactly ${Core.rs(target)}; nearest totals: ${hit.nearest.map(Core.rs).join(', ')}`, k), nearestPaise: hit.nearest });
          else { x.discountPercent = hit.percent; x.discountFrom = { [k]: want, totalPaise: target }; }
        }
      }
    }
    const reason = raw.discount_reason == null ? '' : String(raw.discount_reason).trim();
    if (reason) {
      if (reason.length > MAX_REASON || hasCtl(reason)) E('bad_field', `discount_reason: at most ${MAX_REASON} characters, no control characters`, 'discount_reason');
      else if (!given.length) E('bad_discount', 'discount_reason needs a discount', 'discount_reason');
      else x.discountReason = reason;
    }
    // Payment now: later (default), full, or rupees (partial).
    const pay = raw.pay == null || raw.pay === '' ? 'later' : String(raw.pay).trim().toLowerCase();
    const method = raw.method == null || raw.method === '' ? null : String(raw.method).trim().toLowerCase();
    let partialPaise = null;
    if (pay === 'full') x.payMode = 'paid_full';
    else if (pay !== 'later') { partialPaise = toPaise(pay); if (partialPaise == null || partialPaise <= 0) E('bad_pay', 'pay must be later, full or rupees with up to 2 decimals', 'pay'); else x.payMode = 'partial'; }
    if (r.errors.some(e => e.code === 'bad_pay')) { /* the method is checked once pay is right */ }
    else if (method != null && !['cash', 'upi'].includes(method)) E('bad_method', 'method must be cash or upi', 'method');
    else if (x.payMode !== 'pay_later' && !method) E('bad_method', 'paying now needs method cash or upi', 'method');
    else if (x.payMode === 'pay_later' && method) E('bad_method', 'method given but pay is later', 'method');
    else x.method = method;
    // Delivery: store pickup (default) or home delivery with an address "line1|city|pincode" or "line1|line2|city|pincode".
    const del = raw.delivery == null || raw.delivery === '' ? 'pickup' : String(raw.delivery).trim().toLowerCase();
    if (!['pickup', 'home'].includes(del)) E('bad_delivery', 'delivery must be pickup or home', 'delivery');
    else x.delivery = del;
    if (raw.address != null && raw.address !== '') {
      const a = raw.address, parts = typeof a === 'string' ? a.split('|').map(t => t.trim()) : null;
      const ad = parts ? (parts.length === 3 ? { line1: parts[0], city: parts[1], postalCode: parts[2] } : parts.length === 4 ? { line1: parts[0], line2: parts[1], city: parts[2], postalCode: parts[3] } : null)
        : a && typeof a === 'object' && !Array.isArray(a) ? { line1: String(a.line1 || '').trim(), ...(a.line2 ? { line2: String(a.line2).trim() } : {}), city: String(a.city || '').trim(), postalCode: String(a.postalCode || '').trim() } : null;
      if (x.delivery !== 'home') E('bad_address', 'address is only for delivery: home', 'address');
      else if (!ad || !ad.line1 || !ad.city || !/^\d{6}$/.test(ad.postalCode) || Object.values(ad).some(v => v.length > MAX_ADDR || hasCtl(v))) E('bad_address', 'address must be "line1|city|pincode" or "line1|line2|city|pincode" (6-digit pincode)', 'address');
      else x.address = ad;
    } else if (x.delivery === 'home') E('bad_address', 'delivery: home needs an address', 'address');
    // Express moves the default due date to tomorrow, as the portal's toggle does.
    if (x.express && !raw.due && r.due) r.due = addDays(today, EXPRESS_DUE_DAYS);
    else if (x.express && r.due > addDays(today, DEFAULT_DUE_DAYS)) W('express_due_late', `express order due ${r.due}, later than a normal order (${addDays(today, DEFAULT_DUE_DAYS)})`, 'due');
    const b = bill(r.subtotalPaise, { ...g, discountPercent: x.discountPercent, payMode: x.payMode, paidNowPaise: partialPaise || 0 });
    if (x.payMode === 'partial' && partialPaise > b.totalPaise) E('pay_exceeds_total', `pay ${Core.rs(partialPaise)} is above the total ${Core.rs(b.totalPaise)}`, 'pay');
    else if (x.payMode === 'partial' && partialPaise === b.totalPaise) x.payMode = 'paid_full';
    x.paidNowPaise = b.paidNowPaise;
    r.extras = x; r.bill = b;
  }

  /* checkRows(rawRows, cat, { now, gstMode }) -> [{ row, challan, name, phone, notes, due, lines, subtotalPaise, pieces, extras, bill, errors, warnings }]
   * Static and pricelist checks, plus duplicate challans inside the input. Portal state (existing challans, customers)
   * is applied by applyPortal(). */
  function checkRows(rawRows, cat, opts) {
    const now = (opts && opts.now) || new Date();
    if (!Array.isArray(rawRows) || !rawRows.length) throw new McqError('bad_args', 'No orders given');
    if (rawRows.length > MAX_ROWS) throw new McqError('too_many_rows', `At most ${MAX_ROWS} orders per import`);
    const today = istDate(now), seen = new Map();
    return rawRows.map((raw, i) => {
      const r = { row: i + 1, challan: '', name: '', phone: '', notes: '', due: '', lines: [], subtotalPaise: 0, pieces: 0, extras: null, bill: null, errors: [], warnings: [] };
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { r.errors.push(err('bad_row', 'An order must be an object')); return r; }
      for (const k of Object.keys(raw)) if (!ROW_FIELDS.includes(k)) r.errors.push(err('unknown_field', `Unknown field "${k}"`, k));
      const str = (k, max) => {
        const v = raw[k] == null ? '' : typeof raw[k] === 'number' ? String(raw[k]) : raw[k];
        if (typeof v !== 'string') { r.errors.push(err('bad_field', `${k} must be text`, k)); return ''; }
        const t = v.trim();
        if (t.length > max) r.errors.push(err('bad_field', `${k} is longer than ${max} characters`, k));
        if (hasCtl(t)) r.errors.push(err('bad_field', `${k} has control characters`, k));
        return t;
      };
      r.challan = str('challan', MAX_CHALLAN);
      if (!r.challan) r.errors.push(err('missing_challan', 'challan is required', 'challan'));
      else {
        const ck = challanKey(r.challan);
        if (seen.has(ck)) r.errors.push(err('challan_duplicate_in_input', `challan ${r.challan} is also used by row ${seen.get(ck)}`, 'challan'));
        else seen.set(ck, r.row);
      }
      r.name = str('name', MAX_NAME).replace(/\s+/g, ' ');
      if (!r.name) r.errors.push(err('missing_name', 'name is required', 'name'));
      const p = normPhone(raw.phone);
      r.phone = p;
      if (!p) r.errors.push(err('missing_phone', 'phone is required', 'phone'));
      else if (!validPhone(p)) r.errors.push(err('bad_phone', 'phone must be a 10-digit Indian mobile number (6-9 first)', 'phone'));
      r.notes = str('notes', MAX_NOTES);
      const due = str('due', 10);
      if (!due) r.due = addDays(today, DEFAULT_DUE_DAYS);
      else if (!validYmd(due)) r.errors.push(err('bad_due', 'due must be a date YYYY-MM-DD', 'due'));
      else if (due < today) r.errors.push(err('bad_due', `due ${due} is in the past (today is ${today})`, 'due'));
      else if (due > addDays(today, MAX_DUE_DAYS)) r.errors.push(err('bad_due', `due ${due} is more than ${MAX_DUE_DAYS} days away`, 'due'));
      else r.due = due;
      if (!Array.isArray(raw.items) || !raw.items.length) r.errors.push(err('missing_items', 'items must list at least one line item', 'items'));
      else if (raw.items.length > MAX_LINES) r.errors.push(err('too_many_items', `At most ${MAX_LINES} line items per order`, 'items'));
      else {
        const keys = new Set();
        raw.items.forEach((l, j) => {
          const c = checkLine(cat, l, j);
          if (c.errors) { r.errors.push(...c.errors); return; }
          if (!c.line.typed && keys.has(c.line.key)) { r.errors.push(err('duplicate_item', `"${c.line.key}" is listed twice; add the quantities`, `items[${j}].item`)); return; }
          keys.add(c.line.key); r.lines.push(c.line);
        });
        r.subtotalPaise = r.lines.reduce((s, l) => s + l.amountPaise, 0);
        r.pieces = r.lines.reduce((s, l) => s + (l.pricingType === 'fixed' ? l.qty : l.pieces), 0);
      }
      checkExtras(r, raw, opts && opts.gstMode, today);
      return r;
    });
  }

  /* Portal facts for the rows: existing[challanKey] = [{ code, status }], customers[phone] = { name } | null.
   * Adds challan_exists errors and the customer decision (reuse by phone: the portal's name is kept). */
  function applyPortal(rows, facts) {
    const byPhone = new Map();
    for (const r of rows) {
      if (r.challan) {
        const ex = (facts.existing && facts.existing[challanKey(r.challan)]) || [];
        if (ex.length) r.errors.push({ ...err('challan_exists', `challan ${r.challan} is already used in the portal by ${ex.map(o => `${o.code} (${o.status})`).slice(0, 3).join(', ')}`, 'challan'), orders: ex.slice(0, 5) });
      }
      if (!validPhone(r.phone)) { r.customer = null; continue; }
      const known = facts.customers ? facts.customers[r.phone] : null;
      if (known && known.name) {
        r.customer = { existing: true, name: known.name, orders: known.orderCount | 0 };
        if (r.name && known.name.trim().toLowerCase() !== r.name.toLowerCase()) r.warnings.push(err('name_differs', `phone ${Core.phoneShow(r.phone)} belongs to "${known.name}" in the portal; that customer is reused (given "${r.name}")`, 'name'));
      } else if (byPhone.has(r.phone)) {
        const first = byPhone.get(r.phone);
        r.customer = { existing: false, name: first.name, sameAs: first.row };
        if (r.name && first.name.toLowerCase() !== r.name.toLowerCase()) r.warnings.push(err('name_differs', `phone ${Core.phoneShow(r.phone)} is "${first.name}" in row ${first.row}; that name is used`, 'name'));
      } else r.customer = { existing: false, name: r.name };
      if (!byPhone.has(r.phone) && r.name) byPhone.set(r.phone, { name: r.customer.name, row: r.row });
    }
    return rows;
  }

  /* ---------- Re-bill (mcq rebill) ----------
   * The portal locks a bill when the order is created, so a negotiated price is a new order with the same items and the
   * challan's next suffix: 455 -> 455-2 -> 455-3 (re-billing 455-2 also gives 455-3). The suffix is counted over every
   * order whose challan has the same base (leading zeros and case ignored, as for duplicates); gaps are not reused. */
  const SUFFIX_RE = /^(.+?)-(\d{1,3})$/;
  const challanBase = c => { const s = String(c == null ? '' : c).trim(), m = SUFFIX_RE.exec(s); return m ? { base: m[1], n: Math.max(1, +m[2]) } : { base: s, n: 1 }; };
  function nextChallan(challan, allChallans) {
    const { base } = challanBase(challan), key = challanKey(base);
    if (!key) throw new McqError('rebill_no_challan', 'The order has no challan to suffix');
    let max = 1;
    for (const c of allChallans || []) { const b = challanBase(c); if (challanKey(b.base) === key) max = Math.max(max, b.n); }
    const next = `${base}-${max + 1}`;
    if (next.length > MAX_CHALLAN) throw new McqError('rebill_no_challan', `challan ${next} is longer than ${MAX_CHALLAN} characters`);
    return next;
  }

  /* A portal order (GET /orders/{id}) back to a new-order row: same customer, items, notes, delivery, express and
   * discount, due date kept (or today if it has passed). -> { row, unsupported: [text], warnings: [{ code, message }] }.
   * Typed lines (Custom Item, Custom Home Cleaning, Starch) keep their text, quantity and unit price. Lines mcq cannot
   * order (other items without a list price, or no longer on the price list) are listed in unsupported. */
  function rowFromOrder(raw, cat, today) {
    const md = (raw && raw.metadata) || {}, unsupported = [], warnings = [], items = [];
    for (const it of Array.isArray(raw.items) ? raw.items : []) {
      const si = it.serviceItem || {}, label = `${it.quantity ?? ''} ${Core.customTitle(it) || si.name || 'item'}`.trim();
      const c = cat.byId.get(String(it.serviceItemId || si.id || ''));
      if (c && c.typed) {                           // same text, quantity and unit price as the old line
        const d = String(it.notes == null ? '' : it.notes).trim(), price = it.priceInPaise;
        if (!d || !Number.isInteger(it.quantity) || !Number.isInteger(price) || price <= 0) { unsupported.push(label); continue; }
        items.push({ item: c.key, qty: it.quantity, description: d, price: (price / 100).toFixed(2) });
        continue;
      }
      if (!c || !c.supported) { unsupported.push(label); continue; }
      if (c.pricingType === 'variable') {
        const kg = typeof it.finalizedQuantity === 'number' ? it.finalizedQuantity : it.estimatedQuantity, pcs = it.garmentCount;
        if (!isNum(kg) || !Number.isInteger(pcs)) { unsupported.push(label); continue; }
        items.push({ item: c.key, kg, pieces: pcs });
      } else items.push({ item: c.key, qty: it.quantity });
      if (Number.isInteger(it.priceInPaise) && it.priceInPaise !== c.pricePaise) warnings.push(err('price_changed', `${c.key}: was ${Core.rs(it.priceInPaise)}, the price list now says ${Core.rs(c.pricePaise)} (the new order uses the price list)`, 'items'));
    }
    const due0 = raw.scheduledDeliveryAt ? istDate(new Date(raw.scheduledDeliveryAt)) : '';
    const row = { challan: '', name: String(raw.customerDisplayName || (md.walkInCustomer && md.walkInCustomer.name) || '').trim(),
      phone: Core.phoneNational(raw.customerPhone || (md.walkInCustomer && md.walkInCustomer.phone) || ''), items };
    if (raw.notes) row.notes = String(raw.notes);
    row.due = due0 && due0 >= today ? due0 : today;
    if (raw.isExpress) { row.express = 'yes'; if (raw.expressPercent > 0) row.express_percent = String(raw.expressPercent); }
    if (raw.discountPercent > 0) row.discount_percent = String(raw.discountPercent);
    const reason = md.discount && typeof md.discount.reason === 'string' ? md.discount.reason.trim() : '';
    if (reason && raw.discountPercent > 0) row.discount_reason = reason;
    if (md.deliveryPreference === 'delivery') {
      const a = md.deliveryAddress || raw.address || null;
      row.delivery = 'home';
      if (a) row.address = { line1: a.line1 || '', ...(a.line2 ? { line2: a.line2 } : {}), city: a.city || '', postalCode: a.postalCode || '' };
    }
    return { row, unsupported, warnings };
  }
  // The bill as the portal has it on an order.
  const orderBill = raw => ({ subtotalPaise: raw.subtotalInPaise | 0, discountPercent: raw.discountPercent || 0, discountPaise: raw.discountInPaise | 0,
    expressPercent: raw.isExpress ? raw.expressPercent || 0 : 0, expressFeePaise: raw.expressFeeInPaise | 0, gstPaise: raw.taxInPaise | 0, totalPaise: raw.totalInPaise | 0 });

  /* ---------- Request ---------- */
  // The POST /orders/walk-in body, field for field as the portal's New Order screen sends it for a store walk-in
  // (express, discount, payment now and home delivery as on its Extras & Payment step). store: { gstMode }.
  function body(r, store) {
    const x = r.extras || { express: false, expressPercent: 0, discountPercent: 0, discountReason: '', payMode: 'pay_later', method: null, paidNowPaise: 0, delivery: 'pickup', address: null };
    const services = SERVICE_ORDER.filter(s => r.lines.some(l => l.service === s));
    const b = {
      items: r.lines.map(l => l.typed
        ? { serviceItemId: l.id, quantity: l.qty, customDescription: l.description, customUnitPriceInPaise: l.unitPaise, ...(l.typed === 'starch' ? { garmentCount: l.qty } : {}) }
        : l.pricingType === 'variable'
          ? { serviceItemId: l.id, quantity: 1, estimatedQuantity: l.kg, garmentCount: l.pieces }
          : { serviceItemId: l.id, quantity: l.qty }),
      challanAutoAssign: false,
      challanNumber: r.challan,
      orderMode: 'walk_in',
      pickupMode: 'walk_in',
      scheduledDeliveryAt: dueIso(r.due),
      serviceTypes: services,
      serviceType: services[0],
      walkInCustomer: { name: r.customer ? r.customer.name : r.name, phone: r.phone },
      deliveryPreference: x.delivery === 'home' ? 'delivery' : 'pickup',
      ...(x.delivery === 'home' ? { deliveryAddress: { line1: x.address.line1, ...(x.address.line2 ? { line2: x.address.line2 } : {}), city: x.address.city, postalCode: x.address.postalCode } } : {}),
      express: x.express ? { enabled: true, percent: x.expressPercent, promisedDeliveryAt: dueIso(r.due) } : { enabled: false },
      ...(x.discountPercent > 0 ? { discount: { percent: x.discountPercent, ...(x.discountReason ? { reason: x.discountReason } : {}) } } : {}),
      payment: { method: x.method || 'cash', mode: x.payMode, ...(x.payMode === 'partial' ? { paidNowInPaise: x.paidNowPaise } : {}) },
    };
    if (store && (store.gstMode === 'inclusive' || store.gstMode === 'exclusive')) b.gstMode = store.gstMode;
    if (r.notes) b.notes = r.notes;
    return b;
  }

  // FNV-1a 32-bit, hex: small and dependency-free (service worker, content script and Node).
  function fnv(s) { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h.toString(16).padStart(8, '0'); }
  // Same order content -> same key, so a retried POST is not a second order; another challan or change -> another key.
  const idemKey = (storeCode, r, b) => `mcq-order-${slug(storeCode) || 'store'}-${slug(challanKey(r.challan)).slice(0, 40)}-${fnv(JSON.stringify(b))}`;

  /* ---------- Output ---------- */
  function rowView(r) {
    return {
      row: r.row, challan: r.challan, status: r.errors.length ? 'invalid' : 'ok',
      customer: r.customer ? { name: r.customer.name, phone: Core.phoneShow(r.phone), existing: !!r.customer.existing } : (r.phone ? { name: r.name, phone: Core.phoneShow(r.phone), existing: null } : null),
      due: r.due || null, notes: r.notes || null,
      lines: r.lines.map(l => ({ item: l.key, name: l.name, ...(l.typed ? { description: l.description } : {}), ...(l.pricingType === 'fixed' ? { qty: l.qty } : { kg: l.kg, pieces: l.pieces }), unitPaise: l.unitPaise, amountPaise: l.amountPaise })),
      pieces: r.pieces, subtotalPaise: r.subtotalPaise,
      extras: r.extras ? { express: r.extras.express, expressPercent: r.extras.expressPercent, discountPercent: r.extras.discountPercent, discountReason: r.extras.discountReason || null,
        discountFrom: r.extras.discountFrom, pay: r.extras.payMode, method: r.extras.method, delivery: r.extras.delivery, address: r.extras.address } : null,
      bill: r.bill, errors: r.errors, warnings: r.warnings,
    };
  }
  function totals(rows) {
    const ok = rows.filter(r => !r.errors.length);
    return { rows: rows.length, valid: ok.length, invalid: rows.length - ok.length, pieces: ok.reduce((s, r) => s + r.pieces, 0), subtotalPaise: ok.reduce((s, r) => s + r.subtotalPaise, 0),
      totalPaise: ok.reduce((s, r) => s + (r.bill ? r.bill.totalPaise : r.subtotalPaise), 0), paidNowPaise: ok.reduce((s, r) => s + (r.bill ? r.bill.paidNowPaise : 0), 0) };
  }

  /* ---------- Execute ---------- */
  /* create(rows, api, { store, continueOnError, recheck }) -> results, one per row:
   * { row, challan, result: "created"|"invalid"|"failed"|"not_run", orderCode?, orderId?, totalPaise?, error? }
   * Rows with errors are never sent. Stops at the first failure unless continueOnError. Each challan is checked
   * against the portal again just before its POST (recheck), so a challan used meanwhile is refused. */
  async function create(rows, api, opts) {
    const o = opts || {}, out = [];
    let stop = false;
    for (const r of rows) {
      const base = { row: r.row, challan: r.challan };
      if (r.errors.length) { out.push({ ...base, result: 'invalid', error: r.errors[0] }); if (!o.continueOnError) stop = true; continue; }
      if (stop) { out.push({ ...base, result: 'not_run' }); continue; }
      try {
        if (o.recheck) {
          const ex = await o.recheck(r.challan);
          if (ex.length) throw new McqError('challan_exists', `challan ${r.challan} is already used in the portal by ${ex.map(x => x.code).slice(0, 3).join(', ')}`);
        }
        const b = body(r, o.store);
        const d = await api.createOrder(b, idemKey((o.store && o.store.storeCode) || '', r, b));
        const res = { ...base, result: 'created', orderId: d && d.id || null, orderCode: d && String(d.orderCode || d.tagCode || d.orderNumber || '') || null,
          totalPaise: d && Number.isInteger(d.totalInPaise) ? d.totalInPaise : null, subtotalPaise: r.subtotalPaise };
        out.push(res);
      } catch (e) {
        out.push({ ...base, result: 'failed', error: { code: (e && e.code) || 'error', message: String((e && e.message) || e).slice(0, 300) } });
        if (!o.continueOnError) stop = true;
      }
    }
    return out;
  }

  /* ---------- Input schema (mcq schema) ---------- */
  function schema(kind) {
    const line = {
      oneOf: [
        { type: 'object', title: 'Per-piece item', required: ['item', 'qty'], additionalProperties: false,
          properties: { item: { type: 'string', description: 'Item key from `mcq items` (service/category/name), or the pricelist id.' }, qty: { type: 'integer', minimum: 1, maximum: MAX_QTY } } },
        { type: 'object', title: 'Per-kg item (pricingType variable)', required: ['item', 'kg', 'pieces'], additionalProperties: false,
          properties: { item: { type: 'string' }, kg: { type: 'number', exclusiveMinimum: 0, maximum: MAX_KG, multipleOf: 0.01, description: 'Estimated weight' }, pieces: { type: 'integer', minimum: 1, maximum: MAX_PIECES, description: 'Garment count' } } },
        { type: 'object', title: 'Typed item (Custom Item, Custom Home Cleaning, Starch Service)', required: ['item', 'qty', 'description', 'price'], additionalProperties: false,
          properties: { item: { type: 'string' }, qty: { type: 'integer', minimum: 1, maximum: MAX_QTY }, description: { type: 'string', minLength: 1, maxLength: MAX_DESC, description: 'What the bill shows, e.g. "JACKET (DC)"' },
            price: { type: ['string', 'number'], description: 'Rupees per unit, up to 2 decimals; the line is qty x price' } } },
      ],
    };
    const order = {
      $schema: 'https://json-schema.org/draft/2020-12/schema', title: 'mcq new order', type: 'object', additionalProperties: false,
      required: ['challan', 'name', 'phone', 'items'],
      properties: {
        challan: { type: 'string', minLength: 1, maxLength: MAX_CHALLAN, description: 'Challan (slip) number. Refused if already used in the portal or elsewhere in the input; leading zeros are ignored when comparing.' },
        name: { type: 'string', minLength: 1, maxLength: MAX_NAME, description: 'Customer name. If the phone already belongs to a portal customer, that customer (and name) is reused.' },
        phone: { type: 'string', description: '10-digit Indian mobile; +91 / leading 0 and spaces are accepted.' },
        items: { type: 'array', minItems: 1, maxItems: MAX_LINES, items: line, description: 'Each item at most once (typed items may repeat with different descriptions).' },
        notes: { type: 'string', maxLength: MAX_NOTES },
        due: { type: 'string', format: 'date', description: `Due date YYYY-MM-DD (India), today..+${MAX_DUE_DAYS} days. Default: today + ${DEFAULT_DUE_DAYS} (express: today + ${EXPRESS_DUE_DAYS}).` },
        express: { type: ['boolean', 'string'], description: 'Express delivery (true/yes). Default no.' },
        express_percent: { type: ['number', 'string'], minimum: 0, maximum: 100, multipleOf: 0.1, description: 'Express charge in % of (subtotal - discount); needs express.' },
        discount_percent: { type: ['number', 'string'], minimum: 0, maximum: 100, multipleOf: 0.1, description: 'Discount in % of the subtotal. At most one of discount_percent, discount_amount, final_total.' },
        discount_amount: { type: ['number', 'string'], description: 'Rupees off; converted to the portal\'s percent so the total comes out exactly (else discount_not_exact).' },
        final_total: { type: ['number', 'string'], description: 'Whole rupees the customer pays in total; the discount percent is worked out so the portal total is exactly this (else discount_not_exact).' },
        discount_reason: { type: 'string', maxLength: MAX_REASON, description: 'Shown with the discount; needs a discount.' },
        pay: { type: 'string', description: 'Payment now: later (default), full, or rupees (partial, at most the total).' },
        method: { type: 'string', enum: ['cash', 'upi'], description: 'Required when pay is not later.' },
        delivery: { type: 'string', enum: ['pickup', 'home'], description: 'Store pickup (default) or home delivery.' },
        address: { description: 'For delivery home: "line1|city|pincode", "line1|line2|city|pincode" or { line1, line2?, city, postalCode }.',
          oneOf: [{ type: 'string' }, { type: 'object', required: ['line1', 'city', 'postalCode'], additionalProperties: false,
            properties: { line1: { type: 'string', maxLength: MAX_ADDR }, line2: { type: 'string', maxLength: MAX_ADDR }, city: { type: 'string', maxLength: MAX_ADDR }, postalCode: { type: 'string', pattern: '^\\d{6}$' } } }] },
      },
    };
    if (kind !== 'import-orders') return order;
    const { $schema, ...one } = order;
    return { $schema, title: 'mcq import-orders JSON file', description: `An array of orders, or { "orders": [...] }; at most ${MAX_ROWS}. CSV: one order per line with columns challan,name,phone,items and optionally notes,due,${ROW_FIELDS.slice(6).join(',')}; items as "key=qty;key=kg:pieces".`,
      oneOf: [{ type: 'array', minItems: 1, maxItems: MAX_ROWS, items: one }, { type: 'object', required: ['orders'], additionalProperties: false, properties: { orders: { type: 'array', minItems: 1, maxItems: MAX_ROWS, items: one } } }] };
  }

  return { MAX_ROWS, MAX_LINES, SERVICES, ROW_FIELDS, bill, discountFor, roundRupee, challanBase, nextChallan, rowFromOrder, orderBill, slug, catalog, suggest, findItem, levenshtein, normPhone, validPhone, challanKey, istDate, addDays, dueIso,
    checkLine, checkRows, applyPortal, body, idemKey, fnv, rowView, totals, create, schema };
});
