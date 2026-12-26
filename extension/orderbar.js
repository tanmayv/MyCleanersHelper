/* Quick bar on the portal's own order page (/store/orders/:id), mock v6: the same quick update as the tool page for
 * this one order (Ready for pickup / Delivered, collect 0..balance, Unpaid / Cash / UPI, Apply then "Yes, apply"),
 * plus Print bill and Print tag, which never change anything.
 *
 * Writes use the tool page's rules, through the same code: Core.buildPlan freezes what was confirmed, Core.executePlan
 * re-reads the order before every status step and before paying, changes the status first, then records one payment
 * with an Idempotency-Key, and only if the balance is still what was confirmed. One write at a time (ctx.lock).
 *
 * The portal is a React app: we add one host element at the top of <main> and never move or remove its nodes. While
 * our tool page is shown, portal.js hides every other child of <main>, this bar included.
 * install({ api, lock, storage, printOnly, onChanged, win, test }) -> { sync, state() } */
(function (root) {
  'use strict';
  const Core = root.MCQCore, I18N = root.MCQI18N;
  const PATH = /^\/store\/orders\/([A-Za-z0-9-]{8,64})\/?$/;
  const PAYS = ['unpaid', 'cash', 'upi'];
  const HOST_ID = 'mcq-order-bar';
  const ICON = '<svg class="ticon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 2 4 14h7l-1 8 9-12h-7l1-8z"/></svg>';
  const TEMPLATE = `
<div class="qbar skel" id="qbar" role="region" aria-busy="true">
  <div class="qt">${ICON}<span data-t="qbTitle"></span><span class="hint" id="opInfo"></span></div>
  <span class="mini tgt" id="opTo" role="group"><button type="button" data-to="ready"></button><button type="button" data-to="deliv"></button></span>
  <span class="ocollect"><span data-t="collect"></span> <input type="number" id="opAmt" class="amt" min="0" step="0.01" inputmode="decimal"></span>
  <span class="mini pay" id="opM" role="group">${PAYS.map(p => `<button type="button" data-pay="${p}"></button>`).join('')}</span>
  <div class="qact"><button type="button" class="btn" id="opBill"></button><button type="button" class="btn" id="opTag"></button><button type="button" class="btn primary" id="opApply"></button></div>
  <div class="qmsg" id="opMsg" aria-live="polite"></div>
</div>
<div class="toast" id="toast" role="status" aria-live="polite"></div>`;
  const esc = v => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const inRupees = p => (p / 100).toFixed(2).replace(/\.00$/, '');

  function install({ api, lock, storage, printOnly, onChanged, win = root, test = false }) {
    const doc = win.document;
    const host = doc.createElement('div');
    host.id = HOST_ID;
    const shadow = host.attachShadow({ mode: test ? 'open' : 'closed' });
    try { const sheet = new win.CSSStyleSheet(); sheet.replaceSync(root.MCQPanelCSS); shadow.adoptedStyleSheets = [sheet]; }
    catch { const st = doc.createElement('style'); st.textContent = root.MCQPanelCSS; shadow.appendChild(st); }
    const wrap = doc.createElement('div');
    wrap.className = 'root';
    wrap.innerHTML = TEMPLATE;
    shadow.appendChild(wrap);
    const $ = id => shadow.getElementById(id);

    // S.op = what the bar will do: { to: 'ready'|'deliv'|null, amt: paise, pay: 'unpaid'|'cash'|'upi' }.
    const S = { lang: 'en', id: null, order: null, load: 'idle', loadErr: '', op: null, confirming: false, running: false,
      msg: null, plan: null, results: null, printing: null, seq: 0, writes: 0 };
    const T = () => I18N[S.lang];

    let busy = 0; const waiters = [];
    const track = p => { busy++; return Promise.resolve(p).finally(() => { busy--; if (!busy) waiters.splice(0).forEach(f => f()); }); };
    const idle = () => (busy ? new Promise(r => waiters.push(r)) : Promise.resolve());

    /* ---------- Where we are ---------- */
    const orderId = () => { const m = PATH.exec(win.location.pathname); return m ? m[1] : null; };
    function sync() {
      const id = orderId(), main = doc.querySelector('main');
      if (!id || !main) { if (host.isConnected) host.remove(); if (!id) S.id = null; return; }
      // At the top of <main>, after our tool page host if it is there (portal.js keeps that one first).
      const first = [...main.children].find(c => c !== host && c.id !== 'mcq-quick-root') || null;
      if (host.parentNode !== main || host.nextElementSibling !== first) main.insertBefore(host, first);
      if (id !== S.id) { S.id = id; load(true); }
    }

    /* ---------- Reading the order ---------- */
    function load(reset) {
      const seq = ++S.seq;
      S.load = 'loading'; if (reset) { S.order = null; S.msg = null; S.plan = null; S.results = null; S.confirming = false; }
      render();
      return track(api.getOrder(S.id).then(o => {
        if (seq !== S.seq) return;
        S.order = o; S.load = 'ok';
        if (reset || !S.op) S.op = Core.isOpen(o) ? Core.defaults(o) : { to: null, amt: 0, pay: 'unpaid' };
        render();
      }, e => { if (seq !== S.seq) return; S.load = 'error'; S.loadErr = (e && e.message) || String(e); render(); }));
    }

    /* ---------- What Apply would do ---------- */
    const open = () => !!(S.order && Core.isOpen(S.order));
    const changesStatus = () => open() && S.op.to && Core.TARGETS[S.op.to] !== S.order.status;
    function summary() {
      if (!open()) return '';
      const t = T(), parts = [];
      if (changesStatus()) parts.push(t.to[S.op.to]);
      if (S.op.amt > 0) parts.push(t.chCollect(Core.rs(S.op.amt)).replace(/<\/?b>/g, '') + ' · ' + t.method[S.op.pay]);
      return parts.join(' · ');
    }
    // Any edit drops a pending confirmation (the user confirms exactly what is shown).
    function edit(fn) { if (S.running || !open()) return; fn(); S.confirming = false; S.msg = null; render(); }
    function setPay(next, typing) { Object.assign(S.op, next); if (!typing) $('opAmt').value = inRupees(S.op.amt); }

    /* ---------- Render ---------- */
    function render() {
      const t = T(), o = S.order, ok = S.load === 'ok' && o, live = ok && open();
      wrap.setAttribute('lang', S.lang);
      shadow.querySelectorAll('[data-t]').forEach(el => { el.textContent = t[el.dataset.t]; });
      $('qbar').classList.toggle('skel', !ok && S.load !== 'error');
      $('qbar').setAttribute('aria-busy', String(S.load === 'loading' || S.running));
      $('qbar').setAttribute('aria-label', t.qbTitle);
      $('opInfo').textContent = ok ? t.opInfo(t.st[o.status] || o.status, Core.rs(o.balPaise)) + ' · ' + o.name : S.load === 'error' ? t.opLoadErr(S.loadErr) : t.opLoading;
      $('opTo').querySelectorAll('button').forEach(b => {
        const allowed = live && Core.canTarget(o, b.dataset.to);
        b.textContent = t.to[b.dataset.to]; b.classList.toggle('on', !!live && S.op.to === b.dataset.to);
        b.disabled = !allowed || S.running; b.title = live && !allowed ? t.notAllowed : '';
      });
      const amt = $('opAmt');
      if (live) { amt.max = inRupees(o.balPaise); if (doc.activeElement !== host || shadow.activeElement !== amt) amt.value = inRupees(S.op.amt); }
      else amt.value = '0';
      amt.disabled = !live || !o.balPaise || S.running; amt.readOnly = !live || S.op.pay === 'unpaid';
      $('opM').setAttribute('aria-label', t.payMethod);
      $('opM').querySelectorAll('button').forEach(b => {
        b.textContent = t.pay[b.dataset.pay]; b.classList.toggle('on', !!live && S.op.pay === b.dataset.pay);
        b.disabled = !live || !o.balPaise || S.running;
      });
      const canPrint = typeof printOnly === 'function';
      [['opBill', t.printBill, 'bill'], ['opTag', t.printTag, 'tag']].forEach(([id, txt, kind]) => {
        const b = $(id); b.classList.toggle('hide', !canPrint); b.disabled = !ok || !!S.printing; b.textContent = S.printing === kind ? t.printing : txt;
      });
      const s = summary(), ap = $('opApply');
      ap.classList.toggle('hide', !!ok && !open());
      ap.disabled = !s || S.running;
      ap.textContent = S.running ? t.applying : !s ? t.opNothing : S.confirming ? t.opConfirm : t.opApply;
      renderMsg(s);
    }
    function renderMsg(s) {
      const t = T(), el = $('opMsg');
      if (S.order && S.load === 'ok' && !open() && !S.msg) { el.textContent = t.opClosed(t.st[S.order.status] || S.order.status); return; }
      if (S.confirming) { el.textContent = t.opAsk(s); return; }
      if (!S.msg) { el.textContent = ''; return; }
      const m = S.msg;
      if (m.kind === 'done') {
        el.innerHTML = `<span class="ok">${esc(t.opDone(m.summary))}</span> · <button type="button" class="linkbtn" id="opReload">${esc(t.opReload)}</button>`;
        $('opReload').onclick = () => win.location.reload();
      } else if (m.kind === 'fail') {
        const r = m.result;
        const why = r.status === 'error' ? t.failStatus(r.statusErr) : t.failPay(r.status === 'ok' && m.item.toStatus ? t.to[m.item.to] : '', r.payErr);
        el.innerHTML = `<span class="err">✗ ${esc(t.opFailed)}</span>: ${esc(why)}` + (r.pay === 'error' && !r.balanceChanged ? ` <button type="button" class="btn sm" id="opRetry">${esc(t.retry)}</button>` : '');
        const rb = $('opRetry'); if (rb) rb.onclick = retry;
      }
    }

    /* ---------- Controls ---------- */
    $('opTo').querySelectorAll('button').forEach(b => b.onclick = () => edit(() => {
      if (!Core.canTarget(S.order, b.dataset.to)) return;
      S.op.to = b.dataset.to;
      // Delivered defaults to collecting the full balance by UPI (as on the tool page).
      if (S.op.to === 'deliv' && S.op.pay === 'unpaid' && S.order.balPaise > 0) setPay(Core.syncPay(S.order, { pay: 'upi', amt: 0 }, 'pay'));
    }));
    $('opM').querySelectorAll('button').forEach(b => b.onclick = () => edit(() => setPay(Core.syncPay(S.order, { pay: b.dataset.pay, amt: S.op.amt }, 'pay'))));
    $('opAmt').oninput = () => {
      if (S.running || !open()) return;
      if ($('opAmt').value.trim() === '') { S.op.amt = 0; S.confirming = false; S.msg = null; render(); return; }   // mid-edit
      setPay(Core.syncPay(S.order, { pay: S.op.pay, amt: Core.clampPaise($('opAmt').value, S.order.balPaise) }, 'amt'), true);
      S.confirming = false; S.msg = null; render();
    };
    $('opAmt').onchange = () => edit(() => setPay(Core.syncPay(S.order, { pay: S.op.pay, amt: Core.clampPaise($('opAmt').value, S.order.balPaise) }, 'amt')));

    // Apply -> "Confirm: ..." -> Yes, apply. A double click never skips the confirmation.
    $('opApply').onclick = e => {
      const s = summary();
      if (!s || S.running) return;
      if (!S.confirming) { if (e && e.detail > 1) return; S.confirming = true; S.msg = null; render(); return; }
      if (e && e.detail > 1) return;
      let plan;
      try {
        const o = S.order;
        plan = Core.buildPlan({ customer: { custId: o.custId, name: o.name, phone: o.phone },
          items: [{ order: o, to: S.op.to, amt: S.op.amt, method: S.op.amt > 0 ? S.op.pay : null }], print: false, source: 'orderbar' });
      } catch (err) { S.confirming = false; S.msg = { kind: 'fail', item: {}, result: { status: 'error', statusErr: err.message, pay: 'none' } }; render(); return; }
      S.confirming = false; S.running = true; S.plan = plan; S.writes++; render();
      track(lock.run(() => Core.executePlan(plan, api)).then(r => r, err => plan.items.map(i => ({ id: i.id, code: i.code, status: i.toStatus ? 'error' : 'none',
        statusErr: String((err && err.message) || err), pay: i.amountPaise ? 'skipped' : 'none', payErr: '', paidPaise: 0 })))
        .then(results => finish(plan, results, s)));
    };
    function finish(plan, results, s) {
      S.running = false; S.results = results;
      const r = results[0], item = plan.items[0];
      S.msg = r.status === 'error' || r.pay === 'error' || r.pay === 'skipped' ? { kind: 'fail', item, result: r } : { kind: 'done', summary: s };
      if (onChanged) { try { onChanged(); } catch { /* tool page refresh */ } }
      return load(false).then(() => { if (S.order) S.op = Core.isOpen(S.order) ? Core.defaults(S.order) : { to: null, amt: 0, pay: 'unpaid' }; render(); });
    }
    function retry() {
      if (S.running || !S.plan || !S.results) return;
      S.running = true; render();
      const plan = S.plan, results = S.results;
      track(lock.run(() => Core.retryPayment(plan, results, plan.items[0].code, api)).catch(() => null).then(() => finish(plan, results, S.msg && S.msg.summary || summaryOf(plan))));
    }
    const summaryOf = plan => { const t = T(), i = plan.items[0]; return [i.toStatus ? t.to[i.to] : '', i.amountPaise ? Core.rs(i.amountPaise) + ' · ' + t.method[i.method] : ''].filter(Boolean).join(' · '); };

    /* ---------- Print only: never changes status or payment ---------- */
    let toastTimer = null;
    function toast(note) {
      const el = $('toast');
      el.textContent = note.text; el.classList.toggle('err', !!note.err); el.classList.add('on');
      clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('on'), note.err ? 6000 : 3500);
    }
    function print(kind) {
      if (!printOnly || !S.order || S.printing) return;
      S.printing = kind; render();
      track(Promise.resolve().then(() => printOnly(kind, [S.order.id])).then(r => r, e => ({ via: null, error: { message: (e && e.message) || String(e) }, failed: [] }))
        .then(r => { S.printing = null; S.lastPrint = { kind, r }; toast(root.MCQPanel.printNote(T(), kind, r)); render(); }));
    }
    $('opBill').onclick = () => print('bill');
    $('opTag').onclick = () => print('tag');

    /* ---------- Language (shared with the tool page) ---------- */
    if (storage) {
      Promise.resolve(storage.get(['lang'])).then(v => { if (v && (v.lang === 'en' || v.lang === 'hi')) { S.lang = v.lang; render(); } }, () => {});
      if (storage.onChanged) storage.onChanged(ch => { if (ch.lang && (ch.lang.newValue === 'en' || ch.lang.newValue === 'hi') && ch.lang.newValue !== S.lang) { S.lang = ch.lang.newValue; render(); } });
    }

    // React re-renders <main> on navigation: put the bar back when it disappears; follow SPA navigation.
    let queued = false;
    const later = () => { if (queued) return; queued = true; win.requestAnimationFrame(() => { queued = false; sync(); }); };
    new win.MutationObserver(later).observe(doc.body, { childList: true, subtree: true });
    win.addEventListener('popstate', later);
    let lastPath = win.location.pathname;
    win.setInterval(() => { if (win.location.pathname !== lastPath) { lastPath = win.location.pathname; sync(); } }, 400);
    render(); sync();

    const out = { host, sync, idle, state: () => S };
    if (test) Object.assign(out, { S, $, shadow, summary });
    return out;
  }

  root.MCQOrderBar = { install, PATH };
})(typeof globalThis !== 'undefined' ? globalThis : this);
