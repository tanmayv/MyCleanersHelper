/* Cloth tags (challan tags), as the portal's own "Print Tags" button prints them on the label printer.
 * Pure logic shared by the extension, the helper and the Node tests: no DOM, no chrome.*, no network.
 *
 * How the portal does it (read from its order page bundle, Dec 2026): one 55 x 55 mm label per piece of the order
 * (clothTags[]), each built from the order as GET /orders/:id returns it, joined into a page with `@page { size: 55mm
 * 55mm; margin: 0 }` and printed with the browser's print dialog (the label printer's driver does the rest).
 * tagModels() reproduces the content of every label; tagLabelHtml() lays one out with the portal's exact markup and
 * styles; tagDocHtml() is the printable page. The helper draws the same models as a PDF (helper/tagpdf.js). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./core.js'));
  else root.MCQTags = factory(root.MCQCore);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Core) {
  'use strict';
  const { McqError } = Core;

  const SIZE_MM = 55;
  const FONT_STACK = "Arial, 'Helvetica Neue', Helvetica, sans-serif";
  const MAX_TAGS = 500;            // per order (the largest live order seen had 200 pieces)
  const str = v => (v == null ? '' : String(v));

  /* ---------- Fields, as the portal derives them ---------- */
  // Date line: 'DUE: dd/mm (MON)' from the promised/scheduled delivery, else 'DATE: ...' from the order date.
  // The store is in India, so the day is taken in India time (the portal uses the browser's zone, which is IST there).
  function dueLine(due, created) {
    const v = due || created;
    if (!v) return '';
    const t = new Date(v);
    if (Number.isNaN(t.getTime())) return '';
    const d = new Date(t.getTime() + 330 * 60000);
    const day = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'][d.getUTCDay()];
    const dm = `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    return `${due ? 'DUE' : 'DATE'}: ${dm} (${day})`;
  }
  const customerText = s => str(s).replace(/^Customer:\s*/i, '').trim() || 'Walk-in';
  // '#<challan>' in a size that fits; the portal's challanNumber as is (leading zeros kept).
  function challanLine(c) {
    const t = str(c).trim();
    if (!t) return { text: '#N/A', fontSize: '12pt' };
    let n = '#' + t;
    const fontSize = n.length <= 7 ? '17pt' : n.length <= 10 ? '15pt' : n.length <= 13 ? '13.5pt' : '12pt';
    if (n.length > 23) n = n.slice(0, 22) + '…';
    return { text: n, fontSize };
  }
  // The badge line: '— <badge> —' (or the piece text when there is no badge), ' · EXPRESS' added for express orders.
  function headline(badge, text, express) {
    const x = express ? ' · EXPRESS' : '';
    if (badge) {
      const t = badge + x, d = `— ${t} —`;
      if (d.length <= 23) return { text: d, fontSize: '8.5pt' };
      if (d.length <= 26) return { text: d, fontSize: '7.5pt' };
      return { text: t.length > 30 ? t.slice(0, 29) + '…' : t, fontSize: t.length <= 26 ? '8pt' : t.length <= 30 ? '7.5pt' : '7pt' };
    }
    if (!text) return null;
    const t = text + x, d = `— ${t} —`;
    if (d.length <= 20) return { text: d, fontSize: '8.5pt' };
    return { text: t.length > 30 ? t.slice(0, 29) + '…' : t, fontSize: t.length <= 26 ? '8.5pt' : t.length <= 30 ? '8pt' : '7.5pt' };
  }
  // Store name without the brand prefix ('MyCleaners Demo Town' -> 'Demo Town'), else the city, else the name.
  function storeLabel(name, city) {
    const n = str(name).trim(), c = str(city).trim(), short = n.replace(/^my\s?cleaners(?:\s+|$)/i, '').trim();
    return short || c || n;
  }
  function footer(storeName, storeCity, orderCode, storeCode) {
    const s = storeLabel(storeName, storeCity), code = str(orderCode).trim() || str(storeCode).trim().toUpperCase();
    if (!s && !code) return [];
    if (!s) return [{ text: code, fontSize: '9pt' }];
    const up = s.toUpperCase();
    const lines = [{ text: s.length > 29 ? up.slice(0, 28) + '…' : up, fontSize: s.length <= 22 ? '9pt' : s.length <= 26 ? '8pt' : '7pt' }];
    if (code) lines.push({ text: code, fontSize: '9pt' });
    return lines;
  }
  const sameWords = (a, b) => a.trim().replace(/\s+/g, ' ').toLowerCase() === b.trim().replace(/\s+/g, ' ').toLowerCase();
  // An order line's title as the order page shows it (custom / starch lines are titled by their note).
  function itemTitle(i) {
    const si = (i && i.serviceItem) || {}, name = str(si.name).trim(), notes = str(i && i.notes).trim();
    const byNote = (si.service === 'home_cleaning' && name.includes('Custom Home Cleaning')) || (si.service === 'custom' && name.includes('Custom Item')) || si.service === 'starch';
    return byNote && notes ? notes : (str(si.item).trim() || name || 'Item');
  }

  /* ---------- Models ---------- */
  /* tagModels(rawOrder, { store }) -> [label]. rawOrder is GET /orders/:id; store (optional) overrides its store fields.
   * label: { v:1, code, challan, piece:'Piece i of n', due, headline, challanLine, text, customer, footer } where the
   * text parts are { text, fontSize } (fontSize in pt, as the portal sets it). No tags when the order has none. */
  function tagModels(raw, { store } = {}) {
    if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string') throw new McqError('bad_response', 'Unexpected order data from the portal');
    const tags = Array.isArray(raw.clothTags) && raw.clothTags.length ? raw.clothTags : raw.tagCode ? [raw.tagCode] : [];
    if (tags.length > MAX_TAGS) throw new McqError('too_many_tags', `Order has ${tags.length} tags; at most ${MAX_TAGS} per print`);
    const details = Array.isArray(raw.clothTagDetails) ? raw.clothTagDetails : [];
    const labels = Array.isArray(raw.clothTagLabels) ? raw.clothTagLabels : [];
    const st = { ...(raw.store || {}), ...(store || {}) };
    const summary = (Array.isArray(raw.items) ? raw.items : []).slice(0, 3).map(itemTitle).join(', ');
    const due = dueLine(raw.promisedDeliveryAt || raw.scheduledDeliveryAt, raw.createdAt);
    const customer = customerText(raw.customerDisplayName || 'Customer');
    const foot = footer(st.name, st.city, raw.orderCode, st.code);
    const code = String(raw.orderCode || raw.tagCode || raw.orderNumber || raw.id);
    return tags.map((_, k) => {
      const d = details[k] && typeof details[k] === 'object' ? details[k] : null;
      const fallback = labels[k] != null ? labels[k] : tags.length === 1 ? (summary || 'Item') : `Item ${k + 1}`;
      const badge = d ? str(d.badge).trim() || null : null;
      const text = (d ? str(d.text) : str(fallback)).trim();
      const idx = d && d.pieceIndex != null ? d.pieceIndex : k + 1, total = d && d.pieceTotal != null ? d.pieceTotal : tags.length;
      return {
        v: 1, code, challan: str(raw.challanNumber),
        due,
        headline: headline(badge, text, !!raw.isExpress),
        challanLine: challanLine(raw.challanNumber),
        piece: `Piece ${idx} of ${total}`,
        text: badge && text && !sameWords(text, badge) ? { text, fontSize: text.length > 24 ? '8.5pt' : '9.5pt' } : null,
        customer: { text: customer, fontSize: customer.length > 20 ? '8.5pt' : '9.5pt' },
        footer: foot,
      };
    });
  }

  /* ---------- Portal markup (byte-for-byte what its Print Tags builds for the same order) ---------- */
  const escHtml = s => str(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
  const div = (text, style) => `<div style="${style}">${escHtml(text)}</div>`;
  function tagLabelHtml(m) {
    const out = [];
    if (m.due) out.push(div(m.due, 'font-size:9pt;font-weight:800;letter-spacing:0.2px;line-height:1.1;width:100%'));
    if (m.headline) out.push(div(m.headline.text, `font-size:${m.headline.fontSize};font-weight:800;letter-spacing:0.6px;line-height:1.1;width:100%;margin:0.5mm 0;white-space:nowrap;overflow:hidden`));
    out.push(div(m.challanLine.text, `font-size:${m.challanLine.fontSize};font-weight:900;letter-spacing:0.5px;line-height:1;width:100%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis`));
    out.push(div(m.piece, 'font-size:10pt;font-weight:800;letter-spacing:0.3px;line-height:1;margin-top:1mm'));
    if (m.text) out.push(div(m.text.text, `font-size:${m.text.fontSize};font-weight:700;line-height:1.15;max-height:2.4em;overflow:hidden;word-break:break-word;width:100%`));
    out.push(div(m.customer.text, `font-size:${m.customer.fontSize};font-weight:700;line-height:1.15;max-height:2.3em;overflow:hidden;word-break:break-word;width:100%`));
    (m.footer || []).forEach((l, i) => out.push(div(l.text, `font-size:${l.fontSize};font-weight:800;letter-spacing:0.3px;line-height:${i === 0 ? 1.15 : 1};width:100%;white-space:nowrap;overflow:hidden${i === 0 ? ';margin-top:0.5mm' : ''}`)));
    return `<div class="tag-label" style="width:55mm;height:55mm;box-sizing:border-box;padding:2mm 4mm 1mm;font-family:${FONT_STACK};overflow:hidden;page-break-after:always;display:flex;flex-direction:column;align-items:center;justify-content:space-between;text-align:center;background:#fff;color:#000">`
      + out.join('') + '<div style="width:100%;border-bottom:1.5px dashed #000;margin-top:0.5mm"></div></div>';
  }

  // The print page: the portal's tag window styles plus its 55 x 55 mm @page rule, labels one per page.
  function tagDocHtml(models, title = 'MyCleaners Garment Tags') {
    const S = SIZE_MM;
    return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=${S}mm, initial-scale=1" />
    <title>${escHtml(title)}</title>
    <style id="print-base-styles">
      * { box-sizing: border-box; }
      html, body { margin: 0; padding: 0; width: ${S}mm; max-width: ${S}mm; background: #ffffff !important; color: #000000 !important;
        font-family: ${FONT_STACK}; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
      #print-root { width: ${S}mm; max-width: ${S}mm; margin: 0; padding: 0; background: #ffffff !important; color: #000000 !important; }
      .tag-label { width: ${S}mm; height: ${S}mm; max-width: ${S}mm; max-height: ${S}mm; box-sizing: border-box; padding: 2mm 4mm 1mm;
        display: flex; flex-direction: column; align-items: center; justify-content: space-between; overflow: hidden;
        background: #ffffff !important; color: #000000 !important; page-break-after: always; break-after: page; page-break-inside: avoid; break-inside: avoid; }
      .tag-label:last-child { page-break-after: auto; break-after: auto; }
      @media screen { body { background: #f5f5f4; } }
    </style>
    <style id="dynamic-print-page-size">
      @page { size: ${S}mm ${S}mm; margin: 0; }
      @media print {
        html, body { width: ${S}mm !important; height: ${S}mm !important; margin: 0 !important; padding: 0 !important; }
        .tag-label { page-break-after: always; break-after: page; }
        .tag-label:last-child { page-break-after: auto; break-after: auto; }
      }
    </style>
  </head>
  <body>
    <div id="print-root">${models.map(tagLabelHtml).join('')}</div>
  </body>
</html>`;
  }

  // Plain-text view for `mcq print --tag --text`: one block per label, lines centred in 32 columns.
  const TW = 32;
  const centre = s => { s = str(s).slice(0, TW); return ' '.repeat(Math.max(0, Math.floor((TW - s.length) / 2))) + s; };
  const tagLines = m => [m.due, m.headline && m.headline.text, m.challanLine.text, m.piece, m.text && m.text.text, m.customer.text, ...(m.footer || []).map(l => l.text)].filter(Boolean);
  const tagText = models => models.map(m => [...tagLines(m).map(centre), '-'.repeat(TW)].join('\n')).join('\n');

  // Light shape check before printing (the models come from our own extension; keep sizes bounded).
  function checkTag(m) {
    const part = p => p && typeof p.text === 'string' && p.text.length <= 120 && typeof p.fontSize === 'string' && /^\d+(\.\d+)?pt$/.test(p.fontSize);
    if (!m || m.v !== 1 || typeof m.piece !== 'string' || typeof m.due !== 'string' || !part(m.challanLine) || !part(m.customer)
      || (m.headline && !part(m.headline)) || (m.text && !part(m.text)) || !Array.isArray(m.footer) || m.footer.length > 2 || !m.footer.every(part)) {
      throw new McqError('bad_tag', 'Bad tag data');
    }
  }

  /* ---------- Print only (bill or tags): reads orders, never changes status or payment ---------- */
  const READ_PARALLEL = 4, BILLS_PER_JOB = 20, MAX_ORDERS = 200;
  /* printOnly(deps, kind, ids) -> { kind, orders, sent, via, printer, error, failed:[{ id, error }] }
   * deps: { api: { getOrderRaw(id) }, printBills(bills) -> { via, printer?, error? }, printTags(tags) -> same, store? }
   * kind 'bill': the final bill of each order as the portal has it now (Core.billModel), in jobs of 20.
   * kind 'tag': every cloth tag of each order (tagModels), in one job. Only api.getOrderRaw is ever called:
   * no status change, no payment, whatever the order's state. */
  async function printOnly(deps, kind, ids) {
    if (kind !== 'bill' && kind !== 'tag') throw new McqError('bad_args', 'Print kind must be bill or tag');
    const list = [...new Set((ids || []).map(String))];
    if (!list.length) throw new McqError('empty_plan', 'No orders to print');
    if (list.length > MAX_ORDERS) throw new McqError('too_many_orders', `At most ${MAX_ORDERS} orders per print`);
    const raws = new Array(list.length), failed = [];
    let next = 0;
    const worker = async () => {
      while (next < list.length) {
        const k = next++;
        try { raws[k] = await deps.api.getOrderRaw(list[k]); } catch (e) { failed.push({ id: list[k], error: (e && e.message) || String(e) }); }
      }
    };
    await Promise.all(Array.from({ length: Math.min(READ_PARALLEL, list.length) }, worker));
    const got = raws.filter(Boolean), storeName = deps.store && deps.store.storeName;
    const res = { kind, orders: got.length, sent: 0, via: null, printer: null, error: null, failed };
    if (kind === 'bill') {
      const bills = [];
      for (const r of got) { try { bills.push(Core.billModel(r, { storeName })); } catch (e) { failed.push({ id: r.id, error: e.message }); } }
      for (let i = 0; i < bills.length; i += BILLS_PER_JOB) {
        const chunk = bills.slice(i, i + BILLS_PER_JOB), p = await deps.printBills(chunk);
        res.via = res.via || p.via || null; res.printer = res.printer || p.printer || null; res.error = res.error || p.error || null;
        if (p.via) res.sent += chunk.length;
      }
    } else {
      const tags = [];
      for (const r of got) { try { tags.push(...tagModels(r)); } catch (e) { failed.push({ id: r.id, error: e.message }); } }
      res.labels = tags.length;
      if (tags.length) {
        const p = await deps.printTags(tags);
        res.via = p.via || null; res.printer = p.printer || null; res.error = p.error || null;
        if (p.via) res.sent = tags.length;
      }
    }
    return res;
  }

  return { SIZE_MM, MAX_TAGS, FONT_STACK, dueLine, customerText, challanLine, headline, storeLabel, footer, itemTitle,
    tagModels, tagLabelHtml, tagDocHtml, tagLines, tagText, checkTag, printOnly };
});
