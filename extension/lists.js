/* Read-only list commands (mcq orders list / customers list / leads list): filters, time ranges and pagination over
 * the portal's paged list endpoints. Pure apart from the `get(path)` callback, so tests stub the portal with a function.
 * get(path) -> { items, total } for one portal page. Nothing here writes.
 *
 * Every list answers with one envelope: { items, page, pageSize, total, hasMore, nextPage } (+ filters).
 * page/pageSize name a window over the whole filtered, sorted result; --all is a window of --limit rows. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./core.js'));
  else root.MCQLists = factory(root.MCQCore);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Core) {
  'use strict';
  const { McqError } = Core;

  const API_PAGE = 100;            // the portal rejects (or clamps) pageSize > 100
  const MAX_SCAN = 5000;           // rows read per portal query at most (50 pages); more is refused, never truncated silently
  const MAX_WINDOW = 5000;         // largest page an agent may ask for (--all --limit)
  const IST_MS = 5.5 * 3600 * 1000;

  const ORDER_STATUSES = [...Core.OPEN_STATUSES, 'delivered', 'cancelled'];
  const ORDER_STATUS_ALIASES = { ready: 'ready_for_delivery' };
  const LEAD_STATUSES = ['new', 'contacted', 'confirmed', 'converted', 'lost'];
  const LEAD_TYPES = ['service_lead', 'query_lead', 'franchise_lead'];
  const LEAD_SOURCES = ['ivr_call', 'whatsapp', 'google_website', 'social_media', 'chatbot', 'app', 'other'];
  const LEAD_SORTS = ['created_desc', 'created_asc', 'pickup_asc'];

  /* ---------- Time ---------- */
  const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
  const REL = /^(\d{1,4})([hdw])$/;
  const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
  const UNIT_MS = { h: 3600e3, d: 86400e3, w: 7 * 86400e3 };

  // Midnight IST (the store's day) of a YYYY-MM-DD, as epoch ms; null if not a real date.
  function istMidnight(s) {
    const m = DAY.exec(s); if (!m) return null;
    const utc = Date.UTC(+m[1], +m[2] - 1, +m[3]);
    const d = new Date(utc);
    if (d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) return null;
    return utc - IST_MS;
  }

  /* One --from/--to value -> ISO timestamp (UTC). edge 'from' | 'to'. now: epoch ms.
   * YYYY-MM-DD is a whole store day (IST): --from at its start, --to at its end (so --to is inclusive).
   * Nh / Nd / Nw is that long before now (7d = the last 7 days). A full ISO timestamp is taken as is. */
  function parseWhen(raw, edge, now) {
    const s = String(raw == null ? '' : raw).trim().toLowerCase();
    const flag = edge === 'to' ? '--to' : '--from';
    if (s === 'now') return new Date(now).toISOString();
    if (s === 'today' || s === 'yesterday') {
      const day = new Date(now + IST_MS - (s === 'yesterday' ? 86400e3 : 0)).toISOString().slice(0, 10);
      return parseWhen(day, edge, now);
    }
    let m;
    if ((m = REL.exec(s))) {
      if (+m[1] < 1) throw new McqError('bad_date', `${flag} ${raw}: the amount must be at least 1`);
      return new Date(now - +m[1] * UNIT_MS[m[2]]).toISOString();
    }
    if (DAY.test(s)) {
      const t = istMidnight(s);
      if (t == null) throw new McqError('bad_date', `${flag} ${raw} is not a real date`);
      return new Date(edge === 'to' ? t + 86400e3 : t).toISOString();
    }
    if (ISO.test(String(raw).trim())) {
      const t = Date.parse(String(raw).trim());
      if (!Number.isNaN(t)) return new Date(t).toISOString();
    }
    throw new McqError('bad_date', `${flag} must be YYYY-MM-DD (a store day, IST), an ISO timestamp with zone, today, yesterday, now, or relative like 7d, 12h, 2w (got "${raw}")`);
  }

  // { from, to } as ISO strings or null; from < to.
  function range(from, to, now) {
    const r = { from: from == null ? null : parseWhen(from, 'from', now), to: to == null ? null : parseWhen(to, 'to', now) };
    if (r.from && r.to && r.from >= r.to) throw new McqError('bad_date', '--from must be before --to');
    return r;
  }
  const inRange = (r, at) => (!r.from || at >= r.from) && (!r.to || at < r.to);   // from inclusive, to exclusive (as the portal)
  // Callers pass ISO strings; compare instants, not text (the portal's own timestamps are all ...Z, but inputs may not be).
  function checkIsoRange(r) {
    for (const k of ['from', 'to']) {
      if (r[k] == null) continue;
      if (typeof r[k] !== 'string' || Number.isNaN(Date.parse(r[k]))) throw new McqError('bad_date', `${k} is not a timestamp`);
      r[k] = new Date(Date.parse(r[k])).toISOString();
    }
    if (r.from && r.to && r.from >= r.to) throw new McqError('bad_date', 'from must be before to');
    return r;
  }

  /* ---------- Paging ---------- */
  function checkWindow(page, pageSize) {
    const p = page == null ? 1 : page, s = pageSize == null ? 25 : pageSize;
    if (!Number.isInteger(p) || p < 1 || p > 100000) throw new McqError('bad_args', 'page must be a whole number >= 1');
    if (!Number.isInteger(s) || s < 1 || s > MAX_WINDOW) throw new McqError('bad_args', `pageSize must be 1..${MAX_WINDOW}`);
    return { page: p, pageSize: s };
  }

  // The first n rows of one portal query (n may be Infinity, bounded by MAX_SCAN). -> { items, total, calls }
  async function first(get, path, n) {
    const items = []; let total = null, calls = 0;
    for (let page = 1; ; page++) {
      if (items.length >= MAX_SCAN) throw new McqError('too_many', `More than ${MAX_SCAN} rows match; narrow the filters (--from/--to, --status)`);
      const d = await get(withPage(path, page, API_PAGE)); calls++;
      items.push(...d.items);
      total = d.total;
      if (items.length >= n || d.items.length < API_PAGE || items.length >= total) break;
    }
    return { items: items.slice(0, n), total, calls };
  }
  const withPage = (path, page, size) => path + (path.includes('?') ? '&' : '?') + `page=${page}&pageSize=${size}`;

  /* One window [ (page-1)*size, page*size ) over the union of `paths` (each a portal query sorted the same way),
   * merged with `cmp`, deduplicated by `key`, filtered by `keep`.
   *  - one query, no client filter: read only the portal pages that hold the window (exactly one call when size <= 100)
   *  - several queries, no client filter: read the first page*size rows of each; total = the sum of their totals
   *    (the queries must not overlap, e.g. one per status)
   *  - a client filter: read every row of each query (bounded), filter, then cut the window; total = rows kept */
  async function windowed({ get, paths, cmp, key, keep, page, pageSize }) {
    const w = checkWindow(page, pageSize), start = (w.page - 1) * w.pageSize, end = start + w.pageSize;
    let items, total, calls = 0;
    if (paths.length === 1 && !keep) {
      if (w.pageSize <= API_PAGE) {
        const d = await get(withPage(paths[0], w.page, w.pageSize)); calls = 1;
        items = d.items.slice(0, w.pageSize); total = d.total;
      } else {
        items = []; total = 0;
        for (let p = Math.floor(start / API_PAGE) + 1; (p - 1) * API_PAGE < end; p++) {
          const d = await get(withPage(paths[0], p, API_PAGE)); calls++;
          total = d.total;
          const off = (p - 1) * API_PAGE;
          items.push(...d.items.slice(Math.max(0, start - off), Math.max(0, end - off)));
          if (d.items.length < API_PAGE || off + API_PAGE >= total) break;
        }
      }
    } else {
      const subs = [];
      for (const path of paths) { const s = await first(get, path, keep ? Infinity : end); calls += s.calls; subs.push(s); }
      const seen = new Set(), all = [];
      for (const it of subs.flatMap(s => s.items)) { const k = key(it); if (seen.has(k)) continue; seen.add(k); all.push(it); }
      if (subs.length > 1) all.sort(cmp);           // one query keeps the portal's own order
      const kept = keep ? all.filter(keep) : all;
      total = keep ? kept.length : subs.reduce((a, s) => a + s.total, 0);
      items = kept.slice(start, end);
    }
    const hasMore = end < total;
    return { items, page: w.page, pageSize: w.pageSize, total, hasMore, nextPage: hasMore ? w.page + 1 : null, calls };
  }

  /* ---------- Portal page readers (strict: an unexpected shape stops with bad_response) ---------- */
  // GET /orders/store answers data: { items, pagination }; the customer and lead lists answer data: [] with a top-level pagination.
  function pageOf(j, what) {
    const arr = j && j.data && Array.isArray(j.data.items) ? j.data.items : j && Array.isArray(j.data) ? j.data : null;
    const pag = j && (j.pagination || (j.data && j.data.pagination));
    if (!arr || !pag || typeof pag.total !== 'number') throw new McqError('bad_response', `Unexpected ${what} list from the portal`);
    return { items: arr, total: pag.total };
  }

  /* ---------- Orders ---------- */
  const desc = k => (a, b) => (String(b[k]).localeCompare(String(a[k]))) || String(b.id).localeCompare(String(a.id));
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  function normStatuses(list, allowed, aliases, what) {
    const out = [];
    for (const raw of list || []) {
      const s0 = String(raw).trim().toLowerCase();
      const ex = s0 === 'open' && what === 'order' ? Core.OPEN_STATUSES : [(aliases && aliases[s0]) || s0];
      for (const s of ex) {
        if (!allowed.includes(s)) throw new McqError('bad_status', `Unknown ${what} status "${raw}"; one of: ${allowed.join(', ')}${what === 'order' ? ', open, ready' : ''}`);
        if (!out.includes(s)) out.push(s);
      }
    }
    return out;
  }

  /* --customer: a 10-digit phone (+91 / 0 prefix and spaces are fine) is filtered by the portal (customerPhone);
   * a customer id (uuid) or a name (2+ characters, part of the name, any case) is filtered here over every matching order. */
  function customerFilter(raw) {
    if (raw == null || raw === '') return null;
    if (typeof raw === 'object') {                             // the CLI's parsed form: exactly one of phone / id / name
      const ks = Object.keys(raw);
      const ok = ks.length === 1 && ((ks[0] === 'phone' && /^\d{10}$/.test(raw.phone)) || (ks[0] === 'id' && UUID.test(raw.id))
        || (ks[0] === 'name' && typeof raw.name === 'string' && raw.name.trim().length >= 2 && raw.name.length <= 60));
      if (!ok) throw new McqError('bad_customer', 'customer must be { phone } (10 digits), { id } (uuid) or { name } (2..60 characters)');
      return ks[0] === 'id' ? { id: raw.id.toLowerCase() } : ks[0] === 'name' ? { name: raw.name.trim() } : { phone: raw.phone };
    }
    const s = String(raw).trim();
    if (UUID.test(s)) return { id: s.toLowerCase() };          // before the phone test: a uuid can be all digits
    const digits = s.replace(/[\s-]/g, '');
    if (/^\+?\d+$/.test(digits)) {
      const n = digits.replace(/^\+?91(?=\d{10}$)/, '').replace(/^0(?=\d{10}$)/, '');
      if (!/^\d{10}$/.test(n)) throw new McqError('bad_customer', '--customer phone must be a 10-digit mobile number');
      return { phone: n };
    }
    if (s.length < 2 || s.length > 60) throw new McqError('bad_customer', '--customer name must be 2..60 characters');
    return { name: s };
  }

  const orderItem = o => {
    const n = Core.normOrder(o);
    return { id: n.id, code: n.code, challan: n.challan, status: n.status, paymentStatus: String(o.paymentStatus || ''),
      customerId: String(o.customerId || ''), customer: n.name, phone: Core.phoneShow(n.phone),
      totalPaise: n.totalPaise, paidPaise: n.paidPaise, balancePaise: n.balPaise, pieces: typeof o.clothCount === 'number' ? o.clothCount : null,
      items: n.items, createdAt: n.createdAt, dueAt: o.promisedDeliveryAt || o.scheduledDeliveryAt || null, completedAt: o.completedAt || null };
  };

  // args: { statuses: [..], from, to (ISO or null), customer: { phone } | { id } | { name } | string | null, page, pageSize }
  async function ordersList(get, args) {
    const a = args || {};
    const statuses = normStatuses(a.statuses, ORDER_STATUSES, ORDER_STATUS_ALIASES, 'order');
    const r = checkIsoRange({ from: a.from || null, to: a.to || null });
    const cust = customerFilter(a.customer);
    const base = new URLSearchParams();
    if (r.from) base.set('from', r.from);
    if (r.to) base.set('to', r.to);
    if (cust && cust.phone) base.set('customerPhone', cust.phone);
    const q = s => { const p = new URLSearchParams(base); if (s) p.set('status', s); const t = p.toString(); return '/orders/store' + (t ? '?' + t : ''); };
    const paths = statuses.length ? statuses.map(q) : [q(null)];
    const needle = cust && cust.name ? cust.name.toLowerCase() : null;
    const keep = cust && cust.id ? o => String(o.customerId || '').toLowerCase() === cust.id
      : needle ? o => Core.normOrder(o).name.toLowerCase().includes(needle) : null;
    const res = await windowed({ get: p => get(p).then(j => pageOf(j, 'order')), paths, cmp: desc('createdAt'), key: o => o.id, keep, page: a.page, pageSize: a.pageSize });
    res.items = res.items.map(orderItem);
    res.filters = { statuses, from: r.from, to: r.to, customer: cust };
    return res;
  }

  /* ---------- Customers ---------- */
  const customerItem = c => {
    if (!c || typeof c !== 'object' || typeof c.phone !== 'string') throw new McqError('bad_response', 'Unexpected customer data from the portal');
    return { name: String(c.name || '').trim(), phone: Core.phoneShow(c.phone), orderCount: typeof c.orderCount === 'number' ? c.orderCount : null, lastOrderAt: c.lastOrderAt || null };
  };
  // args: { search, page, pageSize }. Newest last order first (the portal's order).
  async function customersList(get, args) {
    const a = args || {};
    const search = a.search == null ? '' : String(a.search).trim();
    if (search.length > 60) throw new McqError('bad_args', 'search is longer than 60 characters');
    const path = '/orders/store/customers' + (search ? '?search=' + encodeURIComponent(search) : '');
    const res = await windowed({ get: p => get(p).then(j => pageOf(j, 'customer')), paths: [path], cmp: desc('lastOrderAt'), key: c => c.phone, keep: null, page: a.page, pageSize: a.pageSize });
    res.items = res.items.map(customerItem);
    res.filters = { search: search || null };
    return res;
  }

  /* ---------- Leads (Pickups & Leads) ---------- */
  const leadItem = l => {
    if (!l || typeof l !== 'object' || typeof l.id !== 'string' || typeof l.status !== 'string') throw new McqError('bad_response', 'Unexpected lead data from the portal');
    return { id: l.id, type: l.type || null, source: l.source || null, status: l.status, name: String(l.name || '').trim(), phone: Core.phoneShow(l.phone),
      pincode: l.pincode || null, slot: l.slot || null, scheduledPickupAt: l.scheduledPickupAt || null, query: l.query || null,
      createdAt: l.createdAt || null, contactedAt: l.contactedAt || null, confirmedAt: l.confirmedAt || null,
      convertedOrderId: l.convertedOrderId || null, lostReason: l.lostReason || null,
      remarks: l._count && typeof l._count.remarks === 'number' ? l._count.remarks : Array.isArray(l.remarks) ? l.remarks.length : 0 };
  };
  // args: { statuses, type, source, search, from, to, sort, page, pageSize }. The portal filters status (several in one
  // call), type, source and search; it has no time filter for leads, so --from/--to (on createdAt) are applied here.
  async function leadsList(get, args) {
    const a = args || {};
    const statuses = normStatuses(a.statuses, LEAD_STATUSES, null, 'lead');
    const pick = (v, list, what) => { if (v == null || v === '') return null; const s = String(v).toLowerCase(); if (!list.includes(s)) throw new McqError('bad_args', `${what} must be one of: ${list.join(', ')}`); return s; };
    const type = pick(a.type, LEAD_TYPES, 'type'), source = pick(a.source, LEAD_SOURCES, 'source'), sort = pick(a.sort, LEAD_SORTS, 'sort') || 'created_desc';
    const search = a.search == null ? '' : String(a.search).trim();
    if (search.length > 60) throw new McqError('bad_args', 'search is longer than 60 characters');
    const r = checkIsoRange({ from: a.from || null, to: a.to || null });
    const p = new URLSearchParams();
    if (statuses.length) p.set('statuses', statuses.join(','));
    if (type) p.set('type', type);
    if (source) p.set('source', source);
    if (search) p.set('search', search);
    p.set('sort', sort);
    const keep = r.from || r.to ? l => { const t = Date.parse(l && l.createdAt); return !Number.isNaN(t) && inRange(r, new Date(t).toISOString()); } : null;
    // One query, so the portal's sort order is kept as is.
    const res = await windowed({ get: x => get(x).then(j => pageOf(j, 'lead')), paths: ['/leads?' + p.toString()], cmp: null, key: l => l.id, keep, page: a.page, pageSize: a.pageSize });
    res.items = res.items.map(leadItem);
    res.filters = { statuses, type, source, search: search || null, from: r.from, to: r.to, sort };
    return res;
  }

  return { API_PAGE, MAX_SCAN, MAX_WINDOW, ORDER_STATUSES, LEAD_STATUSES, LEAD_TYPES, LEAD_SOURCES, LEAD_SORTS,
    parseWhen, range, inRange, checkWindow, windowed, customerFilter, normStatuses, ordersList, customersList, leadsList };
});
