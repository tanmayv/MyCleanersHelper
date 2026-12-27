/* Input for `mcq new-order` and `mcq import-orders`: flags, JSON and CSV -> plain order rows
 * ({ challan, name, phone, items: [{ item, qty } | { item, kg, pieces }], notes?, due? }), the shape the extension
 * checks (extension/orders.js). Pure apart from readFile. Shape errors here are usage errors (exit 2); everything
 * that needs the portal (items, challans, customers) is checked by the extension. */
'use strict';
const fs = require('node:fs');
const path = require('node:path');

class InputError extends Error { constructor(m) { super(m); this.code = 'bad_input'; } }

const MAX_FILE = 512 * 1024;
const MAX_ROWS = 200;
// Extras (express, discount, payment now, home delivery) are optional columns; the extension checks their values.
const EXTRA_FIELDS = ['express', 'express_percent', 'discount_percent', 'discount_amount', 'final_total', 'discount_reason', 'pay', 'method', 'delivery', 'address'];
const CSV_COLUMNS = ['challan', 'name', 'phone', 'items', 'notes', 'due', ...EXTRA_FIELDS];
const REQUIRED_COLUMNS = ['challan', 'name', 'phone', 'items'];

// One item spec as written on the command line or in a CSV cell:
//   <key>=<qty>              per-piece item, e.g. steam_ironing/men/shirt=3
//   <key>=<kg>kg:<pieces>    per-kg item,    e.g. laundry/laundry/wash-and-fold=2.5kg:12
// The key is validated against the live pricelist later; only the syntax is checked here.
function parseItemSpec(spec) {
  const s = String(spec || '').trim(), eq = s.lastIndexOf('=');
  if (eq <= 0) throw new InputError(`item "${s}" must be <key>=<qty> or <key>=<kg>kg:<pieces> (see mcq items)`);
  const item = s.slice(0, eq).trim(), v = s.slice(eq + 1).trim().toLowerCase();
  let m;
  if (/^\d+$/.test(v)) return { item, qty: Number(v) };
  if ((m = /^(\d+(?:\.\d+)?)\s*kg\s*:\s*(\d+)(?:\s*(?:pcs|pieces))?$/.exec(v))) return { item, kg: Number(m[1]), pieces: Number(m[2]) };
  throw new InputError(`item "${s}": quantity must be a whole number, or <kg>kg:<pieces> for per-kg items`);
}
const parseItemList = cell => String(cell || '').split(';').map(x => x.trim()).filter(Boolean).map(parseItemSpec);

// RFC 4180 CSV: quoted fields, "" escapes, CRLF or LF, optional UTF-8 BOM.
function parseCsvText(text) {
  const s = String(text).replace(/^\uFEFF/, ''), rows = [];
  let row = [], f = '', q = false, i = 0, line = 1;
  while (i < s.length) {
    const c = s[i];
    if (q) {
      if (c === '"') { if (s[i + 1] === '"') { f += '"'; i += 2; continue; } q = false; i++; continue; }
      if (c === '\n') line++;
      f += c; i++; continue;
    }
    if (c === '"') { if (f !== '') throw new InputError(`CSV line ${line}: a quote inside an unquoted field`); q = true; i++; continue; }
    if (c === ',') { row.push(f); f = ''; i++; continue; }
    if (c === '\r' && s[i + 1] === '\n') { i++; continue; }
    if (c === '\n' || c === '\r') { row.push(f); rows.push({ line, cells: row }); row = []; f = ''; i++; line++; continue; }
    f += c; i++;
  }
  if (q) throw new InputError('CSV: a quoted field is not closed');
  if (f !== '' || row.length) { row.push(f); rows.push({ line, cells: row }); }
  return rows.filter(r => r.cells.some(x => x.trim() !== ''));
}

// CSV file -> rows. Header row required; one order per line; items "key=qty;key=kg:pieces".
function parseCsv(text) {
  const recs = parseCsvText(text);
  if (!recs.length) throw new InputError('CSV is empty');
  const head = recs[0].cells.map(h => h.trim().toLowerCase());
  for (const h of head) if (!CSV_COLUMNS.includes(h)) throw new InputError(`CSV: unknown column "${h}" (columns: ${CSV_COLUMNS.join(',')})`);
  if (new Set(head).size !== head.length) throw new InputError('CSV: a column appears twice');
  for (const h of REQUIRED_COLUMNS) if (!head.includes(h)) throw new InputError(`CSV: missing column "${h}"`);
  const rows = recs.slice(1).map(r => {
    if (r.cells.length > head.length) throw new InputError(`CSV line ${r.line}: ${r.cells.length} fields, header has ${head.length}`);
    const o = {};
    head.forEach((h, j) => { const v = (r.cells[j] || '').trim(); if (h === 'items') o.items = v ? wrap(r.line, () => parseItemList(v)) : []; else if (v !== '' || REQUIRED_COLUMNS.includes(h)) o[h] = v; });
    return o;
  });
  return limit(rows);
}
const wrap = (line, fn) => { try { return fn(); } catch (e) { throw new InputError(`CSV line ${line}: ${e.message}`); } };

// JSON text -> rows: one order object, an array of orders, or { orders: [...] }.
function parseJson(text, { single } = {}) {
  let d;
  try { d = JSON.parse(String(text).replace(/^\uFEFF/, '')); } catch (e) { throw new InputError(`invalid JSON: ${e.message}`); }
  if (single) { if (!d || typeof d !== 'object' || Array.isArray(d)) throw new InputError('new-order --input takes one order object (use import-orders for several)'); return [d]; }
  const rows = Array.isArray(d) ? d : d && typeof d === 'object' && Array.isArray(d.orders) && Object.keys(d).length === 1 ? d.orders : null;
  if (!rows) throw new InputError('JSON file must be an array of orders or { "orders": [...] }');
  return limit(rows);
}
function limit(rows) {
  if (!rows.length) throw new InputError('no orders in the input');
  if (rows.length > MAX_ROWS) throw new InputError(`at most ${MAX_ROWS} orders per import (got ${rows.length})`);
  return rows;
}

function readText(file, readFile = fs.readFileSync) {
  let buf;
  try { buf = file === '-' ? readFile(0) : readFile(file); } catch (e) { throw new InputError(`cannot read ${file}: ${e.code || e.message}`); }
  if (buf.length > MAX_FILE) throw new InputError(`${file} is larger than ${MAX_FILE / 1024} KB`);
  return buf.toString('utf8');
}

// import-orders --file: format from --format, else the extension (.json/.csv).
function readOrdersFile(file, format, readFile) {
  const fmt = format || (/\.csv$/i.test(file) ? 'csv' : /\.json$/i.test(file) ? 'json' : null);
  if (!fmt) throw new InputError('cannot tell the file format; name it .json or .csv, or pass --format json|csv');
  const text = readText(file, readFile);
  return fmt === 'csv' ? parseCsv(text) : parseJson(text);
}

// new-order flags -> one row. --input takes the whole order as JSON (inline, @file or - for stdin).
function rowFromFlags(o, readFile) {
  if (o.input !== undefined) {
    if (['challan', 'name', 'phone', 'items', 'notes', 'due', ...EXTRA_FIELDS].some(k => o[k] !== undefined)) throw new InputError('--input replaces the other order flags; give one or the other');
    const v = String(o.input);
    const text = v === '-' ? readText('-', readFile) : v.startsWith('@') ? readText(path.resolve(v.slice(1)), readFile) : v;
    return parseJson(text, { single: true })[0];
  }
  const row = {};
  for (const k of ['challan', 'name', 'phone', 'notes', 'due', ...EXTRA_FIELDS]) if (o[k] !== undefined) row[k] = String(o[k]);
  row.items = (o.items || []).map(parseItemSpec);
  for (const k of ['challan', 'name', 'phone']) if (!row[k]) throw new InputError(`new-order needs --${k}`);
  if (!row.items.length) throw new InputError('new-order needs at least one --item <key>=<qty>');
  return row;
}

module.exports = { InputError, parseItemSpec, parseItemList, parseCsvText, parseCsv, parseJson, readOrdersFile, rowFromFlags, CSV_COLUMNS, EXTRA_FIELDS, MAX_ROWS };
