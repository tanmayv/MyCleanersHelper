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
  const ROW_FIELDS = ['challan', 'name', 'phone', 'items', 'notes', 'due'];
  const LINE_FIELDS = ['item', 'qty', 'kg', 'pieces'];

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
      const it = { key, id: p.id, name: p.name, service, category: String(p.category || ''), pricingType: variable ? 'variable' : 'fixed',
        unit: String(p.unit || (variable ? 'kg' : 'item')), pricePaise: p.priceInPaise, input: variable ? 'kg+pieces' : 'qty', supported };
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
    if (!it.supported) return { errors: [...errors, err('item_not_supported', `"${it.key}" needs a typed price or description in the portal; mcq only orders laundry, dry cleaning and steam ironing items with a list price`, `${f}.item`)] };
    const qty = num(raw.qty), kg = num(raw.kg), pieces = num(raw.pieces);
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

  /* checkRows(rawRows, cat, { now }) -> [{ row, challan, name, phone, notes, due, lines, subtotalPaise, pieces, errors, warnings }]
   * Static and pricelist checks, plus duplicate challans inside the input. Portal state (existing challans, customers)
   * is applied by applyPortal(). */
  function checkRows(rawRows, cat, opts) {
    const now = (opts && opts.now) || new Date();
    if (!Array.isArray(rawRows) || !rawRows.length) throw new McqError('bad_args', 'No orders given');
    if (rawRows.length > MAX_ROWS) throw new McqError('too_many_rows', `At most ${MAX_ROWS} orders per import`);
    const today = istDate(now), seen = new Map();
    return rawRows.map((raw, i) => {
      const r = { row: i + 1, challan: '', name: '', phone: '', notes: '', due: '', lines: [], subtotalPaise: 0, pieces: 0, errors: [], warnings: [] };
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
          if (keys.has(c.line.key)) { r.errors.push(err('duplicate_item', `"${c.line.key}" is listed twice; add the quantities`, `items[${j}].item`)); return; }
          keys.add(c.line.key); r.lines.push(c.line);
        });
        r.subtotalPaise = r.lines.reduce((s, l) => s + l.amountPaise, 0);
        r.pieces = r.lines.reduce((s, l) => s + (l.pricingType === 'fixed' ? l.qty : l.pieces), 0);
      }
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

  /* ---------- Request ---------- */
  // The POST /orders/walk-in body, field for field as the portal's New Order screen sends it for a store walk-in with
  // pay-later and no discount/express. store: { gstMode }.
  function body(r, store) {
    const services = SERVICE_ORDER.filter(s => r.lines.some(l => l.service === s));
    const b = {
      items: r.lines.map(l => l.pricingType === 'variable'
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
      deliveryPreference: 'pickup',
      express: { enabled: false },
      payment: { method: 'cash', mode: 'pay_later' },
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
      lines: r.lines.map(l => ({ item: l.key, name: l.name, ...(l.pricingType === 'fixed' ? { qty: l.qty } : { kg: l.kg, pieces: l.pieces }), unitPaise: l.unitPaise, amountPaise: l.amountPaise })),
      pieces: r.pieces, subtotalPaise: r.subtotalPaise, errors: r.errors, warnings: r.warnings,
    };
  }
  function totals(rows) {
    const ok = rows.filter(r => !r.errors.length);
    return { rows: rows.length, valid: ok.length, invalid: rows.length - ok.length, pieces: ok.reduce((s, r) => s + r.pieces, 0), subtotalPaise: ok.reduce((s, r) => s + r.subtotalPaise, 0) };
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
      ],
    };
    const order = {
      $schema: 'https://json-schema.org/draft/2020-12/schema', title: 'mcq new order', type: 'object', additionalProperties: false,
      required: ['challan', 'name', 'phone', 'items'],
      properties: {
        challan: { type: 'string', minLength: 1, maxLength: MAX_CHALLAN, description: 'Challan (slip) number. Refused if already used in the portal or elsewhere in the input; leading zeros are ignored when comparing.' },
        name: { type: 'string', minLength: 1, maxLength: MAX_NAME, description: 'Customer name. If the phone already belongs to a portal customer, that customer (and name) is reused.' },
        phone: { type: 'string', description: '10-digit Indian mobile; +91 / leading 0 and spaces are accepted.' },
        items: { type: 'array', minItems: 1, maxItems: MAX_LINES, items: line, description: 'Each item at most once.' },
        notes: { type: 'string', maxLength: MAX_NOTES },
        due: { type: 'string', format: 'date', description: `Due date YYYY-MM-DD (India), today..+${MAX_DUE_DAYS} days. Default: today + ${DEFAULT_DUE_DAYS}.` },
      },
    };
    if (kind !== 'import-orders') return order;
    const { $schema, ...one } = order;
    return { $schema, title: 'mcq import-orders JSON file', description: `An array of orders, or { "orders": [...] }; at most ${MAX_ROWS}. CSV: one order per line with columns challan,name,phone,items,notes,due; items as "key=qty;key=kg:pieces".`,
      oneOf: [{ type: 'array', minItems: 1, maxItems: MAX_ROWS, items: one }, { type: 'object', required: ['orders'], additionalProperties: false, properties: { orders: { type: 'array', minItems: 1, maxItems: MAX_ROWS, items: one } } }] };
  }

  return { MAX_ROWS, MAX_LINES, SERVICES, ROW_FIELDS, slug, catalog, suggest, findItem, levenshtein, normPhone, validPhone, challanKey, istDate, addDays, dueIso,
    checkLine, checkRows, applyPortal, body, idemKey, fnv, rowView, totals, create, schema };
});
