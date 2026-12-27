/* Service worker: bridges the local helper (native messaging) to a portal tab, enforces the agent-access switch
 * and keeps the activity log (REQ-MCQ-8). Holds no portal data beyond the in-flight call. */
'use strict';
importScripts('core.js', 'tags.js', 'api.js', 'orders.js', 'lists.js', 'agent.js');
const HOST = 'com.mycleaners.quick';
const ORIGIN = 'https://www.mycleaners.store';
const PORTAL = 'https://www.mycleaners.store/*';
const MAX_ACTIVITY = 50;
// create-orders checks up to 200 rows against the portal and may create them one by one. A filtered list may read
// up to 50 portal pages per status (extension/lists.js MAX_SCAN).
const CALL_TIMEOUT_MS = { apply: 120000, cancel: 120000, rebill: 120000, 'create-orders': 600000, 'orders-list': 120000, 'customers-list': 120000, 'leads-list': 120000, default: 30000 };

let port = null;

async function setHelper(connected, error) { await chrome.storage.local.set({ helperState: { connected, error: error || '', at: Date.now() } }); }
async function agentOn() { const { agentAccess } = await chrome.storage.local.get('agentAccess'); return agentAccess !== false; }

function connect() {
  if (port) return;
  try { port = chrome.runtime.connectNative(HOST); } catch (e) { port = null; setHelper(false, String(e && e.message || e)); return; }
  port.onMessage.addListener(onHostMessage);
  port.onDisconnect.addListener(() => {
    const err = chrome.runtime.lastError && chrome.runtime.lastError.message;
    port = null;
    for (const [, p] of prints) p.resolve({ ok: false, error: { code: 'helper_not_connected', message: 'The local helper stopped' } });
    prints.clear();
    setHelper(false, err || 'Helper stopped');
  });
}

// Final bills go to the helper, which prints them RAW (ESC/POS) on the configured receipt printer.
// Resolves { ok, printer } or { ok:false, error }; the caller falls back to the browser print dialog.
const prints = new Map();
const PRINT_TIMEOUT_MS = 30000;
// msg: { type: 'print', bills } or { type: 'print-tags', tags } (cloth tags on the label printer queue, if one is set).
function toHelper(msg) {
  connect();
  if (!port) return Promise.resolve({ ok: false, error: { code: 'helper_not_connected', message: 'The local helper is not running' } });
  const id = crypto.randomUUID();
  return new Promise(resolve => {
    const timer = setTimeout(() => { prints.delete(id); resolve({ ok: false, error: { code: 'print_timeout', message: 'The helper did not answer in time' } }); }, PRINT_TIMEOUT_MS);
    prints.set(id, { resolve: r => { clearTimeout(timer); resolve(r); } });
    try { port.postMessage({ ...msg, id }); } catch (e) { prints.get(id).resolve({ ok: false, error: { code: 'helper_not_connected', message: String(e && e.message || e) } }); prints.delete(id); }
  });
}
const printViaHelper = bills => toHelper({ type: 'print', bills });
const tagsViaHelper = tags => toHelper({ type: 'print-tags', tags });

// The activity log keeps a small structured entry; the panel words it (MCQI18N act), never as command text.
async function log(cmd, args, res) {
  const { activity = [] } = await chrome.storage.local.get('activity');
  activity.push(MCQAgent.activityEntry(cmd, args, res, Date.now()));
  await chrome.storage.local.set({ activity: activity.slice(-MAX_ACTIVITY) });
}

// A portal tab whose content script answers; inject into tabs opened before the extension was installed.
async function portalTab() {
  const tabs = await chrome.tabs.query({ url: PORTAL });
  tabs.sort((a, b) => (b.active - a.active) || ((b.lastAccessed || 0) - (a.lastAccessed || 0)));
  for (const t of tabs) {
    if (await ping(t.id)) return t;
    try {
      // The manifest's own content-script list, so the two can never drift apart.
      await chrome.scripting.executeScript({ target: { tabId: t.id }, files: chrome.runtime.getManifest().content_scripts[0].js });
      if (await ping(t.id)) return t;
    } catch { /* tab not ready / discarded */ }
  }
  return null;
}
async function ping(tabId) {
  try { const r = await chrome.tabs.sendMessage(tabId, { type: 'mcq-ping' }); return !!(r && r.ok); } catch { return false; }
}
function withTimeout(p, ms) { return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('The portal tab did not answer in time'), { code: 'timeout' })), ms))]); }

// Without an open portal tab the worker calls the portal itself (host permission, the user's own session cookie);
// bills print RAW through the helper only (the browser print dialog needs a tab). With a tab, calls go through it so
// they share the panel's one-write-at-a-time lock.
let swTail = Promise.resolve();
const swCtx = {
  api: MCQApi.create(null, ORIGIN),
  lock: { run(fn) { const p = swTail.then(fn, fn); swTail = p.catch(() => {}); return p; } },
  printBills: async bills => { const r = await printViaHelper(bills); return r.ok ? { via: 'raw', printer: r.printer } : { via: null, error: r.error }; },
  printTags: async tags => { const r = await tagsViaHelper(tags); return r.ok ? { via: 'queue', printer: r.printer } : { via: null, error: r.error }; },
};

async function handleCall(cmd, args) {
  if (cmd === 'ping') return { ok: true, data: { extension: chrome.runtime.getManifest().version } };
  const tab = await portalTab();
  const res = tab
    ? await withTimeout(chrome.tabs.sendMessage(tab.id, { type: 'mcq-agent', cmd, args }), CALL_TIMEOUT_MS[cmd] || CALL_TIMEOUT_MS.default)
    : await withTimeout(MCQAgent.run(swCtx, cmd, args), CALL_TIMEOUT_MS[cmd] || CALL_TIMEOUT_MS.default);
  if (!res || typeof res.ok !== 'boolean') return { ok: false, error: { code: 'no_answer', message: 'The portal tab did not answer' } };
  if (res.ok && res.data && typeof res.data === 'object' && !Array.isArray(res.data)) res.data.via = tab ? 'portal_tab' : 'service_worker';
  if (!res.ok && res.error && res.error.code === 'signed_out' && cmd === 'status') return { ok: true, data: { signedIn: false, extension: chrome.runtime.getManifest().version, agentAccess: true } };
  if (cmd === 'status' && res.ok) res.data = { ...res.data, extension: chrome.runtime.getManifest().version, agentAccess: true };
  return res;
}

async function onHostMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'hello') { setHelper(true, ''); return; }
  if (msg.type === 'printed' && typeof msg.id === 'string') {
    const p = prints.get(msg.id); prints.delete(msg.id);
    if (p) p.resolve(msg.ok ? { ok: true, printer: String(msg.printer || '') } : { ok: false, error: msg.error || { code: 'print_failed', message: 'Print failed' } });
    return;
  }
  if (msg.type !== 'call' || typeof msg.id !== 'string' || typeof msg.cmd !== 'string') return;
  const args = msg.args && typeof msg.args === 'object' ? msg.args : {};
  let res;
  if (!(await agentOn())) res = { ok: false, error: { code: 'agent_access_off', message: 'Agent access is turned off in the Quick deliver & pay panel' } };
  else {
    try { res = await handleCall(msg.cmd, args); }
    catch (e) { res = { ok: false, error: { code: e && e.code || 'error', message: String(e && e.message || e).slice(0, 300) } }; }
  }
  try { if (port) port.postMessage({ type: 'reply', id: msg.id, ...res }); } catch { /* helper went away */ }
  if (msg.cmd !== 'ping') log(msg.cmd, args, res).catch(() => {});
}

/* Auto sign-in (extension/login.js): Chrome hands its saved password to the page only after a real click. A click sent
 * through chrome.debugger counts as one, so the sign-in page asks for one here. Only for the top frame of a portal tab
 * that is on the sign-in page (/), only mouse clicks at the given point, and the debugger is detached when the page is
 * done (or after AUTO_DETACH_MS at the latest). Nothing is read from the page here. */
const SIGNIN_URL = /^https:\/\/www\.mycleaners\.store\/(?:[?#].*)?$/, AUTO_DETACH_MS = 8000, ATTACH_TRIES = 12;
const attached = new Map();   // tabId -> detach timer
async function detachTab(tabId) {
  clearTimeout(attached.get(tabId)); if (!attached.delete(tabId)) return;
  try { await chrome.debugger.detach({ tabId }); } catch { /* already gone */ }
}
async function signInClick(sender, x, y) {
  const tabId = sender.tab && sender.tab.id;
  if (typeof tabId !== 'number' || sender.frameId !== 0 || !SIGNIN_URL.test(sender.url || '')) return { ok: false, code: 'not_signin_page' };
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > 10000 || y > 10000) return { ok: false, code: 'bad_point' };
  try {
    if (!attached.has(tabId)) {
      // Chrome refuses while the page holds another extension's frame (e.g. a password manager's pop-up while the
      // sign-in page loads); such frames come and go, so try again for a few seconds.
      for (let i = 0; ; i++) {
        try { await chrome.debugger.attach({ tabId }, '1.3'); break; }
        catch (e) { if (i >= ATTACH_TRIES - 1 || !/different extension/i.test(String(e && e.message))) throw e; await new Promise(r => setTimeout(r, 500)); }
      }
      attached.set(tabId, null);
      // Input only reaches a page Chrome is painting: make it the tab in front of its window (the window itself is not
      // raised) and let it behave as focused even if another app is in front.
      try { await chrome.tabs.update(tabId, { active: true }); } catch { /* tab went away: the click fails below */ }
      try { await chrome.debugger.sendCommand({ tabId }, 'Emulation.setFocusEmulationEnabled', { enabled: true }); } catch { /* older Chrome */ }
    }
    clearTimeout(attached.get(tabId)); attached.set(tabId, setTimeout(() => detachTab(tabId), AUTO_DETACH_MS));
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased'])
      await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: type === 'mouseMoved' ? 0 : 1 });
    return { ok: true };
  } catch (e) {
    await detachTab(tabId);
    return { ok: false, code: 'debugger_failed', message: String(e && e.message || e).slice(0, 200) };
  }
}
if (chrome.debugger) chrome.debugger.onDetach.addListener(src => { clearTimeout(attached.get(src.tabId)); attached.delete(src.tabId); });

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.id !== chrome.runtime.id || !msg) return false;
  if (msg.type === 'mcq-hello') { connect(); return false; }
  if (msg.type === 'mcq-signin-click') { signInClick(sender, msg.x, msg.y).then(reply); return true; }
  if (msg.type === 'mcq-signin-done') { if (sender.tab) detachTab(sender.tab.id).then(() => reply({ ok: true })); else reply({ ok: false }); return true; }
  if (msg.type === 'mcq-print' && Array.isArray(msg.bills)) { printViaHelper(msg.bills).then(reply); return true; }
  if (msg.type === 'mcq-print-tags' && Array.isArray(msg.tags)) { tagsViaHelper(msg.tags).then(reply); return true; }
  return false;
});
chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onInstalled.addListener(async () => {
  const { agentAccess } = await chrome.storage.local.get('agentAccess');
  if (typeof agentAccess !== 'boolean') await chrome.storage.local.set({ agentAccess: true });
  connect();
  portalTab().catch(() => {});      // put the panel into portal tabs that were already open
});
connect();
