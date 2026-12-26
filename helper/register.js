/* Registers the native-messaging host with Chrome (or Chromium) for the current user. Idempotent: writes only what is
 * missing or out of date (e.g. after Node moved). Called by every `mcq` command; `mcq uninstall` calls unregister().
 * Env: MCQ_BROWSER=chrome|chromium|both (default chrome), MCQ_CHROME_USER_DATA_DIR=<dir> for a Chrome started with
 * --user-data-dir, MCQ_DATA_DIR overrides the data folder. */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const HOST_NAME = 'com.mycleaners.quick';
const EXTENSION_ID = 'lplikmongifhhekaaddbbpdlbmhemonk';     // fixed by the "key" in extension/manifest.json
const ROOT = path.resolve(__dirname, '..');

const dataDir = () => process.env.MCQ_DATA_DIR || (process.platform === 'darwin'
  ? path.join(os.homedir(), 'Library', 'Application Support', 'MyCleanersQuick') : path.join(os.homedir(), '.config', 'MyCleanersQuick'));

const BROWSER_DIRS = {
  darwin: { chrome: ['Library', 'Application Support', 'Google', 'Chrome'], chromium: ['Library', 'Application Support', 'Chromium'] },
  linux: { chrome: ['.config', 'google-chrome'], chromium: ['.config', 'chromium'] },
};
function browsers(which = process.env.MCQ_BROWSER || 'chrome') {
  if (!['chrome', 'chromium', 'both'].includes(which)) throw Object.assign(new Error('MCQ_BROWSER must be chrome, chromium or both'), { code: 'usage' });
  return which === 'both' ? ['chrome', 'chromium'] : [which];
}
function hostDirs(which) {
  if (process.env.MCQ_CHROME_USER_DATA_DIR) return [path.join(process.env.MCQ_CHROME_USER_DATA_DIR, 'NativeMessagingHosts')];
  const table = BROWSER_DIRS[process.platform];
  if (!table) throw Object.assign(new Error(`unsupported platform ${process.platform} (macOS or Linux)`), { code: 'helper_not_registered' });
  return browsers(which).map(b => path.join(os.homedir(), ...table[b], 'NativeMessagingHosts'));
}
const sq = s => `'${String(s).replace(/'/g, `'\\''`)}'`;
// Chrome starts the host with a minimal PATH, so the wrapper names node and host.js by absolute path.
const wrapperPath = () => path.join(dataDir(), 'host', 'mcq-host');
const wrapperText = () => `#!/bin/sh\nexec ${sq(process.execPath)} ${sq(path.join(ROOT, 'helper', 'host.js'))} "$@"\n`;
const manifestText = () => JSON.stringify({ name: HOST_NAME, description: 'MyCleaners Quick local helper', path: wrapperPath(), type: 'stdio',
  allowed_origins: [`chrome-extension://${EXTENSION_ID}/`] }, null, 2) + '\n';
const read = f => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };

function check(which) {
  const files = hostDirs(which).map(d => path.join(d, HOST_NAME + '.json'));
  const okManifests = files.every(f => read(f) === manifestText());
  let okWrapper = read(wrapperPath()) === wrapperText();
  try { okWrapper = okWrapper && (fs.statSync(wrapperPath()).mode & 0o100) !== 0; } catch { okWrapper = false; }
  return { registered: okManifests && okWrapper, files, wrapper: wrapperPath() };
}

function ensure(which) {
  const st = check(which);
  if (st.registered) return { ...st, changed: false };
  const dir = dataDir();
  fs.mkdirSync(path.join(dir, 'host'), { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700); fs.chmodSync(path.join(dir, 'host'), 0o700);
  if (read(wrapperPath()) !== wrapperText()) fs.writeFileSync(wrapperPath(), wrapperText(), { mode: 0o700 });
  fs.chmodSync(wrapperPath(), 0o700);
  for (const f of st.files) {
    if (read(f) === manifestText()) continue;
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, manifestText(), { mode: 0o644 });
  }
  const after = check(which);
  if (!after.registered) throw Object.assign(new Error('could not register the native host'), { code: 'helper_not_registered' });
  return { ...after, changed: true };
}

// Remove from every known browser (and a custom profile dir if set), plus the wrapper and a stale discovery file.
function unregister() {
  const removed = [];
  const dirs = new Set(hostDirs('both'));
  for (const d of dirs) { const f = path.join(d, HOST_NAME + '.json'); if (fs.existsSync(f)) { fs.unlinkSync(f); removed.push(f); } }
  for (const f of [wrapperPath(), path.join(dataDir(), 'endpoint.json')]) if (fs.existsSync(f)) { fs.unlinkSync(f); removed.push(f); }
  try { fs.rmdirSync(path.join(dataDir(), 'host')); } catch { /* not empty or gone */ }
  return { removed };
}

module.exports = { HOST_NAME, EXTENSION_ID, ROOT, dataDir, hostDirs, check, ensure, unregister, extensionDir: path.join(ROOT, 'extension') };
