/* `mcq --help`, `mcq <cmd> --help` and `--help --json`: one structured description of the CLI, written for agents.
 * HELP is the machine-readable source; text() renders it. Keep it in step with cli/args.js (test/helper-cli.test.js checks). */
'use strict';

const EXIT_CODES = [
  { code: 0, name: 'ok', meaning: 'Success. For apply: every order succeeded.' },
  { code: 1, name: 'error', meaning: 'The command failed (see error.code). For apply --confirm: at least one order failed (see results).' },
  { code: 2, name: 'usage', meaning: 'Bad arguments; nothing was sent.' },
  { code: 10, name: 'chrome_not_running', meaning: 'Chrome is not running. Run mcq open (or add --open), or ask the user to open Chrome and the portal.' },
  { code: 11, name: 'extension_missing', meaning: 'Chrome runs but the extension\'s helper is not connected (extension not loaded or disabled, or no portal tab since it was loaded).' },
  { code: 12, name: 'helper_not_registered', meaning: 'The Chrome native host could not be registered.' },
  { code: 13, name: 'not_signed_in', meaning: 'Signed out of the portal. mcq open lets the extension sign in with the password saved in Chrome; otherwise ask the user to sign in.' },
  { code: 14, name: 'agent_access_off', meaning: 'The user turned Agent access off in the panel. Do not retry; ask the user.' },
];

const ERROR_CODES = {
  usage: 'Bad arguments (exit 2).',
  chrome_not_running: 'See exit code 10.', extension_missing: 'See exit code 11.', helper_not_registered: 'See exit code 12.',
  not_signed_in: 'See exit code 13.', agent_access_off: 'See exit code 14.',
  bad_order: 'An order key is a phone number or empty; name orders by order code or challan.',
  order_not_found: 'No (open) order matches the key.',
  ambiguous_order: 'The key matches several orders or customers; use the full order code.',
  orders_span_customers: 'One apply/print may only name orders of one customer.',
  not_open: 'The order is delivered or cancelled.',
  bad_amount: 'Amount is not rupees with up to 2 decimals.',
  amount_exceeds_balance: 'Amount is above the order balance (refused, never clamped).',
  bad_target: 'Unknown --to value.',
  transition_not_allowed: 'The portal does not allow that status change for this order now (see allowed in list/find).',
  empty_plan: 'Nothing would change.',
  bad_express: 'new orders: express must be yes/no; express_percent is 0..100 in 0.1 steps and needs express.',
  express_no_markup: 'Warning only: express is on without an express percent (earlier due date, no charge).',
  express_due_late: 'Warning only: an express order is due later than a normal order would be.',
  bad_discount: 'new orders: discount percent/amount/final total is out of range or malformed.',
  discount_conflict: 'new orders: more than one of discount_percent, discount_amount, final_total.',
  discount_not_exact: 'new orders: no discount in 0.1% steps gives exactly that total; nearestPaise lists the reachable totals around it.',
  bad_pay: 'new orders: pay must be later, full or rupees.',
  pay_exceeds_total: 'new orders: the amount paid now is above the order total.',
  bad_delivery: 'new orders: delivery must be pickup or home.',
  bad_address: 'new orders: home delivery needs "line1|city|pincode" (6-digit pincode); address only with home delivery.',
  already_cancelled: 'cancel: the order is already cancelled (skipped).',
  has_payments: 'cancel: the order has a payment recorded; mcq never cancels paid orders (cancel it in the portal).',
  order_changed: 'cancel: the order changed between the plan and the cancel request; run the dry run again.',
  cancel_failed: 'cancel: the portal accepted the request but the order is not cancelled.',
  bill_closed: 'rebill: the order is delivered or cancelled; its bill can no longer be replaced.',
  rebill_unsupported_items: 'rebill: the order has lines mcq cannot order again (items no longer on the price list, other items without a list price, or a typed line without text or price); change it in the portal.',
  rebill_no_challan: 'rebill: the order has no challan, or the suffixed challan would be too long.',
  no_bill_change: 'rebill: the new bill would equal the current one; nothing to re-bill.',
  rebill_total_mismatch: 'rebill: the new order was created but its total is not the planned one; the old order was NOT cancelled and is still current (cancel the new one with mcq cancel).',
  duplicate_order: 'An order is named twice.',
  bad_method: 'A payment needs --method upi or cash.',
  bad_query: 'find needs a query.',
  print_unavailable: 'Printing is not possible from here (use --text).',
  printer_not_configured: 'No receipt printer is set (mcq config --printer <queue>).',
  no_tags: 'The order(s) have no cloth tags in the portal.',
  bad_tag: 'The tag data is not what the helper expects.',
  print_failed: 'lp or the printer refused the job.',
  bad_printer: 'The printer name is not a valid queue name or file: path.',
  bad_input: 'new-order --input / import-orders --file could not be read or parsed (exit 2; nothing was sent).',
  too_many_rows: 'More than 200 orders in one import.',
  bad_row: 'An order is not an object.', unknown_field: 'A field the input format does not have (see mcq schema).', bad_field: 'A text field is too long or has control characters.',
  missing_challan: 'Row has no challan.', challan_duplicate_in_input: 'The challan is used by an earlier row of the same input.',
  challan_exists: 'A portal order already has this challan (orders lists them); the row is not created.',
  missing_name: 'Row has no customer name.', missing_phone: 'Row has no phone.', bad_phone: 'Phone is not a 10-digit Indian mobile.',
  bad_due: 'Due date is not YYYY-MM-DD, is in the past, or is more than 90 days away.',
  missing_items: 'Row has no line items.', too_many_items: 'More than 50 line items.', bad_item: 'A line item is not { item, qty } or { item, kg, pieces }.',
  unknown_item: 'Item key not in the price list; suggestions lists the closest keys (mcq items).',
  item_not_supported: 'The item has no list price and is not one of the typed items (Custom Item, Custom Home Cleaning, Starch Service); use the portal.',
  bad_description: 'new orders: a typed line needs a description of 1..100 characters (what the bill shows).',
  bad_price: 'new orders: a typed line needs a price per unit in rupees, more than 0 and at most 1,00,000, up to 2 decimals.',
  bad_quantity: 'qty (per-piece) or kg + pieces (per-kg) missing or out of range.', duplicate_item: 'The same item twice in one order; add the quantities.',
  name_differs: 'Warning only: the phone belongs to a customer with another name; that customer is reused.',
  no_idempotency_key: 'Internal guard: a write without an Idempotency-Key was refused.',
  timeout: 'The extension or portal did not answer in time. For apply, re-read the order (mcq find) before retrying. For new orders, run the same command again without --confirm: challan_exists shows what was created.',
  busy: 'Too many calls in flight; retry shortly.',
  bad_date: '--from/--to is not a date, timestamp or relative time, or --from is not before --to (exit 2 on the command line).',
  bad_status: 'Unknown order or lead status (exit 2 on the command line).',
  bad_customer: '--customer is not a 10-digit phone, a customer id or a 2..60 character name (exit 2 on the command line).',
  too_many: 'A list would read more than 5000 rows for one query; narrow it with --status or --from/--to.',
  bad_args: 'The extension refused the arguments (for example a page size above the maximum).',
  portal: 'The portal refused the request (message has its reason).',
  network: 'The portal could not be reached.',
  bad_response: 'The portal answered in an unexpected shape; nothing was changed by this step.',
  error: 'Anything else (message explains).',
};

const ROW = '{ code, challan, status, customer, phone, totalPaise, balancePaise, items, createdAt, allowed: ["ready"|"delivered"] }';
const PLAN = '{ customer, phone, method: "upi"|"cash"|"mixed"|null, collectPaise, items: [{ code, challan, fromStatus, toStatus|null, steps: [status...], amountPaise, method: "upi"|"cash"|null, balancePaise }] }';

const COMMANDS = {
  status: {
    summary: 'Diagnose the setup and show the portal session and open-order counts. Read-only. Run this first.',
    usage: 'mcq status [--json]',
    flags: [],
    output: '{ code: "ok"|"chrome_not_running"|"extension_missing"|"helper_not_registered"|"not_signed_in"|"agent_access_off", message?, registered, registeredNow, extensionDir, signedIn?, store?: { storeName, storeCode }, open?: { <status>: count }, openTotal?, extension?, agentAccess?, via? }',
    notes: ['Exit code equals the code (0, 10, 11, 12, 13 or 14). registeredNow: the native host was just registered; the user may need to reload the extension once.'],
    examples: ['mcq status', 'mcq status --json'],
  },
  open: {
    summary: 'Open the store portal in Chrome (starting Chrome if needed) and wait until mcq status is ok. Opens only https://www.mycleaners.store/.',
    usage: 'mcq open [--wait SECONDS] [--json]',
    flags: [
      { flag: '--wait', value: 'SECONDS', desc: 'How long to wait for ok, 1..600 (default 90).' },
    ],
    output: 'The mcq status object plus opened: { launched, steps: [{ code, atMs }], waitedMs }',
    notes: [
      'Already ok: nothing is opened. chrome_not_running, extension_missing or not_signed_in: one portal tab is opened, then status is checked every 2 s.',
      'Signed out: the extension signs in by itself with the password saved in Chrome (if its Auto sign-in switch is on); mcq never sees a password.',
      'Still not ok after --wait: exits with that code (10, 11 or 13) and says what is missing. helper_not_registered and agent_access_off are not waited on.',
      'Progress lines go to stderr. Every other Chrome command takes --open to do this first.',
    ],
    examples: ['mcq open', 'mcq open --wait 120 --json'],
  },
  list: {
    summary: 'Open orders, newest first. Read-only.',
    usage: 'mcq list [--status S] [--limit N] [--json]',
    flags: [
      { flag: '--status', value: 'S', desc: 'Only one status: pending, pickup_scheduled, picked_up, processing, ready (= ready_for_delivery), out_for_delivery.' },
      { flag: '--limit', value: 'N', desc: 'At most N rows, 1..500 (total still counts all).' },
    ],
    output: `{ total, orders: [${ROW}], via: "portal_tab"|"service_worker" }`,
    notes: ['Amounts are integer paise (₹1 = 100). allowed lists the targets apply would accept now.'],
    examples: ['mcq list --status ready --json', 'mcq list --limit 20'],
  },
  find: {
    summary: 'Find a customer or order by challan (leading zeros optional), order code, or phone (5+ digits). Read-only.',
    usage: 'mcq find <challan|order code|phone> [--json]',
    flags: [],
    output: `{ kind: "none", query } | { kind: "many", orders: [${ROW}] } | { kind: "order"|"customer", customer: { name, phone }, matched: [code], orders: [${ROW}] }`,
    notes: ['kind "many": several customers match; pick an order code from orders. Use the code with apply/print.'],
    examples: ['mcq find 455', 'mcq find 98260 --json'],
  },
  apply: {
    summary: 'Change status and/or record a payment for orders of ONE customer. DRY RUN unless --confirm.',
    usage: 'mcq apply --order <code|challan> [--order ...] [--to ready|delivered|keep] [--collect full|<rupees>] [--method upi|cash] [--print] [--dry-run|--confirm] [--json]',
    flags: [
      { flag: '--order', value: 'KEY', desc: 'Order code or challan (repeat for more orders, max 20, one customer). Phone numbers are refused.' },
      { flag: '--to', value: 'T', desc: 'ready (Ready for pickup), delivered, or keep (no status change). Missing steps are walked one at a time.' },
      { flag: '--collect', value: 'AMT', desc: 'full (each order\'s balance) or rupees with up to 2 decimals, per order. Above the balance is refused.' },
      { flag: '--method', value: 'M', desc: 'upi or cash; required with --collect.' },
      { flag: '--print', value: null, desc: 'Print the bill for each order paid or set to ready/delivered (receipt printer, else browser print dialog).' },
      { flag: '--dry-run', value: null, desc: 'Default: re-read the orders and show the exact plan; writes nothing.' },
      { flag: '--confirm', value: null, desc: 'Apply the plan: status steps first, then one payment per order.' },
    ],
    output: `dry run: { dryRun: true, plan: ${PLAN} }\n` +
      'confirm: { dryRun: false, plan, failed, printed, printedVia: "raw"|"html"|null, printError, receipt|null, results: [{ code, status: "ok"|"error"|"none", statusErr, reached, pay: "ok"|"error"|"skipped"|"none", payErr, paidPaise, balAfterPaise, already?, balanceChanged? }] }',
    notes: [
      'Always run without --confirm first and check the plan; only add --confirm when the user asked for this change.',
      'A payment goes through only if the balance is unchanged since the plan; each payment has an idempotency key, so a retry never pays twice.',
      'Exit 1 with results when any order failed; failed orders are listed, the rest stay applied.',
    ],
    examples: [
      'mcq apply --order 455 --to delivered --collect full --method upi',
      'mcq apply --order 455 --to delivered --collect full --method upi --confirm --json',
      'mcq apply --order 431 --to ready --print --confirm',
      'mcq apply --order 418 --collect 120 --method cash --confirm',
    ],
  },
  cancel: {
    summary: 'Cancel orders the way the portal\'s "Cancel order" button does. Orders with any payment are always refused. DRY RUN unless --confirm.',
    usage: 'mcq cancel --order <code|challan> [--order ...] [--reason T] [--dry-run|--confirm] [--json]',
    flags: [
      { flag: '--order', value: 'KEY', desc: 'Order code or challan, any status (repeat, max 20). Phone numbers are refused; a challan used by several orders needs the order code.' },
      { flag: '--reason', value: 'T', desc: 'Reason sent to the portal (1..200 characters). Default: "Cancelled via dashboard", as the portal sends.' },
      { flag: '--dry-run', value: null, desc: 'Default: read the orders and show what would be cancelled, skipped or refused; writes nothing.' },
      { flag: '--confirm', value: null, desc: 'Cancel: each order is read again just before its cancel request and must be unchanged since the plan.' },
    ],
    output: 'dry run: { dryRun: true, plan: { reason, items: [{ id, code, challan, status, customer, phone, totalPaise, paidPaise, version, items, action: "cancel"|"skip"|"refuse", refusal?: { code, message } }] } }\n'
      + 'confirm: { dryRun: false, plan, cancelled, skipped, refused, failed, results: [{ code, result: "cancelled"|"skipped"|"refused"|"failed", error?: { code, message } }] }',
    notes: [
      'Like the portal, any status but cancelled may be cancelled, delivered included. Unlike the portal, an order with a payment recorded is refused (has_payments): cancel it in the portal by hand.',
      'Cancelling cannot be undone. Run without --confirm first and only add --confirm when the user asked for exactly these orders.',
      'Exit 1 when any order was refused or failed (dry run: when any would be refused); the other orders are still cancelled.',
    ],
    examples: ['mcq cancel --order 455', 'mcq cancel --order 455 --order DEMO01-00412 --reason no-show --confirm --json'],
  },
  rebill: {
    summary: 'Replace an unpaid order\'s bill with a negotiated one: the portal locks bills, so the order is created again with the new bill and the old one is cancelled. DRY RUN unless --confirm.',
    usage: 'mcq rebill --order <code|challan> (--final-total Rs | --discount-percent N | --discount-amount Rs | --express-percent N | --no-express) [--discount-reason T] [--to keep|processing|ready|delivered] [--collect full|Rs --method upi|cash] [--print] [--dry-run|--confirm] [--json]',
    flags: [
      { flag: '--order', value: 'KEY', desc: 'Order code or challan of one open, unpaid order.' },
      { flag: '--final-total', value: 'Rs', desc: 'The agreed total in whole rupees; mcq finds the discount (0.1% steps) that gives exactly this total, or refuses with the nearest totals (discount_not_exact).' },
      { flag: '--discount-percent', value: 'N', desc: 'Discount 0..100 in steps of 0.1, replacing the old discount.' },
      { flag: '--discount-amount', value: 'Rs', desc: 'Rupees off the subtotal.' },
      { flag: '--express-percent', value: 'N', desc: 'Express markup (turns express on). Without it the old order\'s express setting is kept.' },
      { flag: '--no-express', value: null, desc: 'Turn express off.' },
      { flag: '--discount-reason', value: 'T', desc: 'Reason shown on the bill (1..200 characters).' },
      { flag: '--to', value: 'S', desc: 'Status for the new order: keep (default: the old order\'s status), processing, ready or delivered. New orders start picked up and are moved step by step.' },
      { flag: '--collect', value: 'full|Rs', desc: 'Payment on the new order after the re-bill, with --method upi|cash.' },
      { flag: '--method', value: 'M', desc: 'upi or cash, for --collect.' },
      { flag: '--print', value: null, desc: 'Print the new final bill.' },
      { flag: '--dry-run', value: null, desc: 'Default: show the old bill, the new bill, the new challan and the steps; writes nothing.' },
      { flag: '--confirm', value: null, desc: 'Do it: create the new order, check its total, cancel the old one, then status, payment and print on the new one. Any failure stops the run.' },
    ],
    output: 'dry run: { dryRun: true, refused, plan: { old: { id, code, challan, status, customer, phone, version, items, bill }, new: { challan, due, bill, extras, items }, steps, to, collectPaise, method, print, cancelReason, warnings, refusal } }\n'
      + 'confirm: { dryRun: false, refused, plan, steps: [{ step, result, error? }], current, newOrder: { id, code, challan }, oldCancelled, failed, error?: { step, code, message }, apply? }',
    notes: [
      'The new challan is the old base challan with the next free suffix: 455 -> 455-2 -> 455-3; re-billing 455-2 gives 455-3. It matches the number in the paper register.',
      'Same customer, items, notes, delivery and due date (today if it has passed); express and discount stay as they were unless a flag changes them. Items are priced from today\'s price list (warning price_changed when that differs).',
      'Refused: paid orders (has_payments), delivered or cancelled orders (bill_closed), lines mcq cannot order (rebill_unsupported_items), an unchanged bill (no_bill_change).',
      'The old order is cancelled only after the new one exists with the planned total, with the reason "Re-billed as <new code> (challan <new>)". current in the output names the order that is valid now.',
      'Exit 1 when refused or when any step failed.',
    ],
    examples: ['mcq rebill --order 455 --final-total 300', 'mcq rebill --order 455 --final-total 300 --to delivered --collect full --method upi --print --confirm --json'],
  },
  print: {
    summary: 'Print the final bill and/or the cloth tags of orders as the portal has them now. Never changes status or payment.',
    usage: 'mcq print --order <code|challan> [--order ...] [--bill] [--tag] [--text] [--json]',
    flags: [
      { flag: '--order', value: 'KEY', desc: 'Order code or challan (repeat, max 20). Any status.' },
      { flag: '--bill', value: null, desc: 'The final bill, one per order, on the receipt printer (RAW ESC/POS); the browser print dialog if no printer is set. The default.' },
      { flag: '--tag', value: null, desc: 'The cloth (challan) tags, one 55 x 55 mm label per piece, as the portal\'s Print Tags makes them: on the label printer queue if set (mcq config --tag-printer), else the browser print dialog in the portal tab.' },
      { flag: '--text', value: null, desc: 'Return the bill / tag text only; print nothing.' },
    ],
    output: '{ kinds: ["bill"|"tag"], printed, printedVia?: "raw"|"html", printer?, tagPrintedVia?: "queue"|"html", tagPrinter?, bills, tags, receipt|null, tagText|null }',
    notes: ['Printing paper is a side effect: use --text to inspect first.', 'Give --bill --tag for both.'],
    examples: ['mcq print --order 455 --text', 'mcq print --order 455', 'mcq print --order 455 --tag --text', 'mcq print --order 455 --bill --tag'],
  },
  config: {
    summary: 'Show or set the receipt printer, the label printer and the bill header. Local only (no Chrome needed).',
    usage: 'mcq config [--printer <queue>|none] [--tag-printer <queue>|none] [--brand T] [--store-name T] [--address T] [--json]',
    flags: [
      { flag: '--printer', value: 'Q', desc: 'Receipt printer: CUPS queue (see lpstat -e), "none" to clear, or file:/abs/path to write the bytes to a file instead of printing.' },
      { flag: '--tag-printer', value: 'Q', desc: 'Label printer for cloth tags: CUPS queue (gets a 55 x 55 mm PDF through its driver), "none" to clear (tags then use the browser print dialog), or file:/abs/path.pdf.' },
      { flag: '--brand', value: 'T', desc: 'Big header line (default mycleaners.in), max 24 chars.' },
      { flag: '--store-name', value: 'T', desc: 'Store name on the bill (default: from the portal).' },
      { flag: '--address', value: 'T', desc: 'Address line(s) under the store name; separate lines with |.' },
    ],
    output: '{ file, settings: { printer?, tagPrinter?, brand?, storeName?, address? }, envPrinter, envTagPrinter, queues: [queue]|null }',
    notes: ['MCQ_PRINTER and MCQ_TAG_PRINTER override the configured printers.'],
    examples: ['mcq config', 'mcq config --printer Receipt_Printer', 'mcq config --tag-printer Label_Printer', 'mcq config --printer file:/Users/me/bill.bin'],
  },
  items: {
    summary: 'The price list as the item enum for new orders: each item\'s key, price and how it is counted. Read-only.',
    usage: 'mcq items [--service S] [--search T] [--all] [--json]',
    flags: [
      { flag: '--service', value: 'S', desc: 'Only one service: laundry, dry_cleaning or steam_ironing.' },
      { flag: '--search', value: 'T', desc: 'Only items whose key or name contains T.' },
      { flag: '--all', value: null, desc: 'Also list items mcq cannot order (custom, starch, home cleaning: they need a typed price).' },
    ],
    output: '{ total, items: [{ key, id, name, service, category, pricingType: "fixed"|"variable", unit, pricePaise, input: "qty"|"kg+pieces", supported }], via }',
    notes: ['key is service/category/name, e.g. steam_ironing/men/shirt. Names repeat across services and categories, so always use the key (or the id).',
      'input "kg+pieces" (laundry by weight): give kg and pieces (garment count); price = kg x pricePaise.'],
    examples: ['mcq items --json', 'mcq items --service steam_ironing --search shirt'],
  },
  schema: {
    summary: 'Print the JSON Schema of the input of new-order or import-orders. Local (no Chrome needed).',
    usage: 'mcq schema new-order|import-orders',
    flags: [],
    output: 'A JSON Schema (draft 2020-12) document; always JSON.',
    notes: ['Item keys are not in the schema: they come from the live price list (mcq items).'],
    examples: ['mcq schema new-order', 'mcq schema import-orders'],
  },
  'new-order': {
    summary: 'Create one store walk-in order, as the portal\'s New Order screen does, with optional express, discount, payment now and home delivery. DRY RUN unless --confirm.',
    usage: 'mcq new-order --challan C --name N --phone P --item KEY=QTY [--item KEY=KGkg:PIECES ...] [--notes T] [--due YYYY-MM-DD]\n' +
      '    [--express [--express-percent N]] [--discount-percent N | --discount-amount RS | --final-total RS] [--discount-reason T]\n' +
      '    [--pay later|full|RS] [--method cash|upi] [--home-delivery --address "line1|city|pincode"] [--dry-run|--confirm] [--json]\n' +
      'mcq new-order --input \'<order JSON>\'|@order.json|- [--dry-run|--confirm] [--json]',
    flags: [
      { flag: '--challan', value: 'C', desc: 'Challan (slip) number, max 40 chars. Refused if any portal order already has it (leading zeros ignored).' },
      { flag: '--name', value: 'N', desc: 'Customer name. An existing customer with this phone is reused with the portal\'s name (warning name_differs).' },
      { flag: '--phone', value: 'P', desc: '10-digit Indian mobile (+91 / 0 prefix and spaces are fine).' },
      { flag: '--item', value: 'SPEC', desc: 'Repeat per line item: KEY=QTY, or KEY=KGkg:PIECES for per-kg items. KEY from mcq items; unknown keys are refused with suggestions. Typed items (custom, starch) need --input JSON: { "item": KEY, "qty": N, "description": T, "price": RUPEES }.' },
      { flag: '--notes', value: 'T', desc: 'Order notes, max 500 chars.' },
      { flag: '--due', value: 'DATE', desc: 'Due date YYYY-MM-DD (India), today..+90 days; default today + 3, like the portal.' },
      { flag: '--express', value: null, desc: 'Express delivery: due tomorrow unless --due is given, like the portal\'s Express toggle.' },
      { flag: '--express-percent', value: 'N', desc: 'Express charge, % of (subtotal - discount), 0..100 in 0.1 steps. Needs --express.' },
      { flag: '--discount-percent', value: 'N', desc: 'Discount, % of the subtotal, 0..100 in 0.1 steps (the portal\'s discount is a percent).' },
      { flag: '--discount-amount', value: 'RS', desc: 'Rupees off. Converted to the portal\'s percent so the total is exactly subtotal minus this, after the portal\'s rupee rounding; refused (discount_not_exact) with the nearest totals when no 0.1% step gives it.' },
      { flag: '--final-total', value: 'RS', desc: 'Whole rupees the customer pays in total (express and GST included); the discount percent is worked out to give exactly this, else discount_not_exact.' },
      { flag: '--discount-reason', value: 'T', desc: 'Reason shown with the discount (max 200 chars). Needs a discount.' },
      { flag: '--pay', value: 'P', desc: 'Payment now: later (default), full, or rupees (partial, at most the total).' },
      { flag: '--method', value: 'M', desc: 'cash or upi; required when --pay is full or an amount.' },
      { flag: '--home-delivery', value: null, desc: 'Home delivery instead of store pickup; needs --address.' },
      { flag: '--address', value: 'A', desc: '"line1|city|pincode" or "line1|line2|city|pincode" (6-digit pincode).' },
      { flag: '--input', value: 'JSON', desc: 'The whole order as JSON (see mcq schema new-order): inline, @file, or - for stdin. Not combined with the flags above.' },
      { flag: '--dry-run', value: null, desc: 'Default: check against the live price list, challans and customers and show the totals; creates nothing.' },
      { flag: '--confirm', value: null, desc: 'Create the order.' },
    ],
    output: 'dry run: { dryRun: true, store: { storeName, storeCode }, totals, rows: [ROW] }\n' +
      'confirm: { dryRun: false, refused, created, failed, totals, rows: [ROW], results: [RESULT] }\n' +
      'totals: { rows, valid, invalid, pieces, subtotalPaise, totalPaise, paidNowPaise }\n' +
      'ROW: { row, challan, status: "ok"|"invalid", customer: { name, phone, existing }, due, notes, lines: [{ item, name, qty | kg, pieces, unitPaise, amountPaise }], pieces, subtotalPaise, extras: EXTRAS, bill: BILL, errors: [{ code, message, field?, suggestions?, nearestPaise? }], warnings: [{ code, message }] }\n' +
      'EXTRAS: { express, expressPercent, discountPercent, discountReason, discountFrom: { discount_amount|final_total, totalPaise }|null, pay: "pay_later"|"paid_full"|"partial", method, delivery: "pickup"|"home", address }\n' +
      'BILL (the portal\'s formula): { subtotalPaise, discountPercent, discountPaise, expressPercent, expressFeePaise, taxablePaise, gstPaise, grossPaise, totalPaise, paidNowPaise, balancePaise }\n' +
      'RESULT: { row, challan, result: "created"|"invalid"|"failed"|"not_run", orderId?, orderCode?, totalPaise?, subtotalPaise?, error? }',
    notes: [
      'Always run without --confirm first; only confirm what the user asked for.',
      'Exit 0: everything valid (dry run) or created (confirm). Exit 1: some row invalid or failed; the rows/results say which (nothing is created when any row is invalid).',
      'Totals follow the portal: discount % of subtotal, express % of (subtotal - discount), GST per the store, total rounded to the rupee. The bill is locked when the order is created (the portal refuses later changes), so set express, discount and payment here.',
      'existing: false only means the store\'s customer list does not have the phone; the portal may still reuse a customer it knows by that phone (with its own name).',
      'Each create has an Idempotency-Key from the store, challan and content, and the challan is checked again just before the write, so a re-run creates nothing new.',
    ],
    examples: [
      'mcq new-order --challan 1201 --name Asha --phone 9800000001 --item steam_ironing/men/shirt=3 --item laundry/laundry/wash-and-fold=2.5kg:12',
      'mcq new-order --challan 1202 --name Asha --phone 9800000001 --item steam_ironing/men/shirt=3 --express --express-percent 25 --final-total 100 --pay full --method upi',
      'mcq new-order --input @order.json --json',
      'mcq new-order --input @order.json --confirm --json',
    ],
  },
  'import-orders': {
    summary: 'Create many orders from a JSON or CSV file (max 200). Every row is checked first. DRY RUN unless --confirm.',
    usage: 'mcq import-orders --file orders.json|orders.csv [--format json|csv] [--continue-on-error] [--dry-run|--confirm] [--json]',
    flags: [
      { flag: '--file', value: 'F', desc: 'JSON: an array of orders or { "orders": [...] } (mcq schema import-orders). CSV: header challan,name,phone,items[,notes][,due] plus optional express,express_percent,discount_percent,discount_amount,final_total,discount_reason,pay,method,delivery,address (same values as the new-order flags); one order per line; items "KEY=QTY;KEY=KGkg:PIECES". - reads stdin (needs --format).' },
      { flag: '--format', value: 'X', desc: 'json or csv; default from the file extension.' },
      { flag: '--continue-on-error', value: null, desc: 'With --confirm: create the valid rows even if others are invalid, and keep going after a failed create. Without it nothing is created if any row is invalid, and the run stops at the first failure.' },
      { flag: '--dry-run', value: null, desc: 'Default: check all rows against the live price list, challans and customers and show totals; creates nothing.' },
      { flag: '--confirm', value: null, desc: 'Create the orders, one at a time, in file order.' },
    ],
    output: 'As new-order (one ROW and RESULT per order in the file).',
    notes: [
      'A challan used twice in the file, or already used in the portal, is refused (challan_duplicate_in_input / challan_exists). Re-running the same file therefore creates nothing new; to resume a run that stopped, re-run with --continue-on-error (done rows are refused as challan_exists, the rest are created).',
      'Rows with the same phone are one customer; an existing portal customer is reused with its name.',
    ],
    examples: ['mcq import-orders --file orders.csv', 'mcq import-orders --file orders.json --json', 'mcq import-orders --file orders.csv --confirm --json'],
  },
  'orders list': {
    summary: 'Orders of any status, newest first, with filters and pagination. Read-only.',
    usage: 'mcq orders list [--status S ...] [--from WHEN] [--to WHEN] [--customer PHONE|NAME|ID] [--page N] [--page-size N | --all [--limit N]] [--json]',
    flags: [
      { flag: '--status', value: 'S', desc: 'Repeat (or comma-separate) for several: pending, pickup_scheduled, picked_up, processing, ready_for_delivery (= ready), out_for_delivery, delivered, cancelled; open = the six open ones. Default: every status.' },
      { flag: '--from', value: 'WHEN', desc: 'Created at or after WHEN. ' + 'YYYY-MM-DD = start of that store day (IST); an ISO timestamp with zone; today, yesterday, now; or relative: 7d, 12h, 2w (that long ago).' },
      { flag: '--to', value: 'WHEN', desc: 'Created before WHEN. YYYY-MM-DD counts the whole day (inclusive); other forms as --from.' },
      { flag: '--customer', value: 'C', desc: 'A 10-digit phone (+91 / 0 prefix fine; exact, filtered by the portal), a customerId (uuid), or part of the customer name (2+ characters, any case).' },
      { flag: '--page', value: 'N', desc: 'Page number, from 1 (default 1).' },
      { flag: '--page-size', value: 'N', desc: 'Rows per page, 1..100 (default 25).' },
      { flag: '--all', value: null, desc: 'Follow the portal pages and return every match in one page, up to --limit.' },
      { flag: '--limit', value: 'N', desc: 'With --all: at most N rows, 1..5000 (default 1000). hasMore tells you it was cut; --page 2 gets the next N.' },
    ],
    output: '{ items: [{ id, code, challan, status, paymentStatus, customerId, customer, phone, totalPaise, paidPaise, balancePaise, pieces, items, createdAt, dueAt, completedAt }], page, pageSize, total, hasMore, nextPage|null, filters: { statuses, from, to, customer }, calls, via }',
    notes: [
      'total counts every match; hasMore is true when rows after this page exist and nextPage is the --page to ask for next (same flags).',
      'The portal filters one status per request, so several statuses are read separately and merged newest first.',
      'A name or customerId filter is applied by mcq over every matching order (at most 5000 per status, else too_many); a phone is filtered by the portal.',
      'from/to in filters are the exact UTC instants used (from inclusive, to exclusive).',
    ],
    examples: ['mcq orders list --status ready --json', 'mcq orders list --status ready --status processing --from 7d --json', 'mcq orders list --from 2026-12-01 --to 2026-12-31 --all --json', 'mcq orders list --customer 9800000001 --page-size 100', 'mcq orders list --status delivered --page 2 --page-size 50'],
  },
  'customers list': {
    summary: 'Store customers, most recent order first, with search and pagination. Read-only.',
    usage: 'mcq customers list [--search T] [--page N] [--page-size N | --all [--limit N]] [--json]',
    flags: [
      { flag: '--search', value: 'T', desc: 'Part of the name or phone (the portal\'s customer search).' },
      { flag: '--page', value: 'N', desc: 'Page number, from 1 (default 1).' },
      { flag: '--page-size', value: 'N', desc: 'Rows per page, 1..100 (default 25).' },
      { flag: '--all', value: null, desc: 'Every match in one page, up to --limit.' },
      { flag: '--limit', value: 'N', desc: 'With --all: at most N rows, 1..5000 (default 1000).' },
    ],
    output: '{ items: [{ name, phone, orderCount, lastOrderAt }], page, pageSize, total, hasMore, nextPage|null, filters: { search }, calls, via }',
    notes: ['The portal has no customer id in this list; use the phone with mcq orders list --customer.'],
    examples: ['mcq customers list --json', 'mcq customers list --search asha', 'mcq customers list --all --json'],
  },
  'leads list': {
    summary: 'Pickups & Leads (pickup requests and enquiries), newest first, with filters and pagination. Read-only.',
    usage: 'mcq leads list [--status S ...] [--type T] [--source S] [--search T] [--from WHEN] [--to WHEN] [--sort O] [--page N] [--page-size N | --all [--limit N]] [--json]',
    flags: [
      { flag: '--status', value: 'S', desc: 'Repeat (or comma-separate): new, contacted, confirmed, converted, lost. Default: every status.' },
      { flag: '--type', value: 'T', desc: 'service_lead (pickups), query_lead or franchise_lead.' },
      { flag: '--source', value: 'S', desc: 'ivr_call, whatsapp, google_website, social_media, chatbot, app or other.' },
      { flag: '--search', value: 'T', desc: 'The portal\'s lead search (name, phone, ...).' },
      { flag: '--from', value: 'WHEN', desc: 'Created at or after WHEN (forms as in mcq orders list). Applied by mcq: the portal has no time filter for leads.' },
      { flag: '--to', value: 'WHEN', desc: 'Created before WHEN; YYYY-MM-DD counts the whole day.' },
      { flag: '--sort', value: 'O', desc: 'created_desc (default), created_asc or pickup_asc (scheduled pickup time).' },
      { flag: '--page', value: 'N', desc: 'Page number, from 1 (default 1).' },
      { flag: '--page-size', value: 'N', desc: 'Rows per page, 1..100 (default 25).' },
      { flag: '--all', value: null, desc: 'Every match in one page, up to --limit.' },
      { flag: '--limit', value: 'N', desc: 'With --all: at most N rows, 1..5000 (default 1000).' },
    ],
    output: '{ items: [{ id, type, source, status, name, phone, pincode, slot, scheduledPickupAt, query, createdAt, contactedAt, confirmedAt, convertedOrderId, lostReason, remarks }], page, pageSize, total, hasMore, nextPage|null, filters: { statuses, type, source, search, from, to, sort }, calls, via }',
    notes: ['Several statuses are one portal request. With --from/--to every matching lead is read and filtered by mcq (at most 5000).', 'remarks is the number of remarks on the lead.'],
    examples: ['mcq leads list --json', 'mcq leads list --status new --status contacted --type service_lead', 'mcq leads list --from 30d --all --json'],
  },
  uninstall: {
    summary: 'Remove the Chrome native-host registration and the helper files. Any other command re-adds them.',
    usage: 'mcq uninstall [--json]',
    flags: [],
    output: '{ removed: [path] }',
    notes: ['The extension itself is removed in chrome://extensions.'],
    examples: ['mcq uninstall'],
  },
};

const HELP = {
  name: 'mcq',
  purpose: 'Agent access to the MyCleaners store portal through the "Quick deliver & pay" Chrome extension: look up open orders, list orders, customers and pickups & leads with filters and pagination, mark orders Ready for pickup or Delivered, record UPI/cash payments, print bills and create new orders (one or a file of them), using the user\'s own signed-in portal session.',
  prerequisites: [
    'Chrome is running with the extension loaded (chrome://extensions > Load unpacked > the unzipped release zip, or the npm package\'s extension/ folder that mcq status prints).',
    'The user is signed in to https://www.mycleaners.store (a portal tab is best; without one the extension calls the portal itself).',
    'Agent access is on in the panel. Every call is shown to the user in the panel\'s Activity list.',
    'No install step: every command registers the Chrome native host if needed.',
  ],
  globalFlags: [
    { flag: '--json', desc: 'Machine-readable output: the data object on success, { ok: false, error: { code, message } } on failure.' },
    { flag: '--open', desc: 'Before the command: if Chrome is closed, the extension is not connected or the portal is signed out, do what mcq open does (wait up to 90 s), then run it. Without --open nothing is opened.' },
    { flag: '-h, --help', desc: 'This help; mcq <command> --help for one command; add --json for the machine-readable form.' },
  ],
  safety: [
    'apply is a dry run unless --confirm is given. Only confirm a change the user asked for.',
    'Name orders by order code or challan; phone numbers are refused for apply.',
    'Status steps go first; then one payment per order, only if the balance is unchanged, never above it, recorded once (idempotency key).',
    'new-order and import-orders are dry runs unless --confirm; every row is checked first, a used challan is refused, and nothing is created while any row is invalid (unless --continue-on-error).',
    'agent_access_off (exit 14) means the user blocked agents: stop and ask.',
    'The CLI never sees cookies or tokens; it talks to a helper on 127.0.0.1 with a per-session token.',
  ],
  env: [
    { name: 'MCQ_BROWSER', desc: 'chrome (default), chromium or both: which browser to register the native host for, and which one mcq open starts.' },
    { name: 'MCQ_CHROME_USER_DATA_DIR', desc: 'For a Chrome started with --user-data-dir: where to register the native host; mcq open passes it as --user-data-dir.' },
    { name: 'MCQ_PRINTER', desc: 'Receipt printer queue; overrides mcq config.' },
    { name: 'MCQ_TAG_PRINTER', desc: 'Label printer queue for cloth tags; overrides mcq config --tag-printer.' },
  ],
  amounts: 'Output amounts are integer paise (₹1 = 100 paise). Input amounts (--collect) are rupees.',
  commands: COMMANDS,
  exitCodes: EXIT_CODES,
  errorCodes: ERROR_CODES,
  workflow: [
    'mcq status --open     # must say ok (opens Chrome on the store if needed)',
    'mcq find 455          # pick the order code',
    'mcq apply --order DEMO01-00406 --to delivered --collect full --method upi            # dry run, check the plan',
    'mcq apply --order DEMO01-00406 --to delivered --collect full --method upi --confirm  # after the user agreed',
  ],
};

const indent = (s, n) => String(s).split('\n').map(l => ' '.repeat(n) + l).join('\n');

function commandText(name) {
  const c = COMMANDS[name];
  const out = [`mcq ${name}: ${c.summary}`, '', 'Usage:', indent(c.usage, 2)];
  if (c.flags.length) out.push('', 'Options:', ...c.flags.map(f => `  ${(f.flag + (f.value ? ' ' + f.value : '')).padEnd(18)} ${f.desc}`));
  out.push('', 'JSON output (--json):', indent(c.output, 2));
  if (c.notes && c.notes.length) out.push('', 'Notes:', ...c.notes.map(n => '  - ' + n));
  out.push('', 'Examples:', ...c.examples.map(e => '  ' + e));
  out.push('', 'Errors: { ok: false, error: { code, message } } with --json; codes and exit codes: mcq --help.');
  return out.join('\n');
}

function overviewText() {
  const out = [`mcq: ${HELP.purpose}`, '', 'Prerequisites:', ...HELP.prerequisites.map(p => '  - ' + p), '', 'Commands:'];
  for (const c of Object.values(COMMANDS)) out.push(indent(c.usage, 2), indent(c.summary, 6));
  out.push('', 'Global options:', ...HELP.globalFlags.map(f => `  ${f.flag.padEnd(12)} ${f.desc}`));
  out.push('', 'Safety:', ...HELP.safety.map(s => '  - ' + s));
  out.push('', HELP.amounts);
  out.push('', 'Exit codes:', ...EXIT_CODES.map(e => `  ${String(e.code).padStart(2)}  ${e.name.padEnd(22)} ${e.meaning}`));
  out.push('', 'Error codes (error.code):', ...Object.entries(ERROR_CODES).map(([k, v]) => `  ${k.padEnd(24)} ${v}`));
  out.push('', 'Environment:', ...HELP.env.map(e => `  ${e.name.padEnd(25)} ${e.desc}`));
  out.push('', 'Typical workflow:', ...HELP.workflow.map(w => '  ' + w));
  out.push('', 'Per-command detail and JSON shapes: mcq <command> --help   (machine-readable: mcq --help --json)');
  return out.join('\n');
}

// help(cmd, json) -> string to print. cmd: a command name or null for the overview.
function help(cmd, json) {
  if (cmd && COMMANDS[cmd]) return json ? JSON.stringify({ name: `mcq ${cmd}`, ...COMMANDS[cmd], exitCodes: EXIT_CODES, errorCodes: ERROR_CODES }, null, 2) : commandText(cmd);
  return json ? JSON.stringify(HELP, null, 2) : overviewText();
}

const SHORT_USAGE = 'Usage: mcq <status|open|list|find|apply|cancel|rebill|print|items|orders list|customers list|leads list|new-order|import-orders|schema|config|uninstall> [options] [--open] [--json]\nRun "mcq --help" for everything, or "mcq <command> --help" for one command.';

module.exports = { HELP, COMMANDS, EXIT_CODES, ERROR_CODES, help, SHORT_USAGE };
