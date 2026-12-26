/* Cloth tags as a PDF, one 55 x 55 mm page per label, for printing through a label printer's own driver (CUPS queue).
 * Draws the label models of extension/tags.js with the portal's layout: a centred column (padding 2/4/1 mm, items
 * spread with space-between), bold sans-serif text in the portal's sizes, a dashed rule at the bottom.
 * Not RAW TSPL/EPL: the driver rasterises the page, as it does for the portal's browser print.
 * No dependencies; output is deterministic (no dates), so tests can compare bytes. */
'use strict';

const MM = 72 / 25.4;
const PAGE = 55 * MM;
const PAD = { top: 2 * MM, side: 4 * MM, bottom: 1 * MM };
const PX = 0.75;                                   // CSS px -> pt
const ASCENT = 0.905, DESCENT = 0.212;             // Arial / Helvetica vertical metrics (em)

// Helvetica-Bold advance widths (1/1000 em) for WinAnsi 32..126 (Adobe core font metrics; Arial matches them).
const W = [278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611,
  975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556,
  333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611,
  611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584];
const EXTRA = { '—': [0x97, 1000], '–': [0x96, 556], '·': [0xb7, 278], '…': [0x85, 1000], '’': [0x92, 278], '‘': [0x91, 278], '“': [0x93, 500], '”': [0x94, 500] };

// Text -> WinAnsi codes (accents dropped, anything else '?').
function codes(s) {
  const out = [];
  for (const ch of String(s).normalize('NFKD').replace(/[\u0300-\u036f]/g, '')) {
    const c = ch.charCodeAt(0);
    if (c >= 32 && c <= 126) out.push(c);
    else if (EXTRA[ch]) out.push(EXTRA[ch][0]);
    else if (/\s/.test(ch)) out.push(32);
    else out.push(63);
  }
  return out;
}
const width1 = c => (c >= 32 && c <= 126 ? W[c - 32] : (Object.values(EXTRA).find(e => e[0] === c) || [0, 556])[1]);
const widthOf = (cs, size, ls) => cs.reduce((a, c) => a + width1(c) * size / 1000 + ls, 0);

// Wrap codes into lines no wider than max (words first, long words split), at most `rows` lines.
function wrap(cs, size, ls, max, rows) {
  const words = []; let cur = [];
  for (const c of cs) { if (c === 32) { if (cur.length) words.push(cur); cur = []; } else cur.push(c); }
  if (cur.length) words.push(cur);
  const lines = []; let line = [];
  const fits = l => widthOf(l, size, ls) <= max + 0.01;
  for (let w of words) {
    const cand = line.length ? [...line, 32, ...w] : w;
    if (fits(cand)) { line = cand; continue; }
    if (line.length) { lines.push(line); line = []; }
    while (!fits(w)) { let k = w.length - 1; while (k > 1 && !fits(w.slice(0, k))) k--; lines.push(w.slice(0, k)); w = w.slice(k); }
    line = w;
  }
  if (line.length || !lines.length) lines.push(line);
  return lines.slice(0, rows);
}
// One line, cut to fit (nowrap + overflow hidden); `ellipsis` ends a cut line with '…' (text-overflow: ellipsis).
function clip(cs, size, ls, max, ellipsis) {
  if (widthOf(cs, size, ls) <= max + 0.01) return cs;
  const tail = ellipsis ? [0x85] : [];
  let k = cs.length;
  while (k > 0 && widthOf([...cs.slice(0, k), ...tail], size, ls) > max) k--;
  return [...cs.slice(0, k), ...tail];
}

const pt = s => parseFloat(String(s));
// The label's blocks, top to bottom: { lines:[codes], size, lh (line height pt), ls (letter spacing pt), mt, mb }.
function blocks(m) {
  const inner = PAGE - 2 * PAD.side, B = [];
  const one = (text, size, lhEm, lsPx, mt = 0, mb = 0, ellipsis = false) => B.push({ lines: [clip(codes(text), size, lsPx * PX, inner, ellipsis)], size, lh: size * lhEm, ls: lsPx * PX, mt, mb });
  const two = (text, size, lhEm) => B.push({ lines: wrap(codes(text), size, 0, inner, 2), size, lh: size * lhEm, ls: 0, mt: 0, mb: 0 });
  if (m.due) one(m.due, 9, 1.1, 0.2);
  if (m.headline) one(m.headline.text, pt(m.headline.fontSize), 1.1, 0.6, 0.5 * MM, 0.5 * MM);
  one(m.challanLine.text, pt(m.challanLine.fontSize), 1, 0.5, 0, 0, true);
  one(m.piece, 10, 1, 0.3, 1 * MM);
  if (m.text) two(m.text.text, pt(m.text.fontSize), 1.15);
  two(m.customer.text, pt(m.customer.fontSize), 1.15);
  (m.footer || []).forEach((l, i) => one(l.text, pt(l.fontSize), i === 0 ? 1.15 : 1, 0.3, i === 0 ? 0.5 * MM : 0));
  return B;
}

const num = v => (Math.round(v * 1000) / 1000).toString();
const pdfStr = cs => '(' + cs.map(c => (c === 40 || c === 41 || c === 92 ? '\\' + String.fromCharCode(c) : c < 32 || c > 126 ? '\\' + c.toString(8).padStart(3, '0') : String.fromCharCode(c))).join('') + ')';

// PDF content stream for one label (origin bottom-left, y up).
function pageContent(m) {
  const B = blocks(m), rule = { h: 1.5 * PX, mt: 0.5 * MM };
  const used = B.reduce((a, b) => a + b.mt + b.mb + b.lh * b.lines.length, 0) + rule.mt + rule.h;
  const avail = PAGE - PAD.top - PAD.bottom;
  const gap = Math.max(0, (avail - used) / B.length);           // space-between over B.length + 1 items (rule last)
  const ops = ['BT'];
  let y = PAGE - PAD.top;                                       // top of the next block's margin box
  for (const b of B) {
    y -= b.mt;
    for (const l of b.lines) {
      const base = y - ((b.lh - (ASCENT + DESCENT) * b.size) / 2 + ASCENT * b.size);
      const w = widthOf(l, b.size, b.ls) - (l.length ? b.ls : 0);  // no spacing after the last glyph when centring
      const x = Math.max(PAD.side, (PAGE - w) / 2);
      ops.push(`/F1 ${num(b.size)} Tf ${num(b.ls)} Tc 1 0 0 1 ${num(x)} ${num(base)} Tm ${pdfStr(l)} Tj`);
      y -= b.lh;
    }
    y -= b.mb + gap;
  }
  ops.push('ET');
  y -= rule.mt;
  const ry = Math.max(PAD.bottom + rule.h / 2, y - rule.h / 2);
  ops.push(`${num(rule.h)} w [${num(3 * rule.h)} ${num(2 * rule.h)}] 0 d ${num(PAD.side)} ${num(ry)} m ${num(PAGE - PAD.side)} ${num(ry)} l S`);
  return ops.join('\n') + '\n';
}

/* tagPdf(models) -> Buffer: a PDF 1.4 file, one page per label. */
function tagPdf(models) {
  if (!Array.isArray(models) || !models.length) throw Object.assign(new Error('Nothing to print'), { code: 'bad_tag' });
  const objs = [];                                     // objs[i] = body of object i + 1
  const add = body => { objs.push(body); return objs.length; };
  const catalog = add(''), pages = add(''), font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const kids = [];
  for (const m of models) {
    const content = pageContent(m);
    const c = add(`<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}endstream`);
    kids.push(add(`<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 ${num(PAGE)} ${num(PAGE)}] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${c} 0 R >>`));
  }
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pages} 0 R >>`;
  objs[pages - 1] = `<< /Type /Pages /Kids [${kids.map(k => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
  const offs = [];
  objs.forEach((body, i) => { offs.push(Buffer.byteLength(out, 'latin1')); out += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

module.exports = { tagPdf, pageContent, blocks, codes, widthOf, PAGE_PT: PAGE };
