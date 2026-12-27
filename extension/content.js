/* Content-script entry on www.mycleaners.store: mounts the panel and serves agent commands from the service worker. */
(function () {
  'use strict';
  if (globalThis.__mcqContentLoaded) return;           // injected twice (manifest + scripting on install) -> keep one
  globalThis.__mcqContentLoaded = true;

  // One write sequence at a time across the panel and agent calls in this tab.
  let tail = Promise.resolve();
  const lock = { run(fn) { const p = tail.then(fn, fn); tail = p.catch(() => {}); return p; } };

  // Fallback: the browser print dialog from a throwaway frame, so only the bills are printed.
  // Same 48-column layout as the ESC/POS bill; bold and double-height lines are styled to match.
  const esc = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  function printHtml(bills) {
    const f = document.createElement('iframe');
    f.setAttribute('aria-hidden', 'true');
    f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
    const text = l => {     // bold label ranges as <b>
      let s = '', at = 0;
      for (const [from, to] of (l.lb || []).slice().sort((x, y) => x[0] - y[0])) { s += esc(l.t.slice(at, from)) + '<b>' + esc(l.t.slice(from, to)) + '</b>'; at = to; }
      return s + esc(l.t.slice(at));
    };
    const line = l => `<div class="${[l.b ? 'b' : '', l.h === 0x01 ? 'h' : '', l.h === 0x11 ? 'w' : '', l.a ? 'c' : '', l.f ? 's' : ''].join(' ')}">${text(l) || '&nbsp;'}</div>`;
    const body = bills.map(b => `<section>${MCQCore.billLines(b).map(line).join('')}</section>`).join('');
    f.srcdoc = `<!doctype html><meta charset="utf-8"><title>Bill</title><style>@page{size:80mm auto;margin:2mm}body{margin:0}
      section{font:10.5px/1.3 ui-monospace,Consolas,monospace;white-space:pre;width:48ch;break-after:page}
      .b{font-weight:700}.h{font-size:1.5em}.w{font-size:2em}.c{text-align:center}.s{font-size:.8em}</style>${body}`;
    f.onload = () => { try { f.contentWindow.focus(); f.contentWindow.print(); } finally { setTimeout(() => f.remove(), 60000); } };
    document.documentElement.appendChild(f);
  }
  // Final bills: RAW ESC/POS through the local helper; the browser print dialog when the helper or printer is unavailable.
  async function printBills(bills) {
    if (!bills || !bills.length) return { via: null, error: { code: 'nothing_to_print', message: 'Nothing to print' } };
    let r = null;
    try { r = await chrome.runtime.sendMessage({ type: 'mcq-print', bills }); } catch { r = null; }
    if (r && r.ok) return { via: 'raw', printer: r.printer };
    printHtml(bills);
    return { via: 'html', error: (r && r.error) || { code: 'helper_not_connected', message: 'The local helper is not running' } };
  }

  // Cloth tags: the label printer queue set in the helper (`mcq config --tag-printer`), else the portal's own way:
  // the same 55 x 55 mm page in the browser print dialog, where the label printer is picked.
  function printFrame(html) {
    const f = document.createElement('iframe');
    f.setAttribute('aria-hidden', 'true');
    f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
    f.srcdoc = html;
    f.onload = () => { try { f.contentWindow.focus(); f.contentWindow.print(); } finally { setTimeout(() => f.remove(), 60000); } };
    document.documentElement.appendChild(f);
  }
  async function printTags(tags) {
    if (!tags || !tags.length) return { via: null, error: { code: 'nothing_to_print', message: 'Nothing to print' } };
    let r = null;
    try { r = await chrome.runtime.sendMessage({ type: 'mcq-print-tags', tags }); } catch { r = null; }
    if (r && r.ok) return { via: 'queue', printer: r.printer };
    printFrame(MCQTags.tagDocHtml(tags));
    const quiet = r && r.error && r.error.code === 'tag_printer_not_configured';   // the usual case: no queue set
    return { via: 'html', ...(quiet ? {} : { error: (r && r.error) || { code: 'helper_not_connected', message: 'The local helper is not running' } }) };
  }

  const storage = {
    get: keys => chrome.storage.local.get(keys),
    set: v => chrome.storage.local.set(v),
    onChanged: fn => chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local') fn(ch); }),
  };
  const api = MCQApi.create();
  // Print bill / Print tag without any change (tool page cards, bulk bar, order page bar): reads only.
  let store = null;
  const storeInfo = async () => store || (store = await api.me().catch(() => ({ storeName: '', storeCode: '' })));
  const printOnly = async (kind, ids) => MCQTags.printOnly({ api, printBills, printTags, store: await storeInfo() }, kind, ids);
  const panel = MCQPanel.mount({ api, lock, storage, printBills, printOnly, place: true });
  // The tool is a page of the portal: sidebar item + main area, default on the dashboard (rev 9).
  MCQPortal.install({ host: panel.host, open: panel.open, title: panel.title, onLang: panel.onLang });
  // The quick bar on the portal's own order page (/store/orders/:id); same lock as the panel and agent calls.
  MCQOrderBar.install({ api, lock, storage, printOnly, onChanged: () => panel.agentChanged() });
  const agentCtx = { api, lock, printBills, printTags, onChanged: () => panel.agentChanged() };
  // Auto sign-in on the portal's sign-in page (extension/login.js); the top page only, never in frames.
  // trusted: real clicks sent by the background page (chrome.debugger), so Chrome releases the login it filled in.
  const trusted = {
    click: (x, y) => chrome.runtime.sendMessage({ type: 'mcq-signin-click', x, y }).catch(() => ({ ok: false })),
    done: () => chrome.runtime.sendMessage({ type: 'mcq-signin-done' }).catch(() => ({ ok: false })),
  };
  if (window.top === window) MCQLogin.install({ doc: document, win: window, storage, credentials: navigator.credentials, trusted, texts: MCQI18N }).catch(() => {});

  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (sender.id !== chrome.runtime.id || !msg || typeof msg !== 'object') return false;
    if (msg.type === 'mcq-ping') { reply({ ok: true, url: location.origin }); return false; }
    if (msg.type === 'mcq-agent') { MCQAgent.run(agentCtx, msg.cmd, msg.args).then(reply); return true; }
    return false;
  });
  // Wake the service worker so it (re)connects the local helper while a portal tab is open.
  try { chrome.runtime.sendMessage({ type: 'mcq-hello' }).catch(() => {}); } catch { /* extension reloaded */ }
})();
