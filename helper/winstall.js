/* Windows: mcq.exe installs itself on its first run, for the current user only (no admin, no install command).
 *   1. copies itself to %LOCALAPPDATA%\MyCleanersHelper\mcq.exe (again when a different build is run),
 *   2. adds that folder to the user PATH (HKCU\Environment, new terminals see it),
 *   3. registers the Chrome native host: HKCU\Software\Google\Chrome\NativeMessagingHosts\com.mycleaners.quick
 *      -> %LOCALAPPDATA%\MyCleanersHelper\com.mycleaners.quick.json -> mcq.exe (MCQ_BROWSER=chromium|both as on macOS).
 * Every step checks first and writes only what is missing, so later runs change nothing. uninstall() reverses all of it.
 * All system calls go through `sys` (reg.exe / powershell.exe / fs), so the logic is tested on any OS with a fake. */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync, spawn } = require('node:child_process');

const HOST_NAME = 'com.mycleaners.quick';
const APP_DIR = 'MyCleanersHelper';
const EXE = 'mcq.exe';
const REG_KEYS = {
  chrome: `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${HOST_NAME}`,
  chromium: `HKCU\\Software\\Chromium\\NativeMessagingHosts\\${HOST_NAME}`,
};
const ENV_KEY = 'HKCU\\Environment';

const err = (code, message) => Object.assign(new Error(message), { code });

function installDir(env = process.env) {
  if (env.MCQ_INSTALL_DIR) return env.MCQ_INSTALL_DIR;                                     // tests
  if (!env.LOCALAPPDATA) throw err('helper_not_registered', 'LOCALAPPDATA is not set');
  return path.win32.join(env.LOCALAPPDATA, APP_DIR);
}
const paths = env => {
  const dir = installDir(env);
  return { dir, exe: path.win32.join(dir, EXE), manifest: path.win32.join(dir, HOST_NAME + '.json') };
};
function browsers(which) {
  if (!['chrome', 'chromium', 'both'].includes(which)) throw err('usage', 'MCQ_BROWSER must be chrome, chromium or both');
  return which === 'both' ? ['chrome', 'chromium'] : [which];
}

/* ---------- pure helpers (unit-tested) ---------- */
// Windows paths compare case-insensitively and with or without a trailing backslash.
const samePath = (a, b) => String(a).replace(/[\\/]+$/, '').toLowerCase() === String(b).replace(/[\\/]+$/, '').toLowerCase();
const pathEntries = v => String(v || '').split(';').filter(s => s.trim() !== '');
const pathHas = (v, dir) => pathEntries(v).some(e => samePath(e.trim(), dir));
const pathAdd = (v, dir) => pathHas(v, dir) ? String(v || '') : [...pathEntries(v), dir].join(';');
const pathRemove = (v, dir) => pathEntries(v).filter(e => !samePath(e.trim(), dir)).join(';');
// `reg query KEY /v NAME` (or /ve) output: "    NAME    REG_SZ    value". The value keeps its spaces.
function regValue(out) {
  const m = /[ \t](REG_EXPAND_SZ|REG_SZ)(?:[ \t]+(.*?))?[ \t]*\r?$/m.exec(String(out || ''));
  return m ? { type: m[1], value: m[2] || '' } : null;
}
const manifestText = exe => JSON.stringify({ name: HOST_NAME, description: 'MyCleaners Quick local helper', path: exe, type: 'stdio',
  allowed_origins: [`chrome-extension://${require('./register.js').EXTENSION_ID}/`] }, null, 2) + '\n';

/* ---------- system access ---------- */
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 20000, ...opts });
// PowerShell reads the PATH value raw (no %VAR% expansion), writes it back as REG_EXPAND_SZ and then sets and clears a
// dummy user variable: .NET broadcasts WM_SETTINGCHANGE for that, so Explorer and new terminals pick up the new PATH.
const PS_SET_PATH = [
  '$ErrorActionPreference = "Stop"',
  '$k = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey("Environment")',
  '$k.SetValue("Path", $env:MCQ_NEW_PATH, [Microsoft.Win32.RegistryValueKind]::ExpandString)',
  '$k.Close()',
  '[Environment]::SetEnvironmentVariable("MCQ_PATH_REFRESH", "1", "User")',
  '[Environment]::SetEnvironmentVariable("MCQ_PATH_REFRESH", $null, "User")',
].join('; ');
const realSys = {
  regGet(key, name) {
    try { return regValue(run('reg.exe', ['query', key, ...(name ? ['/v', name] : ['/ve'])])); } catch { return null; }   // missing key/value
  },
  regSetDefault(key, value) { run('reg.exe', ['add', key, '/ve', '/t', 'REG_SZ', '/d', value, '/f']); },
  regDelete(key) { try { run('reg.exe', ['delete', key, '/f']); return true; } catch { return false; } },
  setUserPath(value) {
    const ps = Buffer.from(PS_SET_PATH, 'utf16le').toString('base64');
    run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', ps], { env: { ...process.env, MCQ_NEW_PATH: value } });
  },
  read(f) { try { return fs.readFileSync(f); } catch { return null; } },
  write(f, data) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); },
  copy(from, to) {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    const tmp = to + '.new';
    fs.copyFileSync(from, tmp);
    try { fs.renameSync(tmp, to); }
    catch (e) { try { fs.unlinkSync(tmp); } catch { /* gone */ } throw e; }
  },
  sameFile(a, b) {
    try {
      const sa = fs.statSync(a), sb = fs.statSync(b);
      if (sa.size !== sb.size) return false;
      const h = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
      return h(a) === h(b);
    } catch { return false; }
  },
  exists(f) { return fs.existsSync(f); },
  unlink(f) { try { fs.unlinkSync(f); return true; } catch { return false; } },
  // A running exe cannot delete itself on Windows: a hidden cmd waits for this process to exit, then removes the folder.
  // The command line is passed verbatim: Node's default quoting (\" for MSVCRT) is not what cmd.exe parses. /s strips
  // the outer quotes. It retries for ~30 s in case the exe or a scanner still holds a handle.
  removeDirLater(dir) {
    const q = `"${dir}"`;
    const script = `ping -n 3 127.0.0.1 >nul & for /l %i in (1,1,15) do @(if exist ${q} (rmdir /s /q ${q} 2>nul & ping -n 2 127.0.0.1 >nul))`;
    const child = spawn('cmd.exe', ['/d', '/s', '/c', `"${script}"`], { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true });
    child.unref();
  },
  removeDir(dir) { fs.rmSync(dir, { recursive: true, force: true }); },
};

/* check({ execPath, env, sys }) -> what is in place, without changing anything */
function check({ execPath = process.execPath, env = process.env, sys = realSys } = {}) {
  const p = paths(env);
  const keys = browsers(env.MCQ_BROWSER || 'chrome').map(b => REG_KEYS[b]);
  const pathVal = sys.regGet(ENV_KEY, 'Path');
  const running = samePath(execPath, p.exe);
  const st = {
    ...p,
    copied: running || (sys.exists(p.exe) && sys.sameFile(execPath, p.exe)),
    manifestOk: (() => { const b = sys.read(p.manifest); return !!b && b.toString('utf8') === manifestText(p.exe); })(),
    registry: keys.map(key => ({ key, ok: (() => { const v = sys.regGet(key); return !!v && samePath(v.value, p.manifest); })() })),
    onPath: pathHas(pathVal && pathVal.value, p.dir),
  };
  st.installed = st.copied && st.manifestOk && st.registry.every(r => r.ok) && st.onPath;
  return st;
}

/* ensure(...) -> { installed, changed, steps:[...], exe, dir }. Throws { code: 'helper_not_registered' } on failure. */
function ensure({ execPath = process.execPath, env = process.env, sys = realSys } = {}) {
  const st = check({ execPath, env, sys });
  if (st.installed) return { ...st, changed: false, steps: [] };
  const steps = [];
  try {
    if (!st.copied) { sys.copy(execPath, st.exe); steps.push('copied mcq.exe to ' + st.dir); }
    if (!st.manifestOk) { sys.write(st.manifest, manifestText(st.exe)); steps.push('wrote ' + st.manifest); }
    for (const r of st.registry) if (!r.ok) { sys.regSetDefault(r.key, st.manifest); steps.push('registered ' + r.key); }
    if (!st.onPath) {
      const cur = sys.regGet(ENV_KEY, 'Path');
      sys.setUserPath(pathAdd(cur && cur.value, st.dir));
      steps.push('added ' + st.dir + ' to the user PATH');
    }
  } catch (e) {
    const busy = e && (e.code === 'EBUSY' || e.code === 'EPERM');
    throw err('helper_not_registered', busy ? `${st.exe} is in use (Chrome runs the helper). Close Chrome, then run mcq.exe again.` : `Windows setup failed: ${e.message}`);
  }
  const after = check({ execPath, env, sys });
  if (!after.installed) throw err('helper_not_registered', 'could not install mcq for this user');
  return { ...after, changed: true, steps };
}

/* uninstall(...) -> { removed:[...] }: registry keys (all browsers), PATH entry, then the whole folder. */
function uninstall({ execPath = process.execPath, env = process.env, sys = realSys } = {}) {
  const p = paths(env), removed = [];
  for (const key of Object.values(REG_KEYS)) if (sys.regGet(key) && sys.regDelete(key)) removed.push(key);
  const cur = sys.regGet(ENV_KEY, 'Path');
  if (cur && pathHas(cur.value, p.dir)) { sys.setUserPath(pathRemove(cur.value, p.dir)); removed.push('user PATH entry ' + p.dir); }
  if (sys.exists(p.dir)) {
    if (samePath(path.win32.dirname(execPath), p.dir)) sys.removeDirLater(p.dir);   // removed a moment after this exits
    else sys.removeDir(p.dir);
    removed.push(p.dir);
  }
  return { removed };
}

module.exports = { HOST_NAME, REG_KEYS, ENV_KEY, installDir, paths, check, ensure, uninstall, samePath, pathHas, pathAdd, pathRemove, regValue, manifestText, realSys };
