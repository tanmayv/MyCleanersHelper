/* `mcq open` and `--open`: start Chrome on the store portal and wait until `mcq status` is ok.
 * Only the fixed STORE_URL is ever opened (never anything an agent passes in). Pure parts are exported for tests. */
'use strict';
const { spawn } = require('node:child_process');

const STORE_URL = 'https://www.mycleaners.store/';
// The tab mcq opens carries #mcq-open: the extension then allows one new auto sign-in try (extension/login.js).
const OPEN_URL = STORE_URL + '#mcq-open';
const WAIT_DEFAULT_S = 90, WAIT_MAX_S = 600, POLL_MS = 2000;
// Codes that opening Chrome (and waiting) can fix. Everything else is final at once.
const FIXABLE = new Set(['chrome_not_running', 'extension_missing', 'not_signed_in']);
// Codes that may pass by themselves while waiting (diagnose maps a network error to `error`).
const TRANSIENT = new Set(['error']), TRANSIENT_MAX = 3;

/* Commands to try, in order, for this OS. browser: MCQ_BROWSER (chrome|chromium|both, as for registration).
 * dataDir: MCQ_CHROME_USER_DATA_DIR (a Chrome started with --user-data-dir). */
function launchCommands(platform, { browser = 'chrome', dataDir = null } = {}) {
  const names = browser === 'chromium' ? ['chromium'] : browser === 'both' ? ['chrome', 'chromium'] : ['chrome'];
  const dirArg = dataDir ? [`--user-data-dir=${dataDir}`] : [];
  const out = [];
  for (const n of names) {
    if (platform === 'darwin') {
      const app = n === 'chrome' ? 'Google Chrome' : 'Chromium';
      // open -a hands the URL to a running Chrome; extra Chrome flags need --args (and -n is then not wanted: same profile).
      out.push({ file: 'open', args: dataDir ? ['-a', app, '--args', ...dirArg, OPEN_URL] : ['-a', app, OPEN_URL], waitExit: true });
    } else if (platform === 'win32') {
      // `start` finds chrome.exe through its App Paths registry entry; the empty "" is the window title. cmd.exe does
      // not follow the C runtime's quoting, so the line is passed verbatim (cmd /s strips the outer quotes).
      const dir = dataDir ? ` --user-data-dir="${dataDir.replace(/"/g, '')}"` : '';
      out.push({ file: 'cmd.exe', args: ['/d', '/s', '/c', `"start "" ${n === 'chrome' ? 'chrome' : 'chromium'}${dir} ${OPEN_URL}"`], verbatim: true, waitExit: true });
    } else {
      for (const bin of n === 'chrome' ? ['google-chrome', 'google-chrome-stable'] : ['chromium', 'chromium-browser']) out.push({ file: bin, args: [...dirArg, OPEN_URL] });
    }
  }
  return out;
}

// Start one command detached; resolves true if it started (ENOENT -> false, so the next one is tried).
// waitExit: a launcher (open, cmd start) that exits at once; its exit code says whether the browser was found.
function startOne(c, spawnFn = spawn) {
  return new Promise(resolve => {
    let done = false; const end = v => { if (!done) { done = true; resolve(v); } };
    let child;
    try { child = spawnFn(c.file, c.args, { detached: true, stdio: 'ignore', windowsHide: true, ...(c.verbatim ? { windowsVerbatimArguments: true } : {}) }); } catch { return end(false); }
    child.once('error', () => end(false));
    if (c.waitExit) {
      const t = setTimeout(() => { child.unref(); end(true); }, 15000);   // still running: it started something
      child.once('exit', code => { clearTimeout(t); end(code === 0); });
    } else child.once('spawn', () => { child.unref(); end(true); });
  });
}

async function launch(env = process.env, platform = process.platform, spawnFn = spawn) {
  if (env.MCQ_NO_LAUNCH) return { started: false, tried: ['(MCQ_NO_LAUNCH is set)'] };   // tests: never start a real browser
  const cmds = launchCommands(platform, { browser: env.MCQ_BROWSER || 'chrome', dataDir: env.MCQ_CHROME_USER_DATA_DIR || null });
  for (const c of cmds) if (await startOne(c, spawnFn)) return { started: true, command: [c.file, ...c.args].join(' ') };
  return { started: false, tried: cmds.map(c => c.file) };
}

const STEP_TEXT = {
  chrome_not_running: 'Chrome is not running',
  extension_missing: 'waiting for the extension\'s helper to connect',
  not_signed_in: 'signed out: waiting for auto sign-in',
  ok: 'ok',
};
const TIMEOUT_TEXT = {
  chrome_not_running: 'Chrome did not start. Open Chrome yourself.',
  extension_missing: 'Chrome is open but the extension\'s helper did not connect: check the extension is loaded and enabled in chrome://extensions.',
  not_signed_in: 'Still signed out: auto sign-in is off or failed (no saved password in Chrome, or the tab was not in front). Sign in in Chrome.',
};

/* Open Chrome if needed and wait until status is ok.
 * deps: { diagnose, launch, sleep, now, log(line) }. Returns the last status object with .opened = { launched, steps, waitedMs }. */
async function openAndWait(deps, waitS = WAIT_DEFAULT_S) {
  const now = deps.now || Date.now, sleep = deps.sleep || (ms => new Promise(r => setTimeout(r, ms))), log = deps.log || (() => {});
  const t0 = now(), steps = [];
  const note = d => { if (!steps.length || steps[steps.length - 1].code !== d.code) { steps.push({ code: d.code, atMs: now() - t0 }); log(STEP_TEXT[d.code] || d.code); } };
  let d = await deps.diagnose();
  note(d);
  let launched = null;
  if (FIXABLE.has(d.code)) {
    // Signed out or no tab connected: one fresh portal tab (its sign-in page is where auto sign-in runs).
    launched = await deps.launch();
    log(launched.started ? `opened ${STORE_URL} in Chrome` : `could not start Chrome (tried ${launched.tried.join(', ')})`);
    if (launched.started) {
      // A passing error while the sign-in page loads (e.g. "Network error talking to the portal") is not final:
      // keep waiting through up to TRANSIENT_MAX of them in a row, then report it.
      let last = d, errors = 0;
      while ((FIXABLE.has(d.code) || (TRANSIENT.has(d.code) && errors <= TRANSIENT_MAX)) && now() - t0 < waitS * 1000) {
        await sleep(POLL_MS);
        d = await deps.diagnose();
        note(d);
        if (TRANSIENT.has(d.code)) errors++; else { errors = 0; last = d; }
      }
      // Timed out on a passing error: report the state behind it (e.g. still signed out).
      if (TRANSIENT.has(d.code) && errors <= TRANSIENT_MAX && FIXABLE.has(last.code)) d = last;
    }
  }
  if (FIXABLE.has(d.code)) d = { ...d, message: launched && !launched.started ? `Could not start Chrome (tried ${launched.tried.join(', ')}). Open Chrome yourself.` : `After ${waitS} s: ${TIMEOUT_TEXT[d.code]}` };
  return { ...d, opened: { launched: !!(launched && launched.started), steps, waitedMs: now() - t0 } };
}

module.exports = { STORE_URL, OPEN_URL, WAIT_DEFAULT_S, WAIT_MAX_S, POLL_MS, FIXABLE, TRANSIENT, TRANSIENT_MAX, launchCommands, startOne, launch, openAndWait };
