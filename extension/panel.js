/* Quick deliver & pay panel (REQ-MCQ-1..7), ported from the approved mock v4 to the real portal data.
 * mount(ctx) needs: ctx.api (MCQApi), ctx.lock (one write at a time), ctx.storage (chrome.storage.local-like),
 * ctx.printBills(bills) (final bill: RAW ESC/POS, else print dialog) and optionally ctx.test (exposes state for the fuzz harness)
 * and ctx.printOnly(kind 'bill'|'tag', orderIds) -> MCQTags.printOnly result (print without any change; the per-card links
 * and the bulk bar's two print buttons show only when it exists). */
(function (root) {
  'use strict';
  const Core = root.MCQCore, I18N = root.MCQI18N;
  const PILL = { ready_for_delivery: 'ready', processing: 'proc', out_for_delivery: 'ready' };
  const PAYS = ['unpaid', 'cash', 'upi'];               // per-challan payment tracker (rev 11)
  const STALE_MS = 60 * 1000;
  const READ_PARALLEL = 4;                               // bulk: fresh re-reads of the selected orders, a few at a time
  // Bulk-edit checkbox on list rows (shown only in bulk mode, so the rows keep their layout otherwise).
  const CHECK = '<span class="pchk" aria-hidden="true"><svg viewBox="0 0 16 16" width="11" height="11"><path d="M3 8.5l3 3 7-7" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></span>';

  const TEMPLATE = `
<section class="panel" id="panel" aria-label="Quick deliver &amp; pay">
  <div class="ph">
    <h2><svg class="ticon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 2 4 14h7l-1 8 9-12h-7l1-8z"/></svg><span data-t="title"></span></h2>
    <button type="button" class="bulkt" id="bulkT" aria-pressed="false" data-t="bulk" data-t-title="bulkTitle"></button>
    <!-- Rev 12 / mock v6: agent access lives in a small ⚙ menu (icon only); no strip or text on the page itself. -->
    <button type="button" class="gear" id="gear" aria-haspopup="dialog" aria-expanded="false" aria-controls="pop" data-t-aria="settings">⚙</button>
    <span class="lang" role="group" aria-label="Language"><button type="button" id="lEn" lang="en">EN</button><button type="button" id="lHi" lang="hi">हिं</button></span>
  </div>
  <div class="gearpop hide" id="pop" role="dialog" data-t-aria="settings">
    <div class="access" id="access">
      <span class="dot"></span>
      <span><b data-t="agentAccess"></b> <span id="accState"></span> · <span data-t="agentWho"></span></span>
      <button type="button" class="linkbtn" id="accLog"></button>
      <label class="switch" data-t-title="agentSwitch"><input type="checkbox" id="accOn" checked><span></span></label>
    </div>
    <div class="access" id="autoRow">
      <span class="dot"></span>
      <span><b data-t="autoSignIn"></b> <span id="autoState"></span> · <span data-t="autoSignInWho"></span></span>
      <label class="switch" data-t-title="autoSignInSwitch"><input type="checkbox" id="autoOn" checked><span></span></label>
    </div>
    <div class="activity hide" id="activity"><div id="actRows"></div><div class="hint" id="actHint"></div></div>
  </div>

  <div class="pb" id="stepPick">
    <label class="small" for="q" data-t="searchLabel"></label>
    <form class="search" id="qform" autocomplete="off">
      <div class="qwrap">
        <input type="text" id="q" autocomplete="off" inputmode="search">
        <button type="button" class="qclear hide" id="qclear" aria-label="Clear">×</button>
      </div>
      <button class="btn" id="go" type="submit" data-t="find"></button>
    </form>
    <div id="empty">
      <div class="lhead"><b id="lTitle"></b><span><span class="hint" id="lCount" style="margin:0"></span> <button type="button" class="linkbtn" id="reload" data-t="refresh"></button></span></div>
      <div class="plist" id="plist"></div>
      <div class="hint hide" id="bHint" data-t="bulkHint"></div>
    </div>
    <div id="found" class="hide">
      <div class="cust"><div class="cline"><span class="cavatar" id="cInit"></span><div><b class="cname" id="cName"></b><div class="cphone">📞 <span id="cPhone"></span></div></div><span class="ccount" id="cCount"></span></div></div>
      <div class="olist" id="rows"></div>
      <div class="hint multihint" data-t="multiHint"></div>
      <label class="opt" style="margin-top:14px"><input type="checkbox" id="printAfter"> <span data-t="printAfter"></span></label>
      <div class="hint err hide" id="pickErr"></div>
    </div>
    <div id="notFound" class="hide hint" style="margin-top:14px;color:#b91c1c" data-t="notFound"></div>
  </div>

  <div class="pb hide" id="stepConfirm">
    <div class="confirm">
      <h3 data-t="confirmTitle"></h3>
      <div id="cSummary"></div>
      <ul id="cList"></ul>
      <div class="total"><span data-t="collectNow"></span><span id="cTotal"></span></div>
      <div class="hint" data-t="confirmHint"></div>
    </div>
  </div>

  <div class="pb hide" id="stepDone">
    <ul class="result" id="rList"></ul>
    <div id="rcptWrap" class="rcptwrap">
      <div class="hint" style="text-align:center" data-t="rcptHint"></div>
      <div class="receipt" id="rcpt"></div>
      <div style="text-align:center"><button type="button" class="btn sm" id="rcptPrint" data-t="printAgain"></button></div>
    </div>
  </div>

  <div class="pf">
    <div class="bulkbar hide" id="bulkBar">
      <div class="bcount"><span id="bCount"></span><span class="bp"><button type="button" class="plink hide" id="bBills"></button><button type="button" class="plink hide" id="bTags"></button><button type="button" class="linkbtn" id="bClear" data-t="selClear"></button></span></div>
      <div class="bbtns">
        <button type="button" class="btn" id="bProc" data-to="proc" disabled></button>
        <button type="button" class="btn" id="bReady" data-to="ready" disabled></button>
        <button type="button" class="btn deliv" id="bDeliv" data-to="deliv" disabled></button>
      </div>
      <div class="hint" data-t="bulkPayNote"></div>
    </div>
    <button type="button" class="btn primary full" id="primary" disabled></button>
    <div style="display:flex;gap:8px;margin-top:8px" id="secRow" class="hide">
      <button type="button" class="btn" style="flex:1" id="back" data-t="back"></button>
    </div>
  </div>
  <div class="toast" id="toast" role="status" aria-live="polite"></div>
</section>`;

  const esc = v => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // What a print-only request did (MCQTags.printOnly result), in words. Shared with the order page bar.
  function printNote(t, kind, r) {
    if (!r) return { text: t.printErr('?'), err: true };
    const notRead = r.failed && r.failed.length ? ` · ${t.notRead(r.failed.length)}` : '';
    if (kind === 'tag' && !r.labels && !r.via) return { text: t.noTags + notRead, err: true };
    if (!r.via) return { text: t.printErr((r.error && r.error.message) || t.opFailed) + notRead, err: true };
    const text = kind === 'bill' ? (r.via === 'raw' ? t.sentBill(r.sent, r.printer) : t.dialogBill(r.sent))
      : (r.via === 'queue' ? t.sentTag(r.sent, r.printer) : t.dialogTag(r.sent));
    return { text: text + notRead, err: false };
  }
  const inRupees = p => (p / 100).toFixed(2).replace(/\.00$/, '');
  const initials = name => String(name).split(/\s+/).filter(Boolean).map(w => [...w][0]).slice(0, 2).join('').toUpperCase() || '?';

  function mount(ctx) {
    const host = document.createElement('div');
    host.id = 'mcq-quick-root';
    const shadow = host.attachShadow({ mode: ctx.test ? 'open' : 'closed' });
    try { const sheet = new CSSStyleSheet(); sheet.replaceSync(root.MCQPanelCSS); shadow.adoptedStyleSheets = [sheet]; }
    catch { const st = document.createElement('style'); st.textContent = root.MCQPanelCSS; shadow.appendChild(st); }
    const wrap = document.createElement('div');
    wrap.className = 'root';
    wrap.innerHTML = TEMPLATE;
    shadow.appendChild(wrap);
    // Where the page lives is up to the caller: in the portal, MCQPortal puts it in the portal's main area (rev 9);
    // without ctx.place (fuzz harness) it goes into the document body.
    if (!ctx.place) document.body.appendChild(host);

    const $ = id => shadow.getElementById(id);
    const S = {
      lang: 'en', step: 'pick', view: 'list', orders: [], load: 'idle', loadErr: '', loadedAt: 0, store: { storeName: '', storeCode: '' },
      cust: null, many: null, sel: new Map(), plan: null, results: null, running: false,
      agentOn: true, autoOn: true, helper: { connected: false, error: '' }, activity: [], printed: 0,
      // Bulk edit (mock v6): bsel = selected order ids, anchor = last clicked id (Shift+click range), busy = target being checked.
      bulk: false, bsel: new Set(), anchor: null, bulkBusy: null, bulkPrint: null,
      printing: null, lastPrintOnly: null,          // print only (bill / tag): the kind being printed, and the last result
    };
    const T = () => I18N[S.lang];

    /* ---------- Async bookkeeping (lets the fuzz harness wait for the panel to settle) ---------- */
    let busy = 0; const waiters = [];
    const track = p => { busy++; return Promise.resolve(p).finally(() => { busy--; if (!busy) waiters.splice(0).forEach(f => f()); }); };
    const idle = () => busy ? new Promise(r => waiters.push(r)) : Promise.resolve();

    /* ---------- Shown as a page (rev 9): the portal sidebar item opens it; no launcher, overlay or shortcut ---------- */
    function openPanel() {
      if (S.step === 'pick') $('q').focus({ preventScroll: true });
      if (S.load !== 'loading' && (S.load !== 'ok' || Date.now() - S.loadedAt > STALE_MS)) loadOrders();
    }

    /* ---------- Language (REQ-MCQ-7) ---------- */
    function applyLang() {
      const t = T();
      $('lEn').classList.toggle('on', S.lang === 'en'); $('lHi').classList.toggle('on', S.lang === 'hi');
      wrap.setAttribute('lang', S.lang);
      shadow.querySelectorAll('[data-t]').forEach(el => { el.textContent = t[el.dataset.t]; });
      shadow.querySelectorAll('[data-t-title]').forEach(el => { el.title = t[el.dataset.tTitle]; });
      shadow.querySelectorAll('[data-t-aria]').forEach(el => { el.setAttribute('aria-label', t[el.dataset.tAria]); });
      $('q').placeholder = t.placeholder; $('qclear').title = t.clear;
      renderAccess();
      if (S.step === 'pick') { if (S.view === 'found' && S.cust) { renderCustomer(); renderRows(); } else if (S.view !== 'notFound') renderList(); }
      if (S.step === 'confirm') renderConfirm();
      if (S.step === 'done') renderDone();
      update();
      langListeners.forEach(fn => { try { fn(t.title); } catch { /* sidebar label */ } });
    }
    const langListeners = [];
    function setLang(l) { S.lang = l; ctx.storage.set({ lang: l }); applyLang(); }
    $('lEn').onclick = () => setLang('en'); $('lHi').onclick = () => setLang('hi');

    /* ---------- Loading open orders ---------- */
    let loadSeq = 0, loading = Promise.resolve();
    function loadOrders() {
      const seq = ++loadSeq;
      S.load = 'loading';
      if (S.step === 'pick' && S.view === 'list') renderList();
      loading = track((async () => {
        try {
          const [orders, me] = await Promise.all([ctx.api.listOpen(), S.store.storeName ? S.store : ctx.api.me().catch(() => S.store)]);
          if (seq !== loadSeq) return;
          S.orders = orders; S.store = me; S.load = 'ok'; S.loadedAt = Date.now();
          // Bulk selection keeps only orders that are still open (a refresh drops delivered ones).
          const open = new Set(orders.map(o => o.id));
          for (const id of [...S.bsel]) if (!open.has(id)) S.bsel.delete(id);
          if (S.anchor && !open.has(S.anchor)) S.anchor = null;
        } catch (e) {
          if (seq !== loadSeq) return;
          S.load = e && e.code === 'signed_out' ? 'signed_out' : 'error'; S.loadErr = (e && e.message) || String(e);
        }
        if (S.step === 'pick' && S.view === 'list') renderList();
        update();
      })());
      return loading;
    }
    $('reload').onclick = () => { if (S.step === 'pick') loadOrders(); };

    /* ---------- Search, list, pick (REQ-MCQ-2/3) ---------- */
    function setView(v) {
      S.view = v;
      $('empty').classList.toggle('hide', v !== 'list' && v !== 'many');
      $('found').classList.toggle('hide', v !== 'found');
      $('notFound').classList.toggle('hide', v !== 'notFound');
      $('qclear').classList.toggle('hide', !$('q').value);
    }
    const listRows = () => S.view === 'many' ? (S.many || []) : Core.filterOrders(S.orders, $('q').value);
    function renderList() {
      const t = T(), filter = $('q').value, rows = listRows();
      $('lTitle').textContent = S.view === 'many' ? t.manyFound : filter.trim() ? t.matching : S.bulk ? t.bulkList : t.allOpen;
      $('plist').classList.toggle('bulk', S.bulk);
      $('bHint').classList.toggle('hide', !S.bulk);
      $('lCount').textContent = S.load === 'ok' || S.view === 'many' ? t.nOrders(rows.length) : '';
      let html;
      // Rev 13: skeleton rows (same markup and classes as real rows, so nothing moves when the data arrives).
      const refreshing = S.view !== 'many' && S.load === 'loading' && S.orders.length > 0;   // rows shown stay, as skeletons
      $('plist').setAttribute('aria-busy', String(S.load === 'loading'));
      if (S.view !== 'many' && S.load === 'loading' && !S.orders.length) html = skeletonRows(t);
      else if (S.view !== 'many' && S.load === 'signed_out') html = `<div class="lerr">${esc(t.signedOut)}</div>`;
      else if (S.view !== 'many' && S.load === 'error') html = `<div class="lerr">${esc(t.loadErr(S.loadErr))}</div>`;
      else html = rows.length ? rows.map((o, n) => { const on = S.bulk && S.bsel.has(o.id); return `
        <button type="button" class="prow${on ? ' sel' : ''}" data-id="${esc(o.id)}" data-code="${esc(o.code)}"${S.bulk ? ` aria-pressed="${on}"` : ''} style="--d:${Math.min(n, 12) * 25}ms">
          ${CHECK}
          <span class="pch">${esc(o.challan ? Core.challanShow(o.challan) : o.code)}</span>
          <span class="pcu">${esc(o.name)}<small>${esc(Core.phoneShow(o.phone))}</small></span>
          ${ageHtml(o, 'page')}
          <span class="pill ${PILL[o.status] || 'pend'}">${esc(t.st[o.status] || o.status)}</span>
          <span class="pdue">${o.balPaise ? Core.rs(o.balPaise) : '—'}</span>
        </button>`; }).join('') : `<div class="lempty">${esc(filter.trim() ? t.noMatch : t.noneOpen)}</div>`;
      $('plist').innerHTML = html;
      if (refreshing) $('plist').querySelectorAll('.prow').forEach(r => r.classList.add('skel'));
      $('plist').querySelectorAll('.prow').forEach(r => {
        r.onmousedown = e => { if (S.bulk && e.shiftKey) e.preventDefault(); };        // no text selection on Shift+click
        r.onclick = e => {
          if (S.step !== 'pick') return;
          if (S.bulk) { bulkClick(r.dataset.id, e.shiftKey); return; }
          $('q').value = r.dataset.code; find();
        };
      });
    }
    // First load: six rows with the real row markup and typical-length placeholder text, content hidden (.skel).
    function skeletonRows(t) {
      return `<span class="sr-only" role="status">${esc(t.loading)}</span>` + Array.from({ length: 6 }, () => `
        <div class="prow skel" aria-hidden="true">
          ${CHECK}
          <span class="pch">00000</span>
          <span class="pcu">Customer name<small>00000 00000</small></span>
          <span class="age page">1 day ago</span>
          <span class="pill pend">${esc(t.st.processing || 'Processing')}</span>
          <span class="pdue">₹000.00</span>
        </div>`).join('');
    }
    // Order age (rev 9): '25 min ago', amber from 1 day; [data-at] labels are refreshed every minute.
    function ageHtml(o, cls) {
      const a = Core.orderAge(o.createdAt);
      return a ? `<span class="age ${cls}${a.old ? ' old' : ''}" data-at="${esc(o.createdAt)}">${esc(T().age(a))}</span>` : `<span class="age ${cls}"></span>`;
    }
    function refreshAges() {
      shadow.querySelectorAll('[data-at]').forEach(el => {
        const a = Core.orderAge(el.dataset.at);
        el.textContent = T().age(a); el.classList.toggle('old', !!(a && a.old));
      });
    }
    setInterval(refreshAges, 60000);
    function animate(id) { const el = $(id); el.classList.remove('fadein'); void el.offsetWidth; el.classList.add('fadein'); }
    function showList(anim) {
      if (S.step !== 'pick') return;
      findSeq++;
      S.cust = null; S.many = null; S.sel.clear(); $('rows').innerHTML = ''; $('pickErr').classList.add('hide');
      setView('list'); renderList();
      if (anim) animate('empty');
      update();
    }
    function resetSearch(focus) { if (S.step !== 'pick') return; $('q').value = ''; showList(true); if (focus) $('q').focus(); }

    let findSeq = 0;
    function find() {
      if (S.step !== 'pick') return;
      const k = $('q').value.trim(), seq = ++findSeq;
      $('qclear').classList.toggle('hide', !$('q').value);
      if (!k) { showList(true); return; }
      if (S.bulk) { showList(false); return; }            // bulk mode: typing / Find only filters the list (mock v6)
      if (S.load === 'loading') { track(loading.then(() => { if (seq === findSeq && S.step === 'pick') find(); })); return; }
      const hit = Core.lookup(S.orders, k);
      if (hit || S.load !== 'ok') { openHit(hit); return; }
      // Not in the open list (or the list is stale): ask the portal's own search, keep only open orders.
      track(ctx.api.search(k).then(found => {
        if (seq !== findSeq || S.step !== 'pick') return;
        const known = new Set(S.orders.map(o => o.id));
        for (const o of found) if (Core.isOpen(o) && !known.has(o.id)) S.orders.push(o);
        openHit(Core.lookup(S.orders, k));
      }, () => { if (seq === findSeq && S.step === 'pick') openHit(null); }));
    }
    function openHit(hit) {
      S.sel.clear(); S.cust = null; S.many = null; $('pickErr').classList.add('hide');
      if (!hit) { $('rows').innerHTML = ''; setView('notFound'); update(); return; }
      if (hit.kind === 'many') { S.many = hit.orders; $('rows').innerHTML = ''; setView('many'); renderList(); animate('empty'); update(); return; }
      const c = Core.customers(S.orders.filter(o => o.custId === hit.custId))[0];
      if (!c) { setView('notFound'); update(); return; }
      S.cust = c;
      const pre = new Set(hit.orderIds || (hit.orderId ? [hit.orderId] : []));
      // Usual case: one challan. Pre-select the matched order(s), or the only order the customer has.
      c.orders.forEach(o => { if (pre.has(o.id) || c.orders.length === 1) S.sel.set(o.id, Core.defaults(o)); });
      setView('found');
      $('found').classList.toggle('single', c.orders.length === 1);
      renderCustomer(); renderRows(); animate('found');
    }
    function renderCustomer() {
      const c = S.cust;
      $('cName').textContent = c.name; $('cPhone').textContent = Core.phoneShow(c.phone);
      $('cCount').textContent = T().openOrders(c.orders.length); $('cInit').textContent = initials(c.name);
    }
    $('qform').onsubmit = e => { e.preventDefault(); find(); };
    $('q').onkeydown = e => { if (e.key === 'Escape') { e.preventDefault(); resetSearch(true); } };
    $('q').oninput = () => { if (S.step !== 'pick') return; showList(false); };
    $('qclear').onclick = () => resetSearch(true);

    /* ---------- Bulk edit (mock v6) ---------- */
    // Click toggles one order. Shift+click selects every visible order between the anchor (the last click) and this one.
    function bulkClick(id, shift) {
      if (S.step !== 'pick' || !S.bulk || S.bulkBusy) return;
      const ids = [...$('plist').querySelectorAll('.prow[data-id]')].map(r => r.dataset.id);
      const a = ids.indexOf(S.anchor), b = ids.indexOf(id);
      if (b < 0) return;
      if (shift && a >= 0) { const [lo, hi] = a < b ? [a, b] : [b, a]; ids.slice(lo, hi + 1).forEach(x => S.bsel.add(x)); }
      else if (S.bsel.has(id)) S.bsel.delete(id); else S.bsel.add(id);
      S.anchor = id;
      paintBulk(); update();
    }
    function paintBulk() {
      $('plist').querySelectorAll('.prow[data-id]').forEach(r => { const on = S.bsel.has(r.dataset.id); r.classList.toggle('sel', on); r.setAttribute('aria-pressed', String(on)); });
    }
    let bulkSeq = 0;
    function setBulk(on) {
      if (S.running) return;                               // never while a write sequence runs
      bulkSeq++;                                           // drops a re-read still in flight
      S.plan = null; S.results = null; S.partial = null; S.confirmed = null; S.bulkPrint = null; S.bulkBusy = null;
      S.bulk = on; S.bsel.clear(); S.anchor = null;
      if (S.step !== 'pick') show('pick');
      resetSearch(false);
    }
    // Re-read the selected orders (status, balance and transitions as the portal has them now), then freeze the plan.
    // Forward-only batches apply at once; if any order would move back, the confirm screen lists them first.
    function bulkApply(to) {
      if (S.step !== 'pick' || !S.bulk || !S.bsel.size || S.bulkBusy || S.running) return;
      const seq = ++bulkSeq, ids = [...S.bsel];
      S.bulkBusy = to; update();
      track(freshOrders(ids).then(orders => {
        if (seq !== bulkSeq) return;
        S.bulkBusy = null;
        if (S.step !== 'pick' || !S.bulk) { update(); return; }
        let plan = null;
        try { plan = Core.buildBulkPlan({ orders, to, print: true }); } catch { /* nothing left to change */ }
        if (!plan) { renderList(); update(); return; }
        if (plan.hasBackward) { S.plan = plan; renderConfirm(); show('confirm'); }
        else runBulk(plan);
      }));
    }
    // Fresh copies of the orders, a few reads at a time. An order that cannot be read keeps its listed copy
    // (the executor re-reads it again before every write). Orders that are no longer open leave the list and the selection.
    async function freshOrders(ids) {
      const listed = new Map(S.orders.map(o => [o.id, o])), out = new Array(ids.length);
      let next = 0;
      const worker = async () => { while (next < ids.length) { const k = next++; try { out[k] = await ctx.api.getOrder(ids[k]); } catch { out[k] = listed.get(ids[k]); } } };
      await Promise.all(Array.from({ length: Math.min(READ_PARALLEL, ids.length) }, worker));
      const got = out.filter(Boolean), fresh = new Map(got.map(o => [o.id, o]));
      S.orders = S.orders.map(o => fresh.get(o.id) || o).filter(o => Core.isOpen(o));
      for (const o of got) if (!Core.isOpen(o)) S.bsel.delete(o.id);
      return got;
    }
    function runBulk(plan) {
      S.plan = plan; S.results = null; S.partial = new Map(); S.bulkPrint = null; S.running = true;
      renderDone(); show('done');
      const stepDone = r => { if (S.plan !== plan) return; S.partial.set(r.id, r); bulkRow(r.id); };
      track(ctx.lock.run(() => Core.executePlan(plan, ctx.api, stepDone)).then(results => results, err => plan.items.map(i => ({
        id: i.id, code: i.code, status: 'error', statusErr: String(err && err.message || err), pay: i.amountPaise ? 'skipped' : 'none', payErr: '', paidPaise: 0,
      }))).then(results => {
        S.running = false;
        if (S.plan !== plan) { update(); return; }
        S.results = results; results.forEach(r => { S.partial.set(r.id, r); bulkRow(r.id); });
        const bills = Core.billIds(plan, results).size;
        if (plan.print && bills) {
          S.bulkPrint = { state: 'printing', n: bills }; bulkPrintLine(); update();
          return doPrint(plan, results).then(() => {
            if (S.plan !== plan) return;
            S.bulkPrint = S.lastPrint && S.lastPrint.via ? { state: 'ok', n: S.lastBills || bills } : { state: 'fail', n: bills };
            bulkPrintLine();
          });
        }
        update();
      }));
    }
    const who = i => `${esc(i.challan ? Core.challanShow(i.challan) : i.code)} · ${esc(i.name)}`;
    const stName = s => T().st[s] || s;
    function bulkRowHtml(i, r) {
      const t = T(), to = esc(t.bto[i.to]);
      if (!r) return `<span>${who(i)}: ${to}${i.amountPaise ? ' · ' + esc(Core.rs(i.amountPaise)) : ''}</span>`;   // placeholder under the skeleton
      if (r.status === 'error') return `<span class="err">✗ ${who(i)}</span>: ${esc(t.failStatus(r.statusErr))}`;
      if (r.pay === 'error') return `<span class="err">✗ ${who(i)}</span>: ${esc(t.failPay(t.bto[i.to], r.payErr))}` +
        (r.balanceChanged ? '' : ` <button type="button" class="btn sm" data-retry="${esc(r.code)}">${esc(t.retry)}</button>`);
      return `<span class="ok">✓ ${who(i)}</span>: ${to}` + (r.pay === 'ok' ? ' · ' + esc(t.recorded(Core.rs(r.paidPaise), t.method.upi)) + (r.already ? ` (${esc(t.alreadyPaid)})` : '') : '');
    }
    function renderBulkDone() {
      const t = T(), p = S.plan, res = S.partial || new Map();
      $('rList').setAttribute('aria-busy', String(!!S.running));
      $('rList').innerHTML = p.items.map((i, n) => { const r = res.get(i.id);
        return `<li class="resin${r ? '' : ' skel'}" data-id="${esc(i.id)}" style="--d:${80 + n * 90}ms">${bulkRowHtml(i, r)}</li>`; }).join('')
        + p.skipped.map((i, n) => `<li class="resin skipped" style="--d:${80 + (p.items.length + n) * 90}ms">– ${who(i)}: ${esc(i.reason === 'closed' ? t.closedSkip(stName(i.fromStatus)) : t.unchanged(t.bto[p.to] || stName(i.fromStatus)))}</li>`).join('');
      bindRetry();
      bulkPrintLine();
      $('rcptWrap').classList.add('hide');
    }
    function bulkRow(id) {
      const li = [...$('rList').children].find(x => x.dataset.id === id), i = S.plan.items.find(x => x.id === id);
      if (!li || !i) return;
      li.innerHTML = bulkRowHtml(i, S.partial.get(id)); li.classList.toggle('skel', !S.partial.has(id));
      bindRetry();
    }
    // One line under the results while bills print, then what happened.
    function bulkPrintLine() {
      const old = $('bPrint'); if (old) old.remove();
      const bp = S.bulkPrint; if (!bp) return;
      const t = T(), li = document.createElement('li');
      li.id = 'bPrint'; li.className = 'resin hint';
      li.textContent = '🖨 ' + (bp.state === 'printing' ? t.printingN(bp.n) : bp.state === 'ok' ? t.printedN(bp.n) : t.printFailed);
      $('rList').appendChild(li);
    }
    $('bulkT').onclick = () => setBulk(!S.bulk);
    $('bClear').onclick = () => { if (S.step !== 'pick' || !S.bulk || S.bulkBusy) return; S.bsel.clear(); S.anchor = null; paintBulk(); update(); };
    ['bProc', 'bReady', 'bDeliv'].forEach(id => { $(id).onclick = () => bulkApply($(id).dataset.to); });
    /* ---------- Print bill / Print tag: never changes status, payment or selection (mock v6) ---------- */
    // ctx.printOnly(kind, ids) reads the orders and prints; the buttons show only when it exists. One print at a time.
    let toastTimer = null;
    function toast(note) {
      const el = $('toast');
      el.textContent = note.text; el.classList.toggle('err', !!note.err); el.classList.add('on');
      clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('on'), note.err ? 6000 : 3500);
    }
    function printOnly(kind, ids) {
      if (!ctx.printOnly || !ids.length || S.printing) return;
      S.printing = kind; update(); paintPrint();
      track(Promise.resolve().then(() => ctx.printOnly(kind, ids)).then(r => r, e => ({ via: null, error: { message: (e && e.message) || String(e) }, failed: [] }))
        .then(r => { S.printing = null; S.lastPrintOnly = { kind, ids, r }; toast(printNote(T(), kind, r)); update(); paintPrint(); }));
    }
    const paintPrint = () => shadow.querySelectorAll('.oprint .plink').forEach(b => { b.disabled = !!S.printing; });
    $('bBills').onclick = () => { if (S.step === 'pick' && S.bulk && S.bsel.size) printOnly('bill', [...S.bsel]); };
    $('bTags').onclick = () => { if (S.step === 'pick' && S.bulk && S.bsel.size) printOnly('tag', [...S.bsel]); };

    /* ---------- Order cards (REQ-MCQ-4) ---------- */
    function renderRows() {
      const t = T(), c = S.cust;
      $('rows').innerHTML = c.orders.map((o, i) => {
        const d = S.sel.get(o.id) || Core.defaults(o);
        return `<div class="ocard" data-id="${esc(o.id)}" role="button" aria-pressed="false" style="--d:${i * 45}ms">
          <span class="ocheck"><svg viewBox="0 0 16 16" width="12" height="12"><path d="M3 8.5l3 3 7-7" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg></span>
          <span class="ocode">${esc(o.code)}${o.challan ? `<small>#${esc(Core.challanShow(o.challan))}</small>` : ''} ${ageHtml(o, 'oage')}</span>
          <span class="opill pill ${PILL[o.status] || 'pend'}">${esc(t.st[o.status] || o.status)}</span>
          <span class="oitems">${esc(o.items)}</span>
          <span class="ometa">${t.total} <b>${Core.rs(o.totalPaise)}</b> · ${t.due} <b>${Core.rs(o.balPaise)}</b></span>
          <span class="ocollect">${t.collect} <input type="number" class="amt" min="0" max="${inRupees(o.balPaise)}" step="0.01" value="${inRupees(d.amt)}" ${o.balPaise ? '' : 'disabled'} readonly>
            <span class="mini pay" role="group" aria-label="${esc(t.payMethod)}">${PAYS.map(x =>
              `<button type="button" data-pay="${x}" class="${d.pay === x ? 'on' : ''}" ${o.balPaise ? '' : 'disabled'}>${esc(t.pay[x])}</button>`).join('')}</span></span>
          <span class="oset">${t.setTo}
            <span class="mini tgt">${['ready', 'deliv'].map(x => { const ok = Core.canTarget(o, x);
              return `<button type="button" data-to="${x}" class="${d.to === x ? 'on' : ''}" ${ok ? '' : `disabled title="${esc(t.notAllowed)}"`}>${t.to[x]}</button>`; }).join('')}</span>
          </span>
          <span class="onote"></span>
          ${ctx.printOnly ? `<span class="oprint"><button type="button" class="plink" data-p="bill"${S.printing ? ' disabled' : ''}>${esc(t.printBill)}</button><button type="button" class="plink" data-p="tag"${S.printing ? ' disabled' : ''}>${esc(t.printTag)}</button></span>` : ''}
        </div>`;
      }).join('');
      $('rows').querySelectorAll('.ocard').forEach(card => {
        const o = c.orders.find(x => x.id === card.dataset.id), inp = card.querySelector('input.amt');
        const current = () => {
          const on = card.querySelector('.tgt .on'), p = card.querySelector('.pay .on');
          return { to: on ? on.dataset.to : null, amt: Core.clampPaise(inp.value, o.balPaise), pay: p ? p.dataset.pay : 'unpaid' };
        };
        const select = () => { if (!S.sel.has(o.id)) { S.sel.set(o.id, current()); paint(card, o); } return S.sel.get(o.id); };
        // Tracker and amount stay in sync (Core.syncPay): Unpaid = 0; 0 = Unpaid; an amount while Unpaid = UPI.
        const setPay = (s, next, typing) => {
          Object.assign(s, next);
          card.querySelectorAll('.pay button').forEach(x => x.classList.toggle('on', x.dataset.pay === s.pay));
          if (!typing) inp.value = inRupees(s.amt);
          paint(card, o);
        };
        card.onclick = e => {
          if (S.step !== 'pick' || e.target === inp || e.target.closest('.mini')) return;
          if (c.orders.length === 1 && S.sel.has(o.id)) return;             // the only order stays selected
          if (S.sel.has(o.id)) S.sel.delete(o.id); else S.sel.set(o.id, current());
          paint(card, o);
        };
        inp.onclick = e => { e.stopPropagation(); if (S.step !== 'pick') return; if (!S.sel.has(o.id)) { select(); inp.select(); } };
        inp.oninput = () => {
          if (S.step !== 'pick' || !S.sel.has(o.id)) return;
          const s = S.sel.get(o.id);
          if (inp.value.trim() === '') { s.amt = 0; note(card, o); update(); return; }   // mid-edit: decide on change
          setPay(s, Core.syncPay(o, { pay: s.pay, amt: Core.clampPaise(inp.value, o.balPaise) }, 'amt'), true);
        };
        inp.onchange = () => {
          if (S.step !== 'pick' || !S.sel.has(o.id)) return;
          const s = S.sel.get(o.id);
          setPay(s, Core.syncPay(o, { pay: s.pay, amt: Core.clampPaise(inp.value, o.balPaise) }, 'amt'));
        };
        // Print only: no selection change, no status or payment change.
        card.querySelectorAll('.oprint .plink').forEach(b => b.onclick = e => { e.stopPropagation(); if (S.step === 'pick' && !b.disabled) printOnly(b.dataset.p, [o.id]); });
        card.querySelectorAll('.pay button').forEach(b => b.onclick = e => {
          e.stopPropagation();
          if (S.step !== 'pick' || b.disabled) return;
          const s = select();
          setPay(s, Core.syncPay(o, { pay: b.dataset.pay, amt: s.amt }, 'pay'));
        });
        card.querySelectorAll('.tgt button').forEach(b => b.onclick = e => {
          e.stopPropagation();
          if (S.step !== 'pick' || b.disabled) return;
          card.querySelectorAll('.tgt button').forEach(x => x.classList.toggle('on', x === b));
          const s = select();
          s.to = b.dataset.to;
          // Delivered defaults to collecting the full balance by UPI; Ready for pickup keeps what is set (Unpaid by default).
          if (s.to === 'deliv' && s.pay === 'unpaid' && o.balPaise > 0) setPay(s, Core.syncPay(o, { pay: 'upi', amt: 0 }, 'pay'));
          paint(card, o);
        });
        paint(card, o);
      });
      update();
    }
    function note(card, o) {
      const t = T(), s = S.sel.get(o.id), n = card.querySelector('.onote');
      if (!s) { n.textContent = ''; return; }
      const parts = [];
      if (o.status === 'ready_for_delivery' && s.to === 'ready') parts.push(t.statusSame);
      if (s.amt > 0 && s.amt < o.balPaise) parts.push(t.partial(Core.rs(o.balPaise - s.amt)));
      if (s.amt === 0 && s.to === 'deliv' && o.balPaise > 0) parts.push(t.noPay(Core.rs(o.balPaise)));
      n.textContent = parts.join(' · ');
    }
    function paint(card, o) {
      const on = S.sel.has(o.id), inp = card.querySelector('input.amt');
      const s = S.sel.get(o.id);
      // Unpaid locks the amount at 0 (mock v6); choosing Cash or UPI unlocks it with the full balance.
      card.classList.toggle('sel', on); card.setAttribute('aria-pressed', String(on)); inp.readOnly = !on || !s || s.pay === 'unpaid';
      note(card, o); update();
    }
    const picked = () => S.cust && S.step === 'pick' ? Core.picked(S.cust.orders, S.sel) : [];
    // 'UPI', 'Cash' or 'UPI + Cash' in the current language for a list of methods.
    const methodsText = ms => { const t = T(), u = [...new Set(ms.filter(Boolean))]; return ['upi', 'cash'].filter(m => u.includes(m)).map(m => t.method[m]).join(' + '); };

    /* ---------- Steps ---------- */
    function show(s) {
      S.step = s;
      ['Pick', 'Confirm', 'Done'].forEach(x => { const el = $('step' + x), on = x.toLowerCase() === s;
        el.classList.toggle('hide', !on); if (on) { el.classList.remove('stepin'); void el.offsetWidth; el.classList.add('stepin'); } });
      $('secRow').classList.toggle('hide', s !== 'confirm');
      update();
    }
    function update() {
      const t = T(), b = $('primary'), bar = S.bulk && S.step === 'pick', bulkPlan = !!(S.plan && S.plan.bulk);
      $('bulkT').setAttribute('aria-pressed', String(S.bulk)); $('bulkT').disabled = !!S.running;
      $('bulkBar').classList.toggle('hide', !bar); b.classList.toggle('hide', bar);
      if (bar) {
        const n = S.bsel.size, canPrint = typeof ctx.printOnly === 'function';
        $('bCount').innerHTML = t.nSel(n);
        ['bProc', 'bReady', 'bDeliv'].forEach(id => { const x = $(id); x.disabled = !n || !!S.bulkBusy; x.textContent = S.bulkBusy === x.dataset.to ? t.checking : t.bto[x.dataset.to]; });
        $('bClear').disabled = !!S.bulkBusy;
        [['bBills', t.printBills, 'bill'], ['bTags', t.printTags, 'tag']].forEach(([id, txt, kind]) => {
          const x = $(id); x.classList.toggle('hide', !canPrint); x.disabled = !n || !!S.printing; x.textContent = S.printing === kind ? t.printing : txt(n);
        });
        return;
      }
      if (S.step === 'pick') {
        const p = picked(), sum = p.reduce((a, x) => a + x.s.amt, 0);
        const ms = methodsText(p.filter(x => x.s.amt > 0).map(x => x.s.pay));
        b.disabled = !p.length; b.textContent = p.length ? t.apply(p.length, sum ? Core.rs(sum) : '', ms) : t.tapToSelect;
      }
      if (S.step === 'confirm') { b.disabled = S.running; b.textContent = S.running ? t.applying : t.yesApply; $('back').disabled = S.running; }
      if (S.step === 'done') { b.disabled = bulkPlan && !!S.running; b.textContent = !bulkPlan ? t.next : S.running ? t.applying : t.backToList; }
    }
    function changes(i) {
      const t = T(), c = [];
      if (i.toStatus) c.push(t.chSet(esc(t.to[i.to])) + (i.steps.length > 1 ? ` <span class="hint">(${esc(t.via(i.steps.slice(0, -1).map(s => t.st[s] || s).join(' → ')))})</span>` : ''));
      if (i.amountPaise > 0) c.push(t.chCollect(Core.rs(i.amountPaise)) + ` <b>(${esc(t.method[i.method] || '')})</b>`);
      return c.join(', ');
    }
    function renderConfirm() {
      if (!S.plan) return;
      const t = T(), p = S.plan, box = $('stepConfirm').querySelector('.confirm');
      // Bulk: only shown when some orders would move back (mock v6), so it reads as a warning.
      box.classList.toggle('warn', !!p.bulk);
      box.querySelector('h3').textContent = p.bulk ? t.backTitle : t.confirmTitle;
      box.querySelector(':scope > .hint').textContent = p.bulk ? t.backHint : t.confirmHint;
      $('cTotal').parentElement.classList.toggle('hide', !!p.bulk && !p.collectPaise);
      $('cTotal').textContent = Core.rs(p.collectPaise);
      if (p.bulk) {
        $('cSummary').innerHTML = t.bulkSum(p.items.length, esc(t.bto[p.to]), p.collectPaise ? esc(Core.rs(p.collectPaise)) : '');
        $('cList').innerHTML = p.items.map(i => `<li data-id="${esc(i.id)}"${i.backward ? ' class="back"' : ''}><span>${who(i)}: ${i.backward ? '↩ ' : ''}${esc(t.movesBack(stName(i.fromStatus), t.bto[i.to]))}${i.amountPaise > 0 ? ` · ${t.chCollect(esc(Core.rs(i.amountPaise)))}` : ''}</span></li>`).join('');
        return;
      }
      $('cSummary').innerHTML = `<b>${esc(p.name)}</b> · ${esc(Core.phoneShow(p.phone))}<br>` + t.ordersPaidBy(p.items.length, p.collectPaise ? esc(methodsText(p.methods)) : '');
      $('cList').classList.toggle('running', !!S.running);
      $('cList').innerHTML = p.items.map(i => `<li data-id="${esc(i.id)}"${S.running ? ' class="skel"' : ''}><span>${esc(i.code)}: ${changes(i)}${i.amountPaise > 0 && i.amountPaise < i.balPaise ? ` <span style="color:var(--warn)">(${t.stillDue(Core.rs(i.balPaise - i.amountPaise))})</span>` : ''}</span></li>`).join('');
      $('cTotal').textContent = Core.rs(p.collectPaise);
    }
    $('primary').onclick = e => {
      if (S.step === 'pick') {
        if (S.bulk) return;                                    // bulk mode uses its own three buttons
        const p = picked();
        if (!p.length || !S.cust) return;
        try {
          S.plan = Core.buildPlan({ customer: S.cust, items: p.map(({ o, s }) => ({ order: o, to: s.to, amt: s.amt, method: s.amt > 0 ? s.pay : null })), print: $('printAfter').checked });
        } catch (err) { $('pickErr').textContent = err.message; $('pickErr').classList.remove('hide'); return; }
        renderConfirm(); show('confirm');
      } else if (S.step === 'confirm') {
        if (!S.plan) { show('pick'); return; }
        if (S.running || (e && e.detail > 1)) return;          // a double click on Apply never skips the confirm screen
        if (S.plan.bulk) { S.confirmed = S.plan; runBulk(S.plan); return; }
        S.running = true; update();
        const plan = S.plan;
        // Rev 13: every row shimmers with a spinner until its own result comes back (executePlan's onStep).
        $('cList').classList.add('running'); $('cList').setAttribute('aria-busy', 'true');
        [...$('cList').children].forEach(li => li.classList.add('skel'));
        const stepDone = r => { const li = [...$('cList').children].find(x => x.dataset.id === r.id); if (li) li.classList.remove('skel'); };
        track(ctx.lock.run(() => Core.executePlan(plan, ctx.api, stepDone)).then(results => results, err => plan.items.map(i => ({
          id: i.id, code: i.code, status: i.toStatus ? 'error' : 'none', statusErr: String(err && err.message || err), pay: i.amountPaise ? 'skipped' : 'none', payErr: '', paidPaise: 0,
        }))).then(results => {
          S.running = false; S.results = results; $('cList').classList.remove('running'); $('cList').setAttribute('aria-busy', 'false');
          renderDone(); show('done');
          if (plan.print && Core.billIds(plan, results).size) return doPrint(plan, results);
        }));
      } else {
        if (S.plan && S.plan.bulk) {
          if (S.running) return;                                // the batch (or a payment retry) is still running
          S.bsel.clear(); S.anchor = null;                      // a finished batch starts a fresh selection
        }
        S.plan = null; S.results = null; S.partial = null; S.confirmed = null; S.bulkPrint = null; show('pick'); resetSearch(true); loadOrders();
      }
    };
    $('back').onclick = () => {
      if (S.running || S.step !== 'confirm') return;
      const wasBulk = S.plan && S.plan.bulk;
      S.plan = null; show('pick');
      if (wasBulk && S.view === 'list') renderList();      // the re-read may have dropped orders that closed meanwhile
    };

    function renderDone() {
      if (S.plan && S.plan.bulk) { renderBulkDone(); return; }
      if (!S.plan || !S.results) return;
      const t = T(), p = S.plan;
      $('rList').innerHTML = S.results.map((r, n) => {
        const i = p.items.find(x => x.id === r.id), st = i.toStatus && r.status === 'ok' ? esc(t.to[i.to]) : '';
        const mm = esc(t.method[Core.itemMethod(p, i)] || '');
        let body;
        if (r.status === 'error') body = `<span class="err">✗ ${esc(r.code)}</span>: ${esc(t.failStatus(r.statusErr))}`;
        else if (r.pay === 'error') body = `<span class="err">✗ ${esc(r.code)}</span>: ${esc(t.failPay(st ? t.to[i.to] : '', r.payErr))}` +
          (r.balanceChanged ? '' : ` <button type="button" class="btn sm" data-retry="${esc(r.code)}">${esc(t.retry)}</button>`);
        else body = `<span class="ok">✓ ${esc(r.code)}</span>: ` + [st, r.pay === 'ok' ? t.recorded(Core.rs(r.paidPaise), mm) + (r.already ? ` (${esc(t.alreadyPaid)})` : '') : ''].filter(Boolean).join(' · ') +
          (r.pay === 'ok' && i.amountPaise < i.balPaise ? ` · <span style="color:var(--warn)">${t.stillDue(Core.rs(i.balPaise - i.amountPaise))}</span>` : '');
        return `<li class="resin" style="--d:${120 + n * 160}ms">${body}</li>`;
      }).join('');
      bindRetry();
      const r = Core.receiptLines(p, S.results, S.store);
      $('rcpt').textContent = r.text;
      $('rcptWrap').classList.toggle('hide', !p.print || !r.paidCount);
      $('rcptWrap').style.setProperty('--d', `${200 + p.items.length * 160}ms`);
    }
    // Retry only the failed payment of one order (same Idempotency-Key and re-read rule as the first try).
    function bindRetry() {
      $('rList').querySelectorAll('[data-retry]').forEach(b => b.onclick = () => {
        if (S.step !== 'done' || S.running || !S.results) return;
        S.running = true; b.disabled = true; update();
        const plan = S.plan, results = S.results;
        track(ctx.lock.run(() => Core.retryPayment(plan, results, b.dataset.retry, ctx.api)).catch(() => null).then(() => {
          S.running = false;
          if (S.plan === plan) { if (plan.bulk) results.forEach(r => S.partial.set(r.id, r)); renderDone(); }
          update();
        }));
      });
    }
    // Final bill per paid order (ESC/POS via the helper; the content script falls back to the print dialog).
    function doPrint(plan, results) {
      S.printed++;
      return Core.finalBills(ctx.api, plan, results, S.store).then(bills => { S.lastBills = bills.length; return bills.length && ctx.printBills ? ctx.printBills(bills) : null; })
        .then(r => { S.lastPrint = r; }, () => { S.lastPrint = null; });
    }
    $('rcptPrint').onclick = () => {
      if (S.step !== 'done' || !S.plan || !S.results) return;
      if (Core.billIds(S.plan, S.results).size) track(doPrint(S.plan, S.results));
    };

    /* ---------- Agent access, in the header ⚙ menu (REQ-MCQ-8, rev 12) ---------- */
    function renderAccess() {
      const t = T();
      $('accOn').checked = S.agentOn;
      $('access').classList.toggle('off', !S.agentOn);
      $('access').classList.toggle('down', S.agentOn && !S.helper.connected);
      $('gear').title = `${t.settings} · ${t.agentAccess} ${S.agentOn ? t.on : t.off}`;
      $('accState').textContent = S.agentOn ? t.on : t.off;
      $('autoOn').checked = S.autoOn; $('autoRow').classList.toggle('off', !S.autoOn); $('autoState').textContent = S.autoOn ? t.on : t.off;
      $('accLog').textContent = t.activity(S.activity.length);
      const rows = S.activity.slice(-30).reverse();
      $('actRows').innerHTML = rows.length ? rows.map(a => `<div class="actrow"><span class="${a.ok ? 'ok' : 'err'}">${a.ok ? '✓' : '✗'}</span> ${esc(new Date(a.at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }))} · ${esc(t.act(a))}</div>`).join('')
        : `<div class="actrow">${esc(t.actNone)}</div>`;
      $('actHint').textContent = S.agentOn && !S.helper.connected ? t.helperDown : t.actHint;
    }
    $('accOn').onchange = () => { S.agentOn = $('accOn').checked; ctx.storage.set({ agentAccess: S.agentOn }); renderAccess(); };
    // Auto sign-in (extension/login.js) on the portal's sign-in page; on unless switched off here.
    $('autoOn').onchange = () => { S.autoOn = $('autoOn').checked; ctx.storage.set({ autoSignIn: S.autoOn }); renderAccess(); };
    // The ⚙ popover: opens on click, closes on a second click, Escape or a click anywhere else.
    const popOpen = () => !$('pop').classList.contains('hide');
    function setPop(open) {
      $('pop').classList.toggle('hide', !open); $('gear').setAttribute('aria-expanded', String(open));
      if (open) renderAccess();
    }
    $('gear').onclick = e => { e.stopPropagation(); setPop(!popOpen()); };
    $('pop').onclick = e => e.stopPropagation();
    $('accLog').onclick = () => $('activity').classList.toggle('hide');
    wrap.addEventListener('click', () => { if (popOpen()) setPop(false); });
    document.addEventListener('click', e => { if (popOpen() && !e.composedPath().includes(host)) setPop(false); }, true);
    wrap.addEventListener('keydown', e => { if (e.key === 'Escape' && popOpen()) { e.stopPropagation(); setPop(false); $('gear').focus(); } });

    function fromStorage(v) {
      if (v.lang === 'hi' || v.lang === 'en') S.lang = v.lang;
      if (typeof v.agentAccess === 'boolean') S.agentOn = v.agentAccess;
      if (typeof v.autoSignIn === 'boolean') S.autoOn = v.autoSignIn;
      if (Array.isArray(v.activity)) S.activity = v.activity;
      if (v.helperState && typeof v.helperState === 'object') S.helper = { connected: !!v.helperState.connected, error: String(v.helperState.error || '') };
    }
    ctx.storage.onChanged && ctx.storage.onChanged(changes => {
      const v = {}; for (const [k, c] of Object.entries(changes)) v[k] = c.newValue;
      const langChanged = 'lang' in v && v.lang !== S.lang;
      fromStorage(v);
      langChanged ? applyLang() : renderAccess();
    });

    const ready = track(Promise.resolve(ctx.storage.get(['lang', 'agentAccess', 'autoSignIn', 'activity', 'helperState'])).then(v => { fromStorage(v || {}); }, () => {}).then(() => {
      applyLang(); show('pick'); setView('list'); renderList();
    }));

    const api = {
      host, open: openPanel, reload: loadOrders, idle, ready, title: () => T().title, onLang: fn => langListeners.push(fn),
      // After an agent applied changes, refresh the list when nobody is mid-way through a change.
      agentChanged() { if (S.step === 'pick' && S.view === 'list') loadOrders(); else S.loadedAt = 0; },
    };
    if (ctx.test) Object.assign(api, { S, $, shadow, picked, listRows, skeletonRows: () => skeletonRows(T()) });
    return api;
  }

  root.MCQPanel = { mount, printNote };
})(typeof globalThis !== 'undefined' ? globalThis : this);
