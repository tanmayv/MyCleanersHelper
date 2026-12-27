# MyCleaners Helper: Quick deliver & pay

A Chrome extension for the MyCleaners store portal (`https://www.mycleaners.store`). It adds a **Quick deliver & pay** page to the portal's own sidebar: find a customer or challan, mark orders *Ready for pickup* or *Delivered*, and record a UPI or cash payment for each challan in one step. A local `mcq` CLI lets agents with a shell on the same computer do the same.

- Uses **your signed-in portal session**. It stores no password, cookie or token.
- Customer data never leaves the computer. There is no server.
- Plain JavaScript, no build step, no runtime dependencies (Node 18+ for `mcq` from npm; the Windows `mcq.exe` needs nothing).

## Setup

Everything comes from the [latest release](https://github.com/tanmayv/MyCleanersHelper/releases/latest):

| File | What it is |
|---|---|
| `MyCleanersHelper-extension-vX.Y.Z.zip` | the Chrome extension |
| `mcq.exe` | Windows: the `mcq` command and the extension's local helper, one file |
| `mycleaners-helper-X.Y.Z.tgz` | macOS / Linux: the same as an npm package |
| `SHA256SUMS` | checksums of the files above (`shasum -a 256 -c --ignore-missing SHA256SUMS`, or `Get-FileHash mcq.exe` on Windows) |

The extension alone is enough for the panel. `mcq` is only needed for agents (and, on macOS/Linux, for printing bills straight to a receipt printer).

### 1. Install the extension

1. Download `MyCleanersHelper-extension-vX.Y.Z.zip` and unzip it into a folder that stays put (for example `Documents\MyCleanersHelper-extension`). Chrome loads the extension from that folder every time it starts, so do not delete it.
2. Open `chrome://extensions` in Chrome.
3. Switch on **Developer mode** (top right).
4. Click **Load unpacked** and pick the unzipped folder: the one that has `manifest.json` in it.
5. **MyCleaners Quick deliver & pay** appears in the list. Make sure it is enabled.

Chrome shows a "developer mode extensions" notice for unpacked extensions. That is expected. The extension id is always `lplikmongifhhekaaddbbpdlbmhemonk` (fixed by the public key in `manifest.json`), so `mcq` finds it on any computer.

**Updating**: unzip the new release over the same folder (replace the files), then click the reload arrow on the extension's card in `chrome://extensions` and reload the portal tab.

### 2. Sign in

Open `https://www.mycleaners.store` and sign in as usual. The extension uses that signed-in session: it never asks for or stores a password, cookie or token. When the portal signs you out, sign in again; nothing else is needed.

**Auto sign-in.** If Chrome has the store's username and password saved, the extension signs in for you on the portal's sign-in page:

1. A banner says *Signing in automatically in 3 s…* and has **Cancel**. Cancel, or typing or clicking in the form, stops it.
2. After 3 s it asks Chrome for the saved login (Chrome's own *auto sign-in*) and submits the portal's own form with it.
3. If Chrome does not hand it over, the extension clicks for you: Chrome only releases a password it filled in after a real click, so the extension sends one through Chrome's `debugger` access (hence that permission), then presses the portal's **Sign in** button. Chrome shows a *"… started debugging this browser"* bar for that second or two; the extension detaches straight after. It never reads the password, only checks that the fields are filled.
4. If that is not possible, the banner shows **Click to sign in**. One click lets Chrome fill in the saved password, and the form is sent. A known cause: a password-manager extension (e.g. Proton Pass) showing its own pop-up on the sign-in page — Chrome does not let one extension work in a page holding another extension's frame. Turn that extension off for `www.mycleaners.store` to get zero-click sign-in.
5. **One try only.** If the portal says the password is wrong (or does not answer), the banner shows the portal's message and auto sign-in pauses until you sign in by hand. A tab opened by `mcq open` may try once more. So a wrong saved password can never lock the account through retries.
6. Turn it off with **Auto sign-in** in the panel's **⚙** menu (on by default).

The extension never stores, logs or sends the password anywhere. It only passes through the portal's own sign-in form, and `mcq` never sees it.

### 3. The Quick deliver & pay page

**Quick deliver & pay** (a lightning-bolt icon in the portal's own icon style) is the first item in the portal's own sidebar, and it is the page that opens when the store dashboard loads. Every portal page (including **Dashboard**) stays one click away in the sidebar. There is no floating button, overlay or keyboard shortcut. See [Using the panel](#using-the-panel).

### 4. ⚙ Agent access

The **⚙** button in the panel's header opens a small menu with the **Agent access** switch. It is **on** after install: agents on this computer can use `mcq`, and every call they make is listed in **Activity** in plain words. Turn it off to refuse all agent calls (`mcq` then exits with `agent_access_off`, 14). The switch only affects `mcq`; the panel always works.

### 5. Printers

- **Bills and cloth tags work without any setup**: they open in the browser print dialog, where you pick the receipt printer or the label printer (55 × 55 mm labels), as with the portal's own printing.
- **macOS / Linux**: `mcq config --printer <queue>` sends bills straight to the receipt printer as RAW ESC/POS, and `mcq config --tag-printer <queue>` sends cloth tags through the label printer's driver, both without a dialog. `lpstat -e` lists the queue names. See [Receipt printer](#receipt-printer) and [Cloth tags](#cloth-tags).
- **Windows**: use the browser print dialog (the default). Direct printing uses CUPS `lp`, which Windows does not have.

### 6. `mcq` (for agents)

**Windows**: download `mcq.exe` and run it once: double-click it, or run it from a terminal. Windows SmartScreen may warn about an unknown publisher (the file is not code-signed): **More info** > **Run anyway**. On its first run it sets itself up for your Windows user, with no admin rights:

- copies itself to `%LOCALAPPDATA%\MyCleanersHelper\mcq.exe`,
- adds that folder to your user `PATH`,
- registers the extension's local helper with Chrome (`HKCU\Software\Google\Chrome\NativeMessagingHosts\com.mycleaners.quick`).

Later runs check and change nothing. Running a newer `mcq.exe` from the download folder replaces the installed copy (close Chrome first if it says the file is in use). Open a **new** terminal (the old one keeps the old `PATH`) and run `mcq status`. `mcq uninstall` removes all of it again: the registry key, the `PATH` entry and the folder.

**macOS / Linux** (Node 18 or newer):

```sh
npm install -g https://github.com/tanmayv/MyCleanersHelper/releases/download/vX.Y.Z/mycleaners-helper-X.Y.Z.tgz
# or the latest code:  npm install -g github:tanmayv/MyCleanersHelper
mcq status
```

There is no separate install step: every `mcq` command registers the Chrome native-messaging host if it is missing and does nothing if it is already there. `mcq uninstall` removes the registration. To use Chromium instead, set `MCQ_BROWSER=chromium` (or `both`). For a Chrome started with `--user-data-dir=DIR`, set `MCQ_CHROME_USER_DATA_DIR=DIR`. The npm package also contains the extension: `mcq status --json` prints its folder (`extensionDir`), which you can load instead of the zip.

If the extension was already loaded before the first `mcq` run, reload it once in `chrome://extensions`. Then `mcq status` should say `ok`. Usage: [`mcq` (for agents)](#mcq-for-agents).

### Troubleshooting

`mcq status` names the first thing that is missing, with a stable code and exit code:

| `mcq status` | Exit | What to do |
|---|---|---|
| `ok` | 0 | Nothing. It also shows the store and the open-order counts. |
| `chrome_not_running` | 10 | Open Chrome and the portal, or run `mcq open` (see [Open Chrome from `mcq`](#open-chrome-from-mcq)). |
| `extension_missing` | 11 | Chrome runs, but the extension's helper is not connected. Check that the extension is loaded and enabled in `chrome://extensions`, then click its reload arrow and reload the portal tab. This is also the answer right after the first `mcq` run, and after an update. A custom Chrome profile (`--user-data-dir`) needs `MCQ_CHROME_USER_DATA_DIR` (macOS/Linux). |
| `helper_not_registered` | 12 | The helper could not be registered. The message says why: on Windows usually *mcq.exe is in use* (close Chrome and run `mcq.exe` again); on macOS/Linux a folder that cannot be written. Running `mcq uninstall` and then `mcq status` starts clean. |
| `not_signed_in` | 13 | Sign in to the portal in Chrome. `mcq open` opens a fresh sign-in page, where auto sign-in (see [Sign in](#2-sign-in)) can sign in with Chrome's saved password. |
| `agent_access_off` | 14 | Agent access is off in the panel's **⚙** menu. Turn it on only if agents should use the portal. |

Other problems:

- **The Quick deliver & pay item is missing from the sidebar**: reload the portal tab. After loading or updating the extension, tabs that were already open keep the old code until they are reloaded.
- **"Manifest file is missing or unreadable" in Load unpacked**: you picked the folder above the unzipped files. Pick the folder that has `manifest.json` in it.
- **`mcq` is not found on Windows**: open a new terminal after the first run, or run `%LOCALAPPDATA%\MyCleanersHelper\mcq.exe` directly.
- **A bill or tag did not print**: without a printer set up, printing opens the browser print dialog in the portal tab; check that the dialog was not closed, and pick the right printer there. `mcq config` shows the configured printers and the queues found.
- `mcq <command> --help` explains every command, and `mcq --help --json` gives the same in machine-readable form.

## Using the panel

- The page lives in the portal's main area. Every portal page stays one click away in the sidebar (including **Dashboard**), and **Quick deliver & pay** brings the page back. When the portal's sidebar is collapsed, the item shows only its icon, like the portal's own items, and its name appears as a tooltip.
- While orders load or refresh, the list shows skeleton rows of the same size as real rows. While Apply runs, each order on the confirm screen shimmers with a spinner until its result arrives. Under *reduce motion*, nothing animates.
- With an empty search the panel lists **all open orders**, newest first. Each row and card shows the order's age from the portal's created time (*25 min ago*, *1 hr ago*, *2 days ago*). An age of 1 day or more is amber. Typing filters the list. **Find**/`Enter` opens a customer, and **×** or `Esc` goes back to the list.
- Challans are shown without leading zeros (*00455* shows as *455*). The portal's own value is still used for every request, in `mcq` output and on the printed bill. Some challan numbers are reused by the store for different orders, so rows also show the customer.
- Search by **challan** (leading zeros optional), **order code**, or **phone** (5 or more digits). A customer with one open order opens with it already selected. With several orders, tap the ones to change.
- For each selected order, choose **Ready for pickup** (the portal's *Ready for Delivery*) or **Delivered**. Then set how it is paid with the order's **Unpaid | Cash | UPI** tracker and the amount next to it (up to the balance; partial payments are fine):
  - **Unpaid** collects nothing: the amount is locked at 0.
  - **Cash** or **UPI** collects the amount that way. Choosing either from Unpaid fills in the full balance.
  - Typing 0 switches to Unpaid.
  - *Delivered* starts as UPI with the full balance. *Ready for pickup* starts as Unpaid.
  - Each order is paid with its own method. The Apply button, the confirm screen and the receipt show the method per order, for example *UPI + Cash* for a mix.
- The portal only allows one status step at a time (for example *Picked up → Processing → Ready for Delivery → Delivered*). The panel walks the steps for you, and the confirm screen shows them. Targets the portal would not accept, such as going backwards, are greyed out.
- **Apply** opens a confirm screen. The plan shown there is frozen, and nothing is sent before **Yes, apply now**. A double click on Apply never skips it.
- The results show each order. A failed payment has **Retry payment**.
- **Print receipt after** (off by default) prints the **bill** for each order paid, or set to Ready for pickup or Delivered, on the receipt printer (see [Receipt printer](#receipt-printer)). If no printer is set up, or the helper or printer is unavailable, the same bill opens in the browser print dialog.
- **Bulk edit** (next to **EN / हिं**) changes many orders at once, across customers:
  - The open-orders list gets checkboxes. Click an order to select or unselect it. **Shift+click** selects every order shown between your last click and this one. Typing in the search box only filters the list; selected orders stay selected.
  - The bar at the bottom shows how many are selected, **Clear selection**, and **Processing**, **Ready to pick up** and **Delivered**.
  - **Delivered** also records each order's full balance as paid by **UPI**. Processing and Ready to pick up collect nothing.
  - Before anything is sent, the selected orders are read again from the portal. Orders already at that status are skipped and listed. If an order would move to an earlier status (*Pending < Processing < Ready for Delivery < Delivered*), a confirm screen lists those orders first. A batch that only moves orders forward applies straight away.
  - Each order walks the portal's own steps one at a time and stops at the first step the portal refuses. The same rules as for a single order apply: status first, then one payment per order with its Idempotency-Key, after re-checking the balance (never more than the balance). Results are listed per order, and a failed payment has **Retry payment**.
  - A bill prints for every order set to Ready to pick up or Delivered.
  - **Print N bills** and **Print N tags** next to the selection count print the selected orders as they are now (see below). *N* counts orders: tags print one label per piece.
- **Print bill** / **Print tag** on each order card, and for a bulk selection, **only print**: they read the orders again and never change status or payment. *Print bill* prints the final bill on the receipt printer. *Print tag* prints the order's cloth (challan) tags, one label per piece, like the portal's **Print Tags** (see [Cloth tags](#cloth-tags)). A short note confirms what was sent and says the status was not changed.
- **On the portal's own order page** (`/store/orders/<id>`), a **Quick update** bar sits above the portal's content. It shows the order's status, balance and customer, and has the same quick update as the page: **Ready for pickup** / **Delivered**, the amount to collect (0 to the balance) with **Unpaid | Cash | UPI**, and **Apply** then **Yes, apply**. The write rules are the same (status first, then one payment with its Idempotency-Key, only if the balance is still what was confirmed). It also has **Print bill** and **Print tag**, which only print. Apply does not print. Closed orders (Delivered, Cancelled) show only the print buttons. The portal page itself shows the change after a reload (the bar offers one).
- **EN / हिं** switches the language and is remembered.
- The **⚙** button in the header opens a small menu with the **Auto sign-in** switch (see [Sign in](#2-sign-in)) and the **Agent access** switch, which allows or blocks `mcq`. Nothing about agents shows on the page itself. **Activity** lists every agent call in plain words (for example *Checked status* or *Delivered + paid ₹410.00 UPI DEMO01-00406*), never as command text.

## `mcq` (for agents)

```text
mcq status                         ok | chrome_not_running | extension_missing | helper_not_registered
                                   | not_signed_in | agent_access_off   (+ open-order counts)
mcq open [--wait SECONDS]          open the store in Chrome (start it if needed), wait until ok
mcq list [--status S] [--limit N]  open orders (S: ready, processing, pending, picked_up, ...)
mcq find <challan|order code|phone>
mcq apply --order <code|challan> [--order ...] [--to ready|delivered|keep]
          [--collect full|<rupees>] [--method upi|cash] [--print] [--dry-run | --confirm]
mcq cancel --order <code|challan> [--order ...] [--reason T] [--dry-run | --confirm]
                                   cancel as the portal does; orders with a payment are refused
mcq print --order <code|challan> [...] [--bill] [--tag] [--text]
                                   bill (default) and/or cloth tags; never changes status/payment
mcq items [--service S] [--search T] [--all]       the price list as item keys (for new orders)
mcq orders list [--status S ...] [--from WHEN] [--to WHEN] [--customer PHONE|NAME|ID]
                [--page N] [--page-size N | --all [--limit N]]     orders of any status, read-only
mcq customers list [--search T] [--page N] [--page-size N | --all [--limit N]]
mcq leads list [--status S ...] [--type T] [--source S] [--search T] [--from WHEN] [--to WHEN]
               [--sort O] [--page N] [--page-size N | --all [--limit N]]   Pickups & Leads
mcq new-order --challan C --name N --phone P --item KEY=QTY [--item KEY=KGkg:PIECES ...]
              [--notes T] [--due YYYY-MM-DD] [--dry-run | --confirm]
mcq new-order --input '<order JSON>'|@order.json|- [--dry-run | --confirm]
mcq import-orders --file orders.json|orders.csv [--format json|csv] [--continue-on-error] [--dry-run | --confirm]
mcq schema new-order|import-orders                  JSON Schema of the input (offline)
mcq config [--printer <queue>|none] [--tag-printer <queue>|none] [--brand T] [--store-name T] [--address T]
mcq uninstall
--json for machine-readable output
--open on any Chrome command: first do what mcq open does
```

| Exit code | Meaning |
|---|---|
| 0 | ok |
| 1 | the command failed (for `apply`: at least one order failed; for `cancel`: an order was refused or failed; for `new-order`/`import-orders`: a row is invalid or failed) |
| 2 | usage error |
| 10 | `chrome_not_running` |
| 11 | `extension_missing`: Chrome is running but the extension's helper is not connected |
| 12 | `helper_not_registered`: the native host could not be registered |
| 13 | `not_signed_in`: signed out of the portal |
| 14 | `agent_access_off`: blocked by the panel's switch |

`apply` is a **dry run unless `--confirm`** is given: it re-reads the orders and prints the exact plan without writing anything. Orders must be named by order code or challan; phone numbers are refused for `apply`. All orders in one apply must belong to one customer. Amounts above the balance are refused, not clamped.

```sh
mcq find 455
mcq apply --order 455 --to delivered --collect full --method upi          # dry run
mcq apply --order 455 --to delivered --collect full --method upi --confirm
```

### Open Chrome from `mcq`

When Chrome is closed, or the portal is not connected or signed out, `mcq open` (or `--open` on any command) gets things going. It does nothing when `mcq status` is already `ok`.

```text
mcq status --open
mcq open: Chrome is not running
mcq open: opened https://www.mycleaners.store/ in Chrome
mcq open: waiting for the extension's helper to connect
mcq open: signed out: waiting for auto sign-in
mcq open: ok
status: ok
```

- It opens only `https://www.mycleaners.store/`, never an address it is given. Chrome starts with `open -a "Google Chrome"` on macOS, `start chrome` on Windows, and `google-chrome` on Linux. With `MCQ_BROWSER=chromium` it starts Chromium instead (`both`: Chrome, then Chromium), and with `MCQ_CHROME_USER_DATA_DIR` it adds `--user-data-dir`.
- When the first check says `chrome_not_running`, `extension_missing` or `not_signed_in`, it opens one portal tab. Then it checks the status every 2 s for up to `--wait` seconds (default 90). Progress lines go to stderr, so `--json` output stays a single object.
- If it is still not `ok` after the wait, it exits with that code (10, 11 or 13) and says what is missing. `helper_not_registered` and `agent_access_off` are reported at once, without waiting.
- Without `--open`, commands never open anything, and the codes and exit codes stay as before.

### Cancel orders

`mcq cancel` cancels orders with the portal's own request (`POST /orders/{id}/cancel` with a reason, `refund: true` and the order's version, as the order page's **Cancel order** sends it). It is a **dry run unless `--confirm`**.

- **An order with any payment recorded is never cancelled by `mcq`** (`has_payments`). Cancel it in the portal by hand, where you see what happens to the payment. `mcq` never records refunds.
- Every other order that is not already cancelled may be cancelled, **delivered included**, as in the portal. Already cancelled orders are skipped (`already_cancelled`).
- Orders are named by order code or challan (any status). Phone numbers are refused, and a challan used by several orders needs the order code.
- Each order is read again just before its cancel request. If it changed since the plan (a payment, an edit), it is not cancelled (`has_payments` or `order_changed`).
- `--reason` sets the reason sent to the portal (default *Cancelled via dashboard*, as the portal sends). Cancelling cannot be undone.

```sh
mcq cancel --order 455                                   # dry run: what would be cancelled, skipped or refused
mcq cancel --order 455 --reason "Customer did not come" --confirm
```

### Re-bill an order at a negotiated price

The portal locks an order's bill when the order is created (`PATCH /orders/{id}/billing` answers *This bill was already given to the customer and cannot be changed*). So when a customer negotiates at delivery, `mcq rebill` **creates the order again with the new bill and cancels the old one**. It is a **dry run unless `--confirm`**.

- **Challan:** the old base challan with the next suffix, matching the paper register: `455` → `455-2` → `455-3`. Re-billing `455-2` gives `455-3`. The suffix is counted over every order with that base (leading zeros and case ignored); gaps are not reused.
- **Same order, new bill:** same customer, items, notes, delivery and due date (today if it has passed). Express and discount stay as they were unless you change them: `--final-total` (the agreed total, solved to an exact discount as in [New orders](#new-orders)), `--discount-percent`, `--discount-amount`, `--express-percent` or `--no-express`. Items are priced from today's price list (warning `price_changed` if a price moved). Typed lines (*Custom Item* such as *JACKET (DC)*, *Custom Home Cleaning*, *Starch Service*) are copied with the same text, quantity and price per unit.
- **Order of writes on `--confirm`:**
  1. Re-read the old order.
  2. Create the new one.
  3. Check that its total is the planned one.
  4. Cancel the old one, with the reason *Re-billed as &lt;new code&gt; (challan &lt;new&gt;)*.
  5. Status, payment and print on the new order, as `mcq apply` does.

  Any failure stops the run. The old order is cancelled only after the new one exists with the right total, so the customer always has an open order. `current` in the output names the order that is valid now.
- **Refused, nothing written:**
  - `has_payments`: the order has a payment.
  - `bill_closed`: the order is delivered or cancelled.
  - `rebill_unsupported_items`: items no longer on the price list, other items without a list price, or a typed line without text or price.
  - `no_bill_change`: the bill would not change.
  - `discount_not_exact`: no discount step gives the asked total.
- `--to keep` (the default) brings the new order back to the old order's status. Use `--to ready` or `--to delivered`, with `--collect full|Rs --method upi|cash` and `--print`, to finish at the counter in one go.

```sh
mcq rebill --order 455 --final-total 300                                          # dry run: old bill, new bill, 455-2, steps
mcq rebill --order 455 --final-total 300 --to delivered --collect full --method upi --print --confirm
```

### Lists: orders, customers, Pickups & Leads

Read-only. Every list answers `--json` with one envelope:

```json
{ "items": [], "page": 1, "pageSize": 25, "total": 487, "hasMore": true, "nextPage": 2, "filters": {}, "calls": 1 }
```

- `--page N --page-size N` (1..100, default 25) picks a page; `nextPage` is the `--page` to ask for next with the same flags, `null` at the end.
- `--all` follows the portal's pages (100 per request) and returns every match as one page, capped by `--limit` (default 1000, max 5000). `hasMore: true` means the cap cut it; `--page 2` gets the next `--limit` rows.
- `--from` / `--to` (orders and leads, on the created time): `YYYY-MM-DD` is a store day in IST (`--to` includes that whole day), an ISO timestamp with a zone, `today`, `yesterday`, `now`, or relative `12h`, `7d`, `2w` (that long ago). `filters.from` / `filters.to` show the exact instants used (from inclusive, to exclusive).
- `mcq orders list --status` takes any status, repeated or comma-separated (`ready` = `ready_for_delivery`, `open` = the six open ones). The portal filters one status per request, so mcq asks once per status and merges newest first; `total` is the sum.
- `--customer`: a 10-digit phone is filtered by the portal (exact match); a `customerId` (uuid) or part of a name is filtered by mcq over every matching order (at most 5000 per status, else `too_many`).
- `mcq leads list`: several `--status` values go in one request; the portal has no time filter for leads, so `--from`/`--to` are applied by mcq.

```sh
mcq orders list --status ready --status processing --from 7d --json
mcq orders list --from 2026-12-01 --to 2026-12-31 --all --json
mcq orders list --customer 9800000001
mcq customers list --search asha
mcq leads list --status new --status contacted --type service_lead
```

### New orders

`mcq new-order` (one order) and `mcq import-orders` (a file, up to 200 orders) create **store walk-in** orders, the way the portal's New Order screen does, including its Extras & Payment step: express with a markup, a discount, payment now and home delivery. By default an order is normal, has no discount, is pay-later and is picked up at the store. Payments can still be recorded later with `mcq apply`. Both are a **dry run unless `--confirm`**. The dry run checks every row against the live price list, the challans already in the portal and the customers, then prints each order's lines, subtotal and bill (discount, express charge, GST and the rupee-rounded total, computed exactly as the portal does) and the grand total. It only reads.

**Items** are an enum taken from the live price list: `mcq items --json` lists each item's `key` (`service/category/name`, e.g. `steam_ironing/men/shirt`; names like *Shirt* exist under several services and categories, so the key is needed), its price and how it is counted:

- `input: "qty"`: per piece. Write `KEY=3`, or in JSON `{ "item": KEY, "qty": 3 }`.
- `input: "kg+pieces"`: laundry by weight. Write `KEY=2.5kg:12` (weight 2.5 kg, 12 garments), or in JSON `{ "item": KEY, "kg": 2.5, "pieces": 12 }`. Price = kg × rate, as in the portal.

An unknown key is refused (`unknown_item`) with the closest keys in `suggestions`. The pricelist id also works as a key. Laundry, dry cleaning and steam ironing items with a list price take `qty` (or `kg` and `pieces`). The portal's **typed items** (*Custom Item*, *Custom Home Cleaning* and *Starch Service*, shown as *typed price* in `mcq items`) take a description and a price per unit instead, in `--input` JSON or a JSON import file (CSV cannot hold them): `{ "item": "custom/custom/custom-item", "qty": 2, "description": "JACKET (DC)", "price": "150" }`. That line is 2 × ₹150, and the bill shows *JACKET (DC)*. A typed item may appear several times with different descriptions (`bad_description`, `bad_price` for missing or wrong values). Other items without a list price are refused (`item_not_supported`, see `mcq items --all`).

**Fields** (`mcq schema new-order` prints the JSON Schema):

| Field | Rule |
|---|---|
| `challan` | required, max 40 characters; refused if any portal order (any status) or an earlier row already has it. Leading zeros and case are ignored when comparing, so `0455` and `455` count as the same challan. |
| `name` | required. If the phone already belongs to a portal customer, that customer is reused **with the portal's name** (warning `name_differs`). |
| `phone` | required, 10-digit Indian mobile; `+91`, a leading `0` and spaces are fine. |
| `items` | 1 to 50 line items, each item at most once. |
| `notes` | optional, max 500 characters. |
| `due` | optional `YYYY-MM-DD` (India), today to +90 days. The default is today + 3, like the portal; today + 1 for express. |
| `express` | optional `yes`/`no` (`--express`). Express with no `express_percent` only moves the due date (warning `express_no_markup`). |
| `express_percent` | express markup 0–100 in steps of 0.1, on the amount after discount, as in the portal. |
| `discount_percent` | 0–100 in steps of 0.1. Give **one** of `discount_percent`, `discount_amount` and `final_total`. |
| `discount_amount` | rupees off (e.g. `50`). mcq picks the percent that takes exactly that much off the rupee-rounded total. |
| `final_total` | the agreed total in whole rupees, at most the total without discount. mcq finds the percent that gives exactly this total. If no 0.1% step reaches it (large GST orders), the row is refused (`discount_not_exact`) with the nearest totals in `nearestPaise`. |
| `discount_reason` | optional, max 200 characters; needs a discount. |
| `pay` | `later` (default), `full`, or rupees paid now (partial). Paying exactly the total counts as `full`. More than the total is refused (`pay_exceeds_total`). |
| `method` | `cash` or `upi`: required when paying now, refused for `later`. |
| `delivery` | `pickup` (default) or `home` (`--home-delivery`). |
| `address` | for `home` only: `"line1\|city\|pincode"` or `"line1\|line2\|city\|pincode"` (6-digit pincode), or in JSON `{ line1, line2?, city, postalCode }`. |

JSON file (`mcq schema import-orders`): an array of orders, or `{ "orders": [...] }`.

```json
[
  { "challan": "1201", "name": "Sample Customer", "phone": "9800000001",
    "items": [ { "item": "steam_ironing/men/shirt", "qty": 3 },
               { "item": "laundry/laundry/wash-and-fold", "kg": 2.5, "pieces": 12 } ],
    "notes": "fold shirts", "due": "2026-12-30" },
  { "challan": "1202", "name": "Second Sample", "phone": "+91 98000 00002",
    "items": [ { "item": "dry_cleaning/men/shirt", "qty": 1 } ] }
]
```

CSV: a header row, then one order per line. Columns: `challan,name,phone,items` (required) and `notes,due,express,express_percent,discount_percent,discount_amount,final_total,discount_reason,pay,method,delivery,address` (optional), in any order. Separate the items with `;`. Quote fields that contain commas.

```csv
challan,name,phone,items,notes,due
1201,Sample Customer,9800000001,steam_ironing/men/shirt=3;laundry/laundry/wash-and-fold=2.5kg:12,fold shirts,2026-12-30
1202,"Verma, Asha",+91 98000 00002,dry_cleaning/men/shirt=1,,
```

```sh
mcq items --search shirt
mcq import-orders --file orders.csv                    # dry run: per-row check + totals, nothing created
mcq import-orders --file orders.csv --confirm --json   # create, after the user agreed
mcq new-order --challan 1203 --name "Sample Customer" --phone 9800000001 --item steam_ironing/men/shirt=2
mcq new-order --challan 1204 --name "Sample Customer" --phone 9800000001 --item dry_cleaning/men/shirt=3 \
  --express --express-percent 25 --final-total 300 --pay 100 --method upi   # express, agreed ₹300, ₹100 paid by UPI
```

**Safety and re-runs**

- **Nothing is created while any row is invalid.** With `--continue-on-error`, the valid rows are created and invalid ones are skipped. Without it, a confirmed import stops at the first failed create, and the remaining rows are reported as `not_run`.
- A challan already in the portal is always refused (`challan_exists`). So **re-running the same file creates nothing new**. To resume an import that stopped part way, re-run it with `--continue-on-error`: the rows already created are refused as `challan_exists`, and the rest are created.
- Each create is checked against the portal for its challan **again just before the write**, so a challan used in the meantime is refused. Each create also carries an `Idempotency-Key` (`mcq-order-<store>-<challan>-<content hash>`), so a retried request does not create a second order.
- Rows are created one at a time, in file order. Each row gets a result: `created` (with `orderCode`, `orderId` and the portal's `totalPaise`), `invalid`, `failed` or `not_run`. Errors carry stable codes (`mcq --help`).
- A bill cannot be changed once the order is created (the portal locks it), so check the dry run's bill before `--confirm`. After creating, mcq compares the portal's total with the expected one and warns if they differ.
- Every call appears in the panel's Activity list ("Checked 3 new orders …, nothing created" / "Created 2 new orders …") and respects the Agent access switch.

## Receipt printer

The final bill is an 80 mm, 48-column ESC/POS receipt that follows the store's existing receipt layout line for line: dotted and solid rules, `Item / Wt/Qty / Rate / Amt` (Wt/Qty prints `-` when the portal has none), `Status: …` and `Bal: Rs. …` on one line, and a small font (Font B) for the address and terms. The **line items print bold + double height** so they are legible. The helper builds the bytes (`extension/core.js`, `billLines` + `escposBytes`) and sends them to the printer **RAW**, so the printer's own solid font is used instead of a page driver's thin rendering. Text is ASCII on code page PC437, so amounts read `Rs.`, not `₹`. Long item names wrap inside the 20-column item field.

```sh
lpstat -e                                    # printer queue names (CUPS)
mcq config --printer <queue>                 # the receipt printer; bills go to `lp -d <queue> -o raw`
mcq config --address "Shop 1, Main Road"     # optional bill header line(s); --store-name overrides the portal's name
mcq config --printer file:$HOME/bill.bin     # dry run: write the bytes to a file, print nothing
mcq config                                   # show the settings and the queues found
mcq print --order 455 --text                 # see a bill without printing
```

Settings live in `~/Library/Application Support/MyCleanersQuick/config.json` (mode `0600`); `MCQ_PRINTER` overrides the printer. Bills print after **Apply** when *Print receipt after* is ticked (or `mcq apply ... --print`), one per order that was paid or set to **Ready for pickup** or **Delivered**, with Paid / Status / Bal read back from the portal afterwards. A Ready bill is usually printed before delivery and shows what is still due. Without a printer, or when `lp` fails, the panel falls back to the browser print dialog and `mcq` reports why.

## Cloth tags

**Print tag** reproduces the portal's own **Print Tags**: one **55 × 55 mm** label per piece (no barcode). Each label has:

- the due date (`DUE: dd/mm (DAY)`, India time)
- the service headline
- the **challan number**, large
- `Piece i of n` and the piece text
- the customer
- a footer with the store label, order code, the first item titles and the created date.

The fields come from `GET /orders/{id}` (`clothTagDetails`, `clothTagLabels`, `challanNumber`, `customerDisplayName`, `promisedDeliveryAt`/`scheduledDeliveryAt`, `isExpress`, `store`, `orderCode`, `items`). `extension/tags.js` builds markup that is byte-identical to the portal's tag builder and uses the portal's print-window styles with `@page { size: 55mm 55mm; margin: 0 }`. This was checked against the portal's own Print Tags output for live orders (read-only) and is pinned by `test/fixtures/tag-golden.json`.

How it prints:

- **Default (no label printer set):** the portal's own method. The tag page opens in the browser print dialog from the portal tab, where you pick the label printer (e.g. a 4-inch 203 dpi thermal-transfer printer with 55 × 55 mm labels).
- **`mcq config --tag-printer <queue>`:** the helper renders the same labels as a 55 × 55 mm PDF (`helper/tagpdf.js`, Helvetica Bold) and sends it with `lp -d <queue> -o media=Custom.55x55mm`, through the printer's own driver. No raw TSPL/EPL is sent: raw label commands are not used until they have been verified on the store's printer. `MCQ_TAG_PRINTER` overrides the setting. `file:/abs/path.pdf` writes the PDF instead (dry run).

```sh
mcq print --order 455 --tag --text          # see the tag text, print nothing
mcq config --tag-printer file:$HOME/tags.pdf  # dry run: write the PDF
mcq print --order 455 --tag                 # one label per piece
mcq print --order 455 --bill --tag          # both
```

## How it works

```mermaid
flowchart LR
  CLI["mcq CLI"] -->|"HTTP 127.0.0.1 + token"| H["helper/host.js (native host)"]
  H <-->|"native messaging"| SW["extension service worker"]
  SW <--> CS["content script + panel (portal tab)"]
  CS -->|"same-origin fetch, your session"| API["portal /api/v1"]
  SW -.->|"no portal tab open"| API
  H -->|"final bill, lp -o raw"| P["receipt printer"]
  H -.->|"cloth tags PDF, lp -o media=Custom.55x55mm"| L["label printer"]
```

- `extension/core.js`: the pure logic (lookup, amount clamp, status steps, plan, executor, receipt). The panel, the agent commands and the tests all use it.
- `extension/panel.js`: the Shadow-DOM panel, so the portal's own styles are untouched.
- `extension/portal.js`: the sidebar item and the page in the portal's `<main>`. It never moves or removes the portal's (React) nodes. It adds one list item and its own page host, hides the portal page with an attribute-keyed stylesheet while ours shows, and re-adds both after the portal re-renders.
- `extension/orderbar.js`: the Quick update bar on the portal's order page. It inserts one host at the top of `<main>`, uses the same `Core.buildPlan` / `Core.executePlan` as the page, and follows SPA navigation.
- `extension/tags.js`: the cloth-tag model and portal-identical markup, plus `printOnly`, the read-only print path shared by the cards, the bulk bar, the order bar and `mcq print`.
- `extension/orders.js`: new orders. It holds the item enum, the row checks, duplicate challans, the `POST /orders/walk-in` body and the create loop (pure, tested in `test/orders.test.js`). `cli/orders-input.js` turns flags, JSON and CSV into its rows.
- `extension/lists.js`: the read-only lists (`mcq orders|customers|leads list`): time ranges, status fan-out and merge, client-side filters and the page window over the portal's paged endpoints (pure, tested in `test/lists.test.js` against the stub portal in `test/listportal.js`).
- `extension/agent.js`: the `mcq` commands. They run in the portal tab when one is open, otherwise in the service worker.
- `helper/host.js`: started by Chrome when the extension connects.
- `helper/print.js`: RAW printing of final bills, the cloth-tag PDF job (`helper/tagpdf.js`) and the `mcq config` settings.
- `helper/register.js`: the native-host registration (macOS/Linux; on Windows it hands over to `helper/winstall.js`).
- `helper/winstall.js`: the Windows first-run install of `mcq.exe` (copy, user `PATH`, Chrome registry key) and its uninstall.
- `cli/`: `mcq`. `cli/mcq.js` `run()` is also the entry of `mcq.exe`: started by Chrome with the extension's origin as its argument, it runs the helper instead of the CLI.
- `scripts/build-exe.js`: bundles `cli/mcq.js` and its files into one script and builds the single executable with `node --build-sea`. `scripts/set-version.js`: stamps a release version into `package.json` and `extension/manifest.json`.

### Portal endpoints used

| Call | Use |
|---|---|
| `GET /api/v1/orders/store?status=S&page&pageSize` (≤100) | open orders, one query per open status |
| `GET /api/v1/orders/store?status&from&to&customerPhone&page&pageSize` | `mcq orders list`. One `status` per request (unknown → 400). `from` inclusive, `to` exclusive, ISO instants (a bare date is UTC midnight, so mcq always sends full instants). `customerPhone` is the exact 10-digit number (`+91…` or a prefix matches nothing). `pageSize` > 100 → 400. Newest first. Reply `data: { items, pagination: { page, pageSize, total } }`. A `customerId` parameter is ignored by the portal, so mcq filters that itself. |
| `GET /api/v1/orders/store/customers?search&page&pageSize` | `mcq customers list` (and the phone check for new orders). `search` matches name or phone; `pageSize` > 100 is clamped to 100. Newest last order first. Reply `data: [{ name, phone, lastOrderAt, orderCount, addresses }]` + top-level `pagination: { page, pageSize, total, totalPages }`; no customer id. |
| `GET /api/v1/leads?statuses&type&source&search&sort&page&pageSize` | `mcq leads list` (Pickups & Leads). `statuses` is comma-separated (`new`, `contacted`, `confirmed`, `converted`, `lost`); `type` `service_lead` \| `query_lead` \| `franchise_lead`; `source` `ivr_call` \| `whatsapp` \| `google_website` \| `social_media` \| `chatbot` \| `app` \| `other`; `sort` `created_desc` \| `created_asc` \| `pickup_asc`; unknown values and `pageSize` > 100 → 400. No time filter (`from`/`to` are ignored; only the xlsx export `/reports/leads` takes them). Reply `data: [lead]` + top-level `pagination`. |
| `GET /api/v1/orders/search?q=` | challan / order code / name / phone search |
| `GET /api/v1/orders/{id}` | fresh read before every write |
| `PATCH /api/v1/orders/{id}/status` `{toStatus, version}` | one status step |
| `POST /api/v1/orders/{id}/payments` `{method: "upi"\|"cash", amountInPaise}` + `Idempotency-Key` | one payment |
| `GET /api/v1/store/me` | store name for the receipt header; store id, code and GST mode for new orders |
| `GET /api/v1/stores/{storeId}/active-pricelist` | price list: the item enum for new orders |
| `GET /api/v1/orders/store/customers?search=<phone>` | existing customer for a phone (reuse) |
| `GET /api/v1/orders/store?page&pageSize` (no status, ≤100) | every order's challan, for duplicate checks. Search can't be used for this: it needs 2+ characters, returns at most 50 rows and also matches names and phones. |
| `POST /api/v1/orders/walk-in` + `Idempotency-Key` | create one order. Body as the portal's New Order screen sends it: `items[{serviceItemId, quantity}` or per kg `{serviceItemId, quantity: 1, estimatedQuantity, garmentCount}]`, `challanAutoAssign: false`, `challanNumber`, `orderMode`/`pickupMode: "walk_in"`, `scheduledDeliveryAt` (due date 18:00 IST), `serviceTypes`, `serviceType`, `walkInCustomer{name, phone}`, `deliveryPreference: "pickup"`, `express{enabled: false}`, `payment{method: "cash", mode: "pay_later"}`, `notes?`, `gstMode?` (GST stores only) |
| `POST /api/v1/auth/refresh` | the portal's own session refresh, at most once after a 401 |

Requests send `credentials: "include"` and the portal's `x-app-client: store` header, exactly like the portal itself. This is a private API, so responses are checked strictly, and anything unexpected stops the action with a clear error.

## Safety

- **No credentials handled**: the browser attaches the portal's httpOnly session cookie. The extension never reads, stores or logs cookies or tokens. Auto sign-in hands Chrome's saved login straight to the portal's own sign-in form and keeps nothing; only a *paused after a failed try* flag (a time, no credential) is stored.
- **Writes**: status steps first, each after a fresh read and only if the portal currently lists that transition. Then **one payment per order**, after re-reading the balance. A payment goes through only if the balance is still what was confirmed. It is never more than the balance, and its `Idempotency-Key` (`mcq-<order>-<amount>-<balance>`) makes a retry or double click record it only once. A failed step stops that order's payment. Partial failures are listed per order.
- **Helper**: listens on `127.0.0.1` only, on a random port, with a random 256-bit token. It refuses requests with a browser `Origin` or a foreign `Host` header (DNS rebinding) and bodies over 512 KB (room for an import of 200 orders). The discovery file `~/Library/Application Support/MyCleanersQuick/endpoint.json` is mode `0600` in a `0700` folder and is removed when Chrome disconnects. `mcq` refuses to use it if others can read it. On Windows it is `%LOCALAPPDATA%\MyCleanersHelper\endpoint.json`, inside the user's own profile.
- **Windows install**: per user only (`HKCU`, `%LOCALAPPDATA%`), no admin rights, nothing outside those two places, all of it removed by `mcq uninstall`.
- **Agent switch** off: every agent call is refused (`agent_access_off`), and the attempt is logged in Activity.

## Development

```sh
npm test                                              # node --test test/*.test.js
MCQ_UPDATE_GOLDEN=1 npm test                          # only after a deliberate bill layout change; review the diff
node test/fuzz/run.mjs --cdp http://127.0.0.1:9222    # fuzz the real panel against a fake portal
node test/fuzz/run.mjs --serve                        # or open the printed URL in any Chrome
node test/fuzz/run.mjs --cdp http://127.0.0.1:9222 --page /test/portal/shell.html --seeds 1   # sidebar/page integration
node test/fuzz/run.mjs --cdp http://127.0.0.1:9222 --page /test/portal/order.html --seeds 1   # order-page Quick update bar
node test/portal/login-run.mjs                          # auto sign-in on a fake sign-in page (own headless Chrome, real clicks/keys)
node scripts/build-exe.js --out dist/mcq                # single executable (needs an official Node >= 25.5 build with SEA)
node test/exe-smoke.js dist/mcq                         # its smoke test (the full Windows install test runs in CI)
```

### Releases

`.github/workflows/release.yml` runs the tests and builds everything on every push to `main` and every pull request, including `mcq.exe` and its install/uninstall smoke test on `windows-latest`. Pushing a tag `vX.Y.Z` also stamps that version into the package and the extension manifest and publishes a GitHub Release with the extension zip, `mcq.exe`, the npm `.tgz` and `SHA256SUMS`:

```sh
node scripts/set-version.js v0.2.0 && git commit -am "v0.2.0" && git tag v0.2.0
git push git@github.com:tanmayv/MyCleanersHelper.git main v0.2.0   # SSH: pushes that touch .github/workflows need it
```

`test/portal/order.html` runs the bar on a fake order page. It checks placement at the top of `<main>`, that the info line matches the portal, the defaults, Apply → confirm (a double click never skips it, an edit drops it), a partial cash payment (status step, then one payment with an Idempotency-Key), Print bill / Print tag with no writes, closed orders, SPA navigation and re-renders, a balance changed after confirming (nothing is paid), hiding behind our page, and Hindi. `?shot=en|hi` only shows the bar, for screenshots.

`test/portal/shell.html` mimics the portal's backoffice layout (sidebar `nav#backoffice-sidebar-nav`, `<main>`, a router that re-renders like React). It checks the following:

- Our page opens by default on `/store`.
- The portal's own links (including Dashboard) show the portal pages, and our item brings our page back.
- The item and page come back after a re-render.
- The label follows the language.
- There is no launcher, overlay, shortcut or bottom padding strip under the Apply bar.
- Order ages are shown and turn amber at 1 day.

The fuzz harness (`test/fuzz/fuzz.html`) mounts the real panel (`extension/panel.js`) on an in-memory fake portal (`test/fakeportal.js`, synthetic data only) with injected failures: payment errors, lost replies, races and status errors. After every random action it checks the invariants: no write outside confirm/retry, no overpayment or duplicate payment, no transition the portal would reject, totals, receipt, layout and language. Print bill / Print tag (per card and bulk) must change nothing, run once and print exactly the chosen orders (one bill per order, one tag per piece). New orders arrive at the counter during a run, so long runs keep exercising writes. Options: `--seeds 1,2,3 --steps 4000 --faults 0.2`. `design/mock/` holds the approved UI mock and its original fuzz harness.
