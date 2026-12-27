/* Argument rules for `mcq` (REQ-MCQ-8). Pure: parse(argv) -> { cmd, args, json, help } or throws UsageError. */
'use strict';

class UsageError extends Error { constructor(m) { super(m); this.code = 'usage'; } }

const STATUS_ALIASES = {
  pending: 'pending', pickup_scheduled: 'pickup_scheduled', picked_up: 'picked_up', processing: 'processing',
  ready: 'ready_for_delivery', ready_for_delivery: 'ready_for_delivery', out_for_delivery: 'out_for_delivery',
};
const RUPEES = /^\d+(\.\d{1,2})?$/;

// Full help text lives in cli/help.js (mcq --help, mcq <cmd> --help, --help --json).
const { SHORT_USAGE: USAGE } = require('./help.js');

const Lists = require('../extension/lists.js');
const PAGING = { '--page': { value: true }, '--page-size': { value: true }, '--all': {}, '--limit': { value: true } };

// flag -> { value: bool, repeat: bool }
const FLAGS = {
  status: {},
  open: { '--wait': { value: true } },
  list: { '--status': { value: true }, '--limit': { value: true } },
  find: {},
  apply: { '--order': { value: true, repeat: true }, '--to': { value: true }, '--collect': { value: true }, '--method': { value: true },
    '--print': {}, '--dry-run': {}, '--confirm': {} },
  cancel: { '--order': { value: true, repeat: true }, '--reason': { value: true }, '--dry-run': {}, '--confirm': {} },
  rebill: { '--order': { value: true }, '--final-total': { value: true }, '--discount-percent': { value: true }, '--discount-amount': { value: true },
    '--express-percent': { value: true }, '--no-express': {}, '--discount-reason': { value: true }, '--to': { value: true }, '--collect': { value: true },
    '--method': { value: true }, '--print': {}, '--dry-run': {}, '--confirm': {} },
  print: { '--order': { value: true, repeat: true }, '--bill': {}, '--tag': {}, '--text': {} },
  config: { '--printer': { value: true }, '--tag-printer': { value: true }, '--brand': { value: true }, '--store-name': { value: true }, '--address': { value: true } },
  items: { '--service': { value: true }, '--search': { value: true }, '--all': {} },
  schema: {},
  'new-order': { '--challan': { value: true }, '--name': { value: true }, '--phone': { value: true }, '--item': { value: true, repeat: true },
    '--notes': { value: true }, '--due': { value: true }, '--input': { value: true }, '--dry-run': {}, '--confirm': {},
    '--express': {}, '--express-percent': { value: true }, '--discount-percent': { value: true }, '--discount-amount': { value: true },
    '--final-total': { value: true }, '--discount-reason': { value: true }, '--pay': { value: true }, '--method': { value: true },
    '--home-delivery': {}, '--address': { value: true } },
  'import-orders': { '--file': { value: true }, '--format': { value: true }, '--continue-on-error': {}, '--dry-run': {}, '--confirm': {} },
  uninstall: {},
  'orders list': { '--status': { value: true, repeat: true }, '--from': { value: true }, '--to': { value: true }, '--customer': { value: true }, ...PAGING },
  'customers list': { '--search': { value: true }, ...PAGING },
  'leads list': { '--status': { value: true, repeat: true }, '--type': { value: true }, '--source': { value: true }, '--search': { value: true },
    '--from': { value: true }, '--to': { value: true }, '--sort': { value: true }, ...PAGING },
};
// Two-word commands (`mcq orders list`) and the command name the extension knows them by.
const GROUPS = { orders: ['list'], customers: ['list'], leads: ['list'] };
const WIRE = { 'orders list': 'orders-list', 'customers list': 'customers-list', 'leads list': 'leads-list' };
const PAGE_SIZE_DEFAULT = 25, PAGE_SIZE_MAX = 100, ALL_LIMIT_DEFAULT = 1000;
const SERVICES = ['laundry', 'dry_cleaning', 'steam_ironing'];
const SCHEMAS = ['new-order', 'import-orders'];
const { InputError, rowFromFlags } = require('./orders-input.js');
const usage = fn => { try { return fn(); } catch (e) { if (e instanceof InputError) throw new UsageError(e.message); throw e; } };

// --page / --page-size or --all [--limit N] -> { page, pageSize } (with --all, the page is --limit rows long).
function paging(opts) {
  const int = (flag, min, max) => {
    const v = opts[flag];
    if (!/^\d+$/.test(String(v)) || +v < min || +v > max) throw new UsageError(`${flag} must be a whole number ${min}..${max}`);
    return +v;
  };
  const page = opts['--page'] !== undefined ? int('--page', 1, 100000) : 1;
  if (opts['--all']) {
    if (opts['--page-size'] !== undefined) throw new UsageError('--all reads many pages; use --limit to cap it, not --page-size');
    return { page, pageSize: opts['--limit'] !== undefined ? int('--limit', 1, Lists.MAX_WINDOW) : ALL_LIMIT_DEFAULT, all: true };
  }
  if (opts['--limit'] !== undefined) throw new UsageError('--limit caps --all; for one page use --page-size');
  return { page, pageSize: opts['--page-size'] !== undefined ? int('--page-size', 1, PAGE_SIZE_MAX) : PAGE_SIZE_DEFAULT, all: false };
}
// Lists validation errors (bad_date, bad_status, ...) are usage errors on the command line.
const listUsage = fn => { try { return fn(); } catch (e) { if (e && e.code && !(e instanceof UsageError)) throw new UsageError(e.message); throw e; } };
const splitList = vs => (vs || []).flatMap(v => String(v).split(',')).map(s => s.trim()).filter(Boolean);
function oneOf(opts, flag, list) {
  if (opts[flag] === undefined) return null;
  const s = String(opts[flag]).trim().toLowerCase();
  if (!list.includes(s)) throw new UsageError(`${flag} must be one of: ${list.join(', ')}`);
  return s;
}
function search(opts) {
  if (opts['--search'] === undefined) return null;
  const q = String(opts['--search']).trim();
  if (!q || q.length > 60) throw new UsageError('--search needs 1..60 characters');
  return q;
}

// Commands that never need Chrome: --open makes no sense there.
const LOCAL = new Set(['open', 'schema', 'config', 'uninstall']);
const OpenCmd = require('./open.js');

// --open (any Chrome command): open Chrome on the store first and wait until status is ok (cli/open.js).
function parse(argv, env = {}) {
  const open = argv.includes('--open');
  const r = parseCmd(argv.filter(x => x !== '--open'), env);
  if (open && !r.help && LOCAL.has(r.cmd)) throw new UsageError(`--open is not for "${r.cmd}"` + (r.cmd === 'open' ? ' (it always opens)' : ''));
  return open ? { ...r, open } : r;
}

function parseCmd(argv, env = {}) {
  const now = env.now != null ? env.now : Date.now();
  const a = argv.slice();
  let json = false, help = false;
  const rest = [];
  for (const x of a) { if (x === '--json') json = true; else if (x === '-h' || x === '--help') help = true; else rest.push(x); }
  let cmd = rest.shift();
  if (cmd === 'help') { cmd = rest.shift(); help = true; }               // `mcq help [command]`
  const known = (o, k) => typeof k === 'string' && Object.prototype.hasOwnProperty.call(o, k);   // not "toString" & co.
  if (known(GROUPS, cmd)) {                                             // `mcq orders list ...`
    const sub = rest[0] && !rest[0].startsWith('--') ? rest.shift() : null;
    if (sub && !GROUPS[cmd].includes(sub)) throw new UsageError(`unknown command "${cmd} ${sub}" (try "${cmd} ${GROUPS[cmd][0]}")`);
    if (!sub && !help) throw new UsageError(`"${cmd}" needs a subcommand: ${GROUPS[cmd].join(', ')}`);
    cmd = `${cmd} ${sub || GROUPS[cmd][0]}`;
  }
  if (help || !cmd) return { cmd: known(FLAGS, cmd) ? cmd : null, args: {}, json, help: true };
  if (!known(FLAGS, cmd)) throw new UsageError(`unknown command "${cmd}"`);
  const spec = FLAGS[cmd], opts = {}, pos = [];
  while (rest.length) {
    const x = rest.shift();
    if (!x.startsWith('--')) { pos.push(x); continue; }
    const [name, inline] = x.includes('=') ? [x.slice(0, x.indexOf('=')), x.slice(x.indexOf('=') + 1)] : [x, undefined];
    const f = known(spec, name) ? spec[name] : null;
    if (!f) throw new UsageError(`unknown option ${name} for "${cmd}"`);
    let v = true;
    if (f.value) {
      v = inline !== undefined ? inline : rest.shift();
      if (v === undefined || (inline === undefined && v.startsWith('--'))) throw new UsageError(`${name} needs a value`);
    } else if (inline !== undefined) throw new UsageError(`${name} takes no value`);
    if (f.repeat) (opts[name] = opts[name] || []).push(v);
    else if (name in opts) throw new UsageError(`${name} given twice`);
    else opts[name] = v;
  }

  switch (cmd) {
    case 'open': {
      if (pos.length) throw new UsageError('open takes no arguments (it only opens the store portal)');
      let wait = OpenCmd.WAIT_DEFAULT_S;
      if (opts['--wait'] !== undefined) {
        if (!/^\d+$/.test(String(opts['--wait'])) || +opts['--wait'] < 1 || +opts['--wait'] > OpenCmd.WAIT_MAX_S) throw new UsageError(`--wait must be 1..${OpenCmd.WAIT_MAX_S} seconds`);
        wait = +opts['--wait'];
      }
      return { cmd, args: { wait }, json, help: false };
    }
    case 'status':
    case 'uninstall':
      if (pos.length) throw new UsageError(`${cmd} takes no arguments`);
      return { cmd, args: {}, json, help: false };
    case 'list': {
      if (pos.length) throw new UsageError('list takes no positional arguments');
      const args = {};
      if (opts['--status'] !== undefined) {
        const s = STATUS_ALIASES[String(opts['--status']).toLowerCase()];
        if (!s) throw new UsageError(`--status must be one of: ${Object.keys(STATUS_ALIASES).join(', ')}`);
        args.status = s;
      }
      if (opts['--limit'] !== undefined) {
        if (!/^\d+$/.test(opts['--limit']) || +opts['--limit'] < 1 || +opts['--limit'] > 500) throw new UsageError('--limit must be 1..500');
        args.limit = +opts['--limit'];
      }
      return { cmd, args, json, help: false };
    }
    case 'find': {
      const query = pos.join(' ').trim();
      if (!query) throw new UsageError('find needs a challan, order code or phone');
      if (query.length > 40) throw new UsageError('query too long');
      return { cmd, args: { query }, json, help: false };
    }
    case 'apply': {
      if (pos.length) throw new UsageError(`unexpected argument "${pos[0]}" (use --order)`);
      const orders = (opts['--order'] || []).map(s => String(s).trim()).filter(Boolean);
      if (!orders.length) throw new UsageError('apply needs at least one --order');
      if (orders.length > 20) throw new UsageError('at most 20 orders per apply');
      if (new Set(orders.map(o => o.toUpperCase())).size !== orders.length) throw new UsageError('an order is listed twice');
      if (opts['--confirm'] && opts['--dry-run']) throw new UsageError('use either --dry-run or --confirm, not both');
      let to = null;
      if (opts['--to'] !== undefined) {
        to = String(opts['--to']).toLowerCase();
        if (!['ready', 'delivered', 'keep'].includes(to)) throw new UsageError('--to must be ready, delivered or keep');
        if (to === 'keep') to = null;
      }
      let collect = null;
      if (opts['--collect'] !== undefined) {
        collect = String(opts['--collect']).trim().toLowerCase();
        if (collect !== 'full' && !RUPEES.test(collect)) throw new UsageError('--collect must be "full" or rupees with up to 2 decimals (e.g. 250 or 99.50)');
        if (collect !== 'full' && Math.round(parseFloat(collect) * 100) === 0) collect = null;
      }
      let method = null;
      if (opts['--method'] !== undefined) {
        method = String(opts['--method']).toLowerCase();
        if (!['upi', 'cash'].includes(method)) throw new UsageError('--method must be upi or cash');
      }
      if (collect && !method) throw new UsageError('--collect needs --method upi or --method cash');
      if (!collect && method) throw new UsageError('--method given without --collect');
      if (!to && !collect) throw new UsageError('nothing to change: give --to and/or --collect');
      return { cmd, args: { orders, to, collect, method, print: !!opts['--print'], confirm: !!opts['--confirm'] }, json, help: false };
    }
    case 'cancel': {
      if (pos.length) throw new UsageError(`unexpected argument "${pos[0]}" (use --order)`);
      const orders = (opts['--order'] || []).map(s => String(s).trim()).filter(Boolean);
      if (!orders.length) throw new UsageError('cancel needs at least one --order');
      if (orders.length > 20) throw new UsageError('at most 20 orders per cancel');
      if (new Set(orders.map(o => o.toUpperCase())).size !== orders.length) throw new UsageError('an order is listed twice');
      if (opts['--confirm'] && opts['--dry-run']) throw new UsageError('use either --dry-run or --confirm, not both');
      const args = { orders, confirm: !!opts['--confirm'] };
      if (opts['--reason'] !== undefined) {
        const r = String(opts['--reason']).trim();
        if (!r || r.length > 200 || /[\x00-\x1f\x7f]/.test(r)) throw new UsageError('--reason must be 1..200 characters, no control characters');
        args.reason = r;
      }
      return { cmd, args, json, help: false };
    }
    case 'rebill': {
      if (pos.length) throw new UsageError(`unexpected argument "${pos[0]}" (use --order)`);
      const order = String(opts['--order'] || '').trim();
      if (!order) throw new UsageError('rebill needs --order <code|challan>');
      if (opts['--confirm'] && opts['--dry-run']) throw new UsageError('use either --dry-run or --confirm, not both');
      const bill = ['--final-total', '--discount-percent', '--discount-amount'].filter(f => opts[f] !== undefined);
      if (bill.length > 1) throw new UsageError(`give only one of --final-total, --discount-percent, --discount-amount (got ${bill.join(', ')})`);
      if (opts['--express-percent'] !== undefined && opts['--no-express']) throw new UsageError('use either --express-percent or --no-express');
      if (!bill.length && opts['--express-percent'] === undefined && !opts['--no-express']) throw new UsageError('rebill needs a bill change: --final-total, --discount-percent, --discount-amount, --express-percent or --no-express');
      const to = opts['--to'] === undefined ? 'keep' : String(opts['--to']).toLowerCase();
      if (!['keep', 'processing', 'ready', 'delivered'].includes(to)) throw new UsageError('--to must be keep, processing, ready or delivered');
      let collect = null;
      if (opts['--collect'] !== undefined) {
        collect = String(opts['--collect']).trim().toLowerCase();
        if (collect !== 'full' && !RUPEES.test(collect)) throw new UsageError('--collect must be "full" or rupees with up to 2 decimals');
        if (collect !== 'full' && Math.round(parseFloat(collect) * 100) === 0) collect = null;
      }
      const method = opts['--method'] === undefined ? null : String(opts['--method']).toLowerCase();
      if (method && !['upi', 'cash'].includes(method)) throw new UsageError('--method must be upi or cash');
      if (collect && !method) throw new UsageError('--collect needs --method upi or --method cash');
      if (!collect && method) throw new UsageError('--method given without --collect');
      const reason = opts['--discount-reason'];
      if (reason !== undefined && (!String(reason).trim() || String(reason).length > 200)) throw new UsageError('--discount-reason must be 1..200 characters');
      const args = { order, to, collect, method, print: !!opts['--print'], confirm: !!opts['--confirm'], no_express: !!opts['--no-express'] };
      const map = { '--final-total': 'final_total', '--discount-percent': 'discount_percent', '--discount-amount': 'discount_amount', '--express-percent': 'express_percent', '--discount-reason': 'discount_reason' };
      for (const [f, k] of Object.entries(map)) if (opts[f] !== undefined) args[k] = String(opts[f]).trim();
      return { cmd, args, json, help: false };
    }
    case 'print': {
      if (pos.length) throw new UsageError(`unexpected argument "${pos[0]}" (use --order)`);
      const orders = (opts['--order'] || []).map(s => String(s).trim()).filter(Boolean);
      if (!orders.length) throw new UsageError('print needs at least one --order');
      if (orders.length > 20) throw new UsageError('at most 20 orders per print');
      // --bill (the default) and/or --tag; neither changes status or payment.
      const kinds = [...(opts['--bill'] ? ['bill'] : []), ...(opts['--tag'] ? ['tag'] : [])];
      return { cmd, args: { orders, kinds: kinds.length ? kinds : ['bill'], textOnly: !!opts['--text'] }, json, help: false };
    }
    case 'config': {
      if (pos.length) throw new UsageError(`unexpected argument "${pos[0]}"`);
      const set = {}, LIMITS = { '--printer': ['printer', 200], '--tag-printer': ['tagPrinter', 200], '--brand': ['brand', 24], '--store-name': ['storeName', 48], '--address': ['address', 200] };
      const QUEUES = { printer: '--printer', tagPrinter: '--tag-printer' };
      for (const [flag, [key, max]] of Object.entries(LIMITS)) {
        if (opts[flag] === undefined) continue;
        const v = String(opts[flag]).trim();
        if (v.length > max) throw new UsageError(`${flag} is longer than ${max} characters`);
        if (/[\x00-\x1f]/.test(v)) throw new UsageError(`${flag} has control characters`);
        set[key] = v === '' || (key in QUEUES && v.toLowerCase() === 'none') ? null : v;
      }
      for (const [key, flag] of Object.entries(QUEUES)) {
        const q = set[key];
        if (q && q.startsWith('file:') && !q.slice(5).startsWith('/')) throw new UsageError(`${flag} file: needs an absolute path, e.g. file:/Users/me/${key === 'printer' ? 'bill.bin' : 'tags.pdf'}`);
        if (q && !q.startsWith('file:') && !/^[A-Za-z0-9_.@:-]{1,127}$/.test(q)) throw new UsageError(`${flag} must be a printer queue name (see lpstat -e) or file:/abs/path`);
      }
      return { cmd, args: { set }, json, help: false };
    }
    case 'items': {
      if (pos.length) throw new UsageError(`unexpected argument "${pos[0]}" (use --search)`);
      const args = { all: !!opts['--all'] };
      if (opts['--service'] !== undefined) {
        const s = String(opts['--service']).toLowerCase();
        if (!SERVICES.includes(s)) throw new UsageError(`--service must be one of: ${SERVICES.join(', ')}`);
        args.service = s;
      }
      if (opts['--search'] !== undefined) {
        const q = String(opts['--search']).trim();
        if (!q || q.length > 40) throw new UsageError('--search needs 1..40 characters');
        args.search = q;
      }
      return { cmd, args, json, help: false };
    }
    case 'schema': {
      if (pos.length !== 1 || !SCHEMAS.includes(pos[0])) throw new UsageError(`schema needs one of: ${SCHEMAS.join(', ')}`);
      return { cmd, args: { kind: pos[0] }, json, help: false };
    }
    case 'new-order': {
      if (pos.length) throw new UsageError(`unexpected argument "${pos[0]}"`);
      if (opts['--confirm'] && opts['--dry-run']) throw new UsageError('use either --dry-run or --confirm, not both');
      const o = { challan: opts['--challan'], name: opts['--name'], phone: opts['--phone'], notes: opts['--notes'], due: opts['--due'], items: opts['--item'],
        express: opts['--express'] ? 'yes' : undefined, express_percent: opts['--express-percent'], discount_percent: opts['--discount-percent'],
        discount_amount: opts['--discount-amount'], final_total: opts['--final-total'], discount_reason: opts['--discount-reason'],
        pay: opts['--pay'], method: opts['--method'], delivery: opts['--home-delivery'] ? 'home' : undefined, address: opts['--address'] };
      const args = { confirm: !!opts['--confirm'] };
      // --input is read by the CLI (it may name a file); everything else becomes the row here.
      if (opts['--input'] !== undefined) {
        if (Object.entries(o).some(([, v]) => v !== undefined)) throw new UsageError('--input replaces the other order flags; give one or the other');
        args.input = String(opts['--input']);
      } else args.rows = [usage(() => rowFromFlags(o))];
      return { cmd, args, json, help: false };
    }
    case 'import-orders': {
      if (pos.length) throw new UsageError(`unexpected argument "${pos[0]}" (use --file)`);
      if (opts['--confirm'] && opts['--dry-run']) throw new UsageError('use either --dry-run or --confirm, not both');
      if (!opts['--file']) throw new UsageError('import-orders needs --file <orders.json|orders.csv>');
      let format = null;
      if (opts['--format'] !== undefined) {
        format = String(opts['--format']).toLowerCase();
        if (!['json', 'csv'].includes(format)) throw new UsageError('--format must be json or csv');
      }
      return { cmd, args: { file: String(opts['--file']), format, confirm: !!opts['--confirm'], continueOnError: !!opts['--continue-on-error'] }, json, help: false };
    }
    case 'orders list': {
      if (pos.length) throw new UsageError(`unexpected argument "${pos[0]}" (filters are flags, e.g. --customer)`);
      const statuses = listUsage(() => Lists.normStatuses(splitList(opts['--status']), Lists.ORDER_STATUSES, { ready: 'ready_for_delivery' }, 'order'));
      const r = listUsage(() => Lists.range(opts['--from'], opts['--to'], now));
      const customer = opts['--customer'] !== undefined ? listUsage(() => Lists.customerFilter(opts['--customer'])) : null;
      const pg = paging(opts);
      return { cmd, wire: WIRE[cmd], args: { statuses, from: r.from, to: r.to, customer, page: pg.page, pageSize: pg.pageSize, all: pg.all }, json, help: false };
    }
    case 'customers list': {
      if (pos.length) throw new UsageError(`unexpected argument "${pos[0]}" (use --search)`);
      const pg = paging(opts);
      return { cmd, wire: WIRE[cmd], args: { search: search(opts), page: pg.page, pageSize: pg.pageSize, all: pg.all }, json, help: false };
    }
    case 'leads list': {
      if (pos.length) throw new UsageError(`unexpected argument "${pos[0]}" (use --search)`);
      const statuses = listUsage(() => Lists.normStatuses(splitList(opts['--status']), Lists.LEAD_STATUSES, null, 'lead'));
      const r = listUsage(() => Lists.range(opts['--from'], opts['--to'], now));
      const pg = paging(opts);
      return { cmd, wire: WIRE[cmd], args: { statuses, type: oneOf(opts, '--type', Lists.LEAD_TYPES), source: oneOf(opts, '--source', Lists.LEAD_SOURCES),
        search: search(opts), from: r.from, to: r.to, sort: oneOf(opts, '--sort', Lists.LEAD_SORTS), page: pg.page, pageSize: pg.pageSize, all: pg.all }, json, help: false };
    }
  }
  throw new UsageError('unreachable');
}

module.exports = { parse, LOCAL, UsageError, USAGE, STATUS_ALIASES, FLAGS, GROUPS, WIRE, PAGE_SIZE_DEFAULT, PAGE_SIZE_MAX, ALL_LIMIT_DEFAULT };
