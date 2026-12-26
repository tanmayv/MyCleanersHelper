#!/usr/bin/env node
/* Stamps one release version into package.json (npm package, helper version) and extension/manifest.json.
 *   node scripts/set-version.js v0.1.0   (or 0.1.0; CI passes the tag name)
 * Chrome needs 1-4 dot-separated integers, so only plain MAJOR.MINOR.PATCH is accepted. */
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const raw = String(process.argv[2] || '');
const m = /^v?(\d{1,5})\.(\d{1,5})\.(\d{1,5})$/.exec(raw);
if (!m) { console.error(`set-version: "${raw}" is not vMAJOR.MINOR.PATCH (e.g. v0.1.0)`); process.exit(2); }
const version = `${+m[1]}.${+m[2]}.${+m[3]}`;

for (const rel of ['package.json', 'extension/manifest.json']) {
  const file = path.join(ROOT, rel);
  const text = fs.readFileSync(file, 'utf8');
  const next = text.replace(/("version":\s*")[^"]*(")/, `$1${version}$2`);
  if (!/"version":/.test(text)) { console.error(`set-version: no "version" in ${rel}`); process.exit(1); }
  fs.writeFileSync(file, next);
  if (JSON.parse(next).version !== version) { console.error(`set-version: could not set ${rel}`); process.exit(1); }
  console.log(`${rel}: ${JSON.parse(text).version} -> ${version}`);
}
