/* Portal API client. Runs in the content script on www.mycleaners.store, so requests are same-origin and the
 * browser attaches the portal's own httpOnly session cookie. Nothing here reads, stores or logs a cookie or token. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./core.js'));
  else root.MCQApi = factory(root.MCQCore);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Core) {
  'use strict';
  const PAGE = 100;            // the portal rejects pageSize > 100
  const MAX_PAGES = 30;        // bound per status (3,000 orders)
  const SEARCH_MIN = 2, SEARCH_CAP = 50;   // /orders/search: shorter queries return nothing; at most 50 rows (checked live)

  // origin: '' in the portal tab (same-origin), 'https://www.mycleaners.store' from the service worker.
  function create(fetchImpl, origin) {
    const BASE = (origin || '') + '/api/v1';
    const f = (...a) => (fetchImpl || globalThis.fetch)(...a);
    let refreshing = null;
    // The portal's own client retries once after POST /auth/refresh on a 401; do the same, never more.
    const refresh = () => refreshing || (refreshing = f(BASE + '/auth/refresh', { method: 'POST', credentials: 'include', headers: { 'x-app-client': 'store' } })
      .then(r => r.ok, () => false).finally(() => { refreshing = null; }));

    // The whole JSON reply ({ success, data, pagination? }); call() returns only its data.
    async function callJson(path, { method = 'GET', body, headers } = {}) {
      const init = { method, credentials: 'include', headers: { 'x-app-client': 'store', ...(body ? { 'Content-Type': 'application/json' } : {}), ...(headers || {}) } };
      if (body) init.body = JSON.stringify(body);
      let r;
      try { r = await f(BASE + path, init); } catch (e) { throw new Core.McqError('network', 'Network error talking to the portal'); }
      if (r.status === 401 && await refresh()) r = await f(BASE + path, init);
      let j = null;
      try { j = await r.json(); } catch { j = null; }
      if (r.status === 401) throw new Core.McqError('signed_out', 'Signed out of the portal; sign in again', { http: r.status });
      if (!r.ok || !j || j.success === false) {
        const msg = (j && j.error && (j.error.message || j.error.code)) || `HTTP ${r.status}`;
        throw new Core.McqError('portal', String(msg).slice(0, 200), { http: r.status, portalCode: j && j.error && j.error.code });
      }
      if (!('data' in j)) throw new Core.McqError('bad_response', 'Unexpected response from the portal');
      return j;
    }
    const call = async (path, opts) => (await callJson(path, opts)).data;

    async function listStatus(status) {
      const out = [];
      for (let page = 1; page <= MAX_PAGES; page++) {
        const d = await call(`/orders/store?status=${encodeURIComponent(status)}&page=${page}&pageSize=${PAGE}`);
        if (!d || !Array.isArray(d.items)) throw new Core.McqError('bad_response', 'Unexpected order list from the portal');
        out.push(...d.items);
        const total = d.pagination && typeof d.pagination.total === 'number' ? d.pagination.total : out.length;
        if (d.items.length < PAGE || out.length >= total) break;
      }
      return out;
    }

    return {
      call,
      // A read for the list commands (extension/lists.js): GET only, whole reply (the lists need its pagination).
      async getList(path) {
        if (!/^\/(orders\/store(\/customers)?|leads)(\?|$)/.test(path)) throw new Core.McqError('bad_args', 'Not a list endpoint');
        return callJson(path);
      },
      // Every open order (one query per open status, since the portal filters on a single status).
      async listOpen() {
        const lists = await Promise.all(Core.OPEN_STATUSES.map(listStatus));
        const seen = new Set(), out = [];
        for (const o of lists.flat()) { if (seen.has(o.id)) continue; seen.add(o.id); out.push(Core.normOrder(o)); }
        return out.filter(Core.isOpen).sort(Core.newestFirst);
      },
      async getOrder(id) { return Core.normOrder(await call(`/orders/${encodeURIComponent(id)}`)); },
      // The full order (line items, subtotal) for the final bill; validated by Core.billModel.
      async getOrderRaw(id) { const d = await call(`/orders/${encodeURIComponent(id)}`); Core.normOrder(d); return d; },
      async search(q) {
        const d = await call(`/orders/search?q=${encodeURIComponent(q)}`);
        return (Array.isArray(d) ? d : []).map(Core.normOrder);
      },
      async patchStatus(id, body) { return call(`/orders/${encodeURIComponent(id)}/status`, { method: 'PATCH', body }); },
      // POST /orders/{id}/cancel, as the order page's "Cancel order" sends it: { reason, refund: true, version }.
      async cancelOrder(id, body) {
        if (!body || typeof body.version !== 'number') throw new Core.McqError('bad_args', 'Refusing to cancel without the order version');
        return call(`/orders/${encodeURIComponent(id)}/cancel`, { method: 'POST', body });
      },
      async postPayment(id, body, key) {
        if (!key) throw new Core.McqError('no_idempotency_key', 'Refusing to pay without an Idempotency-Key');
        return call(`/orders/${encodeURIComponent(id)}/payments`, { method: 'POST', body, headers: { 'Idempotency-Key': key } });
      },
      async me() {
        const d = await call('/store/me');
        return { storeName: d && d.store && d.store.name || '', storeCode: d && d.store && d.store.code || '' };
      },
      // The store's id and GST mode as well (new orders need both).
      async store() {
        const d = await call('/store/me'), s = d && d.store;
        if (!s || typeof s.id !== 'string') throw new Core.McqError('bad_response', 'Unexpected store data from the portal');
        return { id: s.id, storeName: s.name || '', storeCode: s.code || '', gstMode: s.gstMode || null };
      },
      // Active service items with prices (what the New Order screen offers).
      async pricelist(storeId) { return call(`/stores/${encodeURIComponent(storeId)}/active-pricelist`); },
      // Customers matching a name or phone fragment: [{ name, phone, orderCount }].
      async customers(search) {
        const d = await call(`/orders/store/customers?search=${encodeURIComponent(search)}&page=1&pageSize=25`);
        return Array.isArray(d) ? d : [];
      },
      // Every order of the store, any status (no status filter), as { code, status, challan }. For duplicate challans.
      async allChallans() {
        const out = [];
        for (let page = 1; page <= MAX_PAGES; page++) {
          const d = await call(`/orders/store?page=${page}&pageSize=${PAGE}`);
          if (!d || !Array.isArray(d.items)) throw new Core.McqError('bad_response', 'Unexpected order list from the portal');
          for (const o of d.items) out.push({ code: String(o.orderCode || o.tagCode || o.orderNumber || o.id), status: String(o.status || ''), challan: String(o.challanNumber || '') });
          const total = d.pagination && typeof d.pagination.total === 'number' ? d.pagination.total : out.length;
          if (d.items.length < PAGE || out.length >= total) return out;
        }
        throw new Core.McqError('too_many_orders', `More than ${MAX_PAGES * PAGE} orders; cannot check challans completely`);
      },
      /* Orders found by the portal search that carry exactly this challan. The search matches a substring of challan,
       * code, name or phone, needs 2+ characters and returns at most 50 rows: complete is false when the answer may be
       * cut off, and the caller must then use allChallans(). */
      async ordersWithChallan(q, same) {
        if (String(q).length < SEARCH_MIN) return { orders: [], complete: false };
        const d = await call(`/orders/search?q=${encodeURIComponent(q)}`), arr = Array.isArray(d) ? d : [];
        return { complete: arr.length < SEARCH_CAP, orders: arr.filter(o => o && same(o.challanNumber))
          .map(o => ({ code: String(o.orderCode || o.tagCode || o.orderNumber || o.id), status: String(o.status || '') })) };
      },
      // POST /orders/walk-in, as the portal's New Order screen does; always with an Idempotency-Key.
      async createOrder(body, key) {
        if (!key) throw new Core.McqError('no_idempotency_key', 'Refusing to create an order without an Idempotency-Key');
        return call('/orders/walk-in', { method: 'POST', body, headers: { 'Idempotency-Key': key } });
      },
    };
  }
  return { create };
});
