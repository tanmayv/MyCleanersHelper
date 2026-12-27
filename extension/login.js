/* Auto sign-in on the portal's sign-in page (/), with the password saved in Chrome.
 *
 * - The extension never stores, logs or sends a credential anywhere. Values only pass through the portal's own form,
 *   which sends them to the portal's own login request. mcq never sees them.
 * - A banner counts down 3 s with Cancel; typing or clicking in the form also cancels.
 * - A: Chrome's own auto sign-in (navigator.credentials.get, mediation "silent") hands over the saved login.
 *   C: else the background page sends a real click (chrome.debugger) so Chrome releases the login it filled in, then
 *      presses the portal's Sign in button; the values are never read, only checked for "filled".
 *   B: if that is not possible, the banner asks for one click; after that click Chrome releases the filled values.
 * - One try: a lock is stored before the form is submitted and kept on failure; it is cleared by a successful
 *   sign-in (any /store page) or by a tab opened by `mcq open` (#mcq-open). No retry loop, so no lockout.
 * - The "Auto sign-in" switch in the panel's ⚙ menu (storage key autoSignIn, default on) turns it off. */
(function (root) {
  'use strict';
  const DELAY_MS = 3000, RESULT_MS = 15000, FIND_MS = 10000, LOCK = 'autoSignInLock', OPEN_HASH = '#mcq-open';

  function findForm(doc) {
    const pw = doc.querySelector('input[autocomplete="current-password"]');
    const form = pw && pw.closest('form');
    const user = form && form.querySelector('input[autocomplete="username"]');
    return user ? { form, user, pw } : null;
  }
  // React keeps its own copy of an input's value: set it through the native setter, then fire input.
  function setValue(input, v) {
    const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value').set;
    set.call(input, v);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
  const signedInPath = p => p === '/store' || p.startsWith('/store/');

  const CSS = `:host{all:initial}.b{position:fixed;left:50%;top:16px;transform:translateX(-50%);z-index:2147483647;display:flex;gap:10px;align-items:center;
    max-width:calc(100vw - 32px);padding:10px 14px;border-radius:10px;background:#0f172a;color:#f8fafc;font:14px/1.35 system-ui,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.25)}
    .b.err{background:#7f1d1d}button{font:inherit;border:0;border-radius:6px;padding:5px 10px;cursor:pointer;background:#e2e8f0;color:#0f172a}
    button.go{background:#16a34a;color:#fff}.hide{display:none}`;

  /* ctx: { doc, win, storage, credentials, trusted?: { click(x, y) -> {ok}, done() }, texts: I18N, delayMs?, resultMs?, findMs?, fillMs?, onState?(state, detail) }
   * Returns a promise for the final state (tests): off | not_login | locked | cancelled | signed_in | failed | no_fill | timeout. */
  async function install(ctx) {
    const doc = ctx.doc, win = ctx.win, delay = ctx.delayMs ?? DELAY_MS, resultMs = ctx.resultMs ?? RESULT_MS;
    const state = (s, d) => { if (ctx.onState) ctx.onState(s, d); return s; };
    const v = (await ctx.storage.get(['autoSignIn', LOCK, 'lang'])) || {};
    const t = () => ctx.texts[v.lang === 'hi' ? 'hi' : 'en'];
    if (signedInPath(win.location.pathname)) { if (v[LOCK]) await ctx.storage.set({ [LOCK]: null }); return state('not_login'); }
    if (v.autoSignIn === false) return state('off');
    if (win.location.hash === OPEN_HASH) {          // a fresh tab from `mcq open`: a new try is allowed
      win.history.replaceState(null, '', win.location.pathname + win.location.search);
      if (v[LOCK]) { v[LOCK] = null; await ctx.storage.set({ [LOCK]: null }); }
    }
    if (win.location.pathname !== '/') return state('not_login');
    const f = await waitFor(() => findForm(doc), ctx.findMs ?? FIND_MS);
    if (!f) return state('not_login');

    // Banner in its own shadow root, so the portal's styles and ours never mix.
    const host = doc.createElement('mcq-signin'), sh = host.attachShadow({ mode: 'open' });
    sh.innerHTML = `<style>${CSS}</style><div class="b" role="status" aria-live="polite"><span id="m"></span><button class="go hide" id="go"></button><button id="x"></button></div>`;
    doc.documentElement.appendChild(host);
    const $ = id => sh.getElementById(id);
    const show = (msg, { go = null, cancel = true, err = false } = {}) => {
      $('m').textContent = msg; $('go').textContent = go || ''; $('go').classList.toggle('hide', !go);
      $('x').textContent = t().signInCancel; $('x').classList.toggle('hide', !cancel); sh.querySelector('.b').classList.toggle('err', err);
    };
    const close = () => host.remove();
    const note = (msg, err) => { show(msg, { cancel: false, err }); $('x').textContent = '×'; $('x').classList.remove('hide'); $('x').onclick = close; };

    // Signed in by hand later (the portal moves to /store without a page load): drop the banner and the pause.
    let watching = false;
    const watchSignedIn = () => {
      if (watching) return; watching = true;
      waitFor(() => signedInPath(win.location.pathname), ctx.watchMs ?? 30 * 60 * 1000).then(ok => {
        if (!ok) return; close(); ctx.storage.set({ [LOCK]: null }); if (ctx.onState) ctx.onState('signed_in_by_hand');
      });
    };
    if (v[LOCK]) { note(t().signInLocked, true); watchSignedIn(); return state('locked'); }

    return new Promise(resolve => {
      let done = false, timer = null;
      const finish = s => { if (done) return; done = true; clearTimeout(timer); stopWatch(); resolve(state(s)); };
      // The user takes over: typing, clicking or focusing a field in the form.
      const takeOver = e => { if (e.isTrusted && !submitting) { close(); finish('cancelled'); } };
      const evs = ['keydown', 'pointerdown', 'input'];
      evs.forEach(n => f.form.addEventListener(n, takeOver, true));
      const stopWatch = () => evs.forEach(n => f.form.removeEventListener(n, takeOver, true));
      let submitting = false;
      $('x').onclick = () => { close(); finish('cancelled'); };

      // Wait for the portal's answer: a /store page (or the form going away) is success, a new alert is failure.
      async function result(alertsBefore) {
        const r = await waitFor(() => {
          if (signedInPath(win.location.pathname) || !f.form.isConnected) return { ok: true };
          const a = [...doc.querySelectorAll('[role="alert"]')].find(x => !alertsBefore.has(x) && x.textContent.trim());
          return a ? { ok: false, msg: a.textContent.trim() } : null;
        }, resultMs);
        if (r && r.ok) { await ctx.storage.set({ [LOCK]: null }); close(); return finish('signed_in'); }
        note(r ? t().signInFailed(r.msg.slice(0, 160)) : t().signInNoAnswer, true);
        watchSignedIn();
        finish(r ? 'failed' : 'timeout');
      }

      async function submit(user, pass) {
        submitting = true; stopWatch();
        await ctx.storage.set({ [LOCK]: { at: Date.now() } });          // before submitting: a reload never retries
        setValue(f.user, user); setValue(f.pw, pass);
        user = pass = null;                                              // nothing kept
        show(t().signInBusy, { cancel: false });
        const alertsBefore = new Set(doc.querySelectorAll('[role="alert"]'));
        f.form.requestSubmit();
        return result(alertsBefore);
      }

      /* C: a real click (sent by the background page through chrome.debugger) makes Chrome release the login it filled
       * in; a second one presses the portal's own Sign in button. The values are never read here: only "filled or not".
       * Returns false (nothing submitted) so B can take over. */
      async function trustedSignIn() {
        const T = ctx.trusted, btn = f.form.querySelector('button[type="submit"]');
        // Why C did not sign in (no values, only a reason), for `mcq` diagnostics and support.
        const why = async reason => { await ctx.storage.set({ autoSignInLast: { at: Date.now(), path: 'C', reason, vis: doc.visibilityState } }); return false; };
        if (!T) return false;
        if (!btn) return why('no_button');
        const mid = el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; };
        const filled = () => !!(f.user.value && f.pw.value);
        try {
          stopWatch();
          show(t().signInBusy, { cancel: false });
          if (!filled()) {
            const p = mid($('m'));                                         // the banner's own text: clicking it does nothing
            const r = await T.click(p.x, p.y);
            if (!r || !r.ok) return why('click_' + (r && r.code || 'no_answer') + (r && r.message ? ': ' + r.message : ''));
            if (!(await waitFor(filled, ctx.fillMs ?? 2000))) return why('no_fill');
          }
          if (done) return true;
          submitting = true;
          await ctx.storage.set({ [LOCK]: { at: Date.now() } });          // before submitting: a reload never retries
          const alertsBefore = new Set(doc.querySelectorAll('[role="alert"]'));
          const p = mid(btn), r = await T.click(p.x, p.y);
          if (!r || !r.ok) { submitting = false; await ctx.storage.set({ [LOCK]: null }); return why('submit_click_' + (r && r.code || 'no_answer')); }
          await ctx.storage.set({ autoSignInLast: { at: Date.now(), path: 'C', reason: 'submitted', vis: doc.visibilityState } });
          await result(alertsBefore);
          return true;
        } finally { try { await T.done(); } catch { /* service worker restarted: it detaches by itself */ } }
      }

      async function tryNow() {
        if (done) return;
        let cred = null;
        try { cred = await ctx.credentials.get({ password: true, mediation: 'silent' }); } catch { cred = null; }
        if (done) return;
        if (cred && cred.type === 'password' && cred.id && cred.password) return submit(cred.id, cred.password);
        if (await trustedSignIn()) return;
        if (done) return;
        // B: one click from a person lets Chrome hand the filled values to the page.
        stopWatch();
        show(t().signInClick, { go: t().signInGo });
        watchSignedIn();
        $('go').onclick = e => {
          if (!e.isTrusted) return;
          const u = f.user.value, p = f.pw.value;
          if (u && p) return submit(u, p);
          note(t().signInNoFill, true); finish('no_fill');
        };
      }
      show(t().signInSoon(Math.round(delay / 1000)));
      timer = setTimeout(tryNow, delay);
    });
  }

  function waitFor(fn, ms) {
    return new Promise(resolve => {
      const t0 = Date.now();
      (function poll() { const r = fn(); if (r) return resolve(r); if (Date.now() - t0 >= ms) return resolve(null); setTimeout(poll, 200); })();
    });
  }

  root.MCQLogin = { install, findForm, setValue, LOCK, OPEN_HASH, DELAY_MS };
})(typeof globalThis !== 'undefined' ? globalThis : this);
