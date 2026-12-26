/* Panel styles (from the approved mock v4), applied inside the Shadow DOM so the portal's CSS is untouched (REQ-MCQ-1). */
(function (root) {
  'use strict';
  root.MCQPanelCSS = `
  :host { all: initial; display:block; }
  .root { --brand:#1d4ed8; --ink:#0f172a; --muted:#64748b; --line:#e2e8f0; --ok:#15803d; --warn:#b45309; --bg:#f8fafc;
    font:14px/1.45 system-ui, -apple-system, "Segoe UI", "Nirmala UI", "Noto Sans Devanagari", Roboto, sans-serif; color:var(--ink); }
  * { box-sizing:border-box; }
  code { font-size:12px; }
  /* A page in the portal's main area (rev 9): full width of main, footer with Apply stays in view. */
  .panel { background:#fff; border:1px solid var(--line); border-radius:12px; display:flex; flex-direction:column; max-width:1100px; margin:0 auto 16px; min-height:calc(100vh - 48px); }
  .ph { padding:14px 20px; border-bottom:1px solid var(--line); display:flex; align-items:center; gap:10px; }
  .ph h2 { margin:0; font-size:18px; flex:1; display:flex; align-items:center; gap:8px; }
  .ph h2 .ticon { color:var(--brand); flex:none; }
  .lang { display:inline-flex; border:1px solid var(--line); border-radius:999px; overflow:hidden; font-size:11px; }
  .lang button { border:0; background:#fff; color:var(--muted); padding:3px 9px; cursor:pointer; font-weight:600; font-family:inherit; }
  .lang button.on { background:#eef2ff; color:var(--brand); }
  .pb { padding:16px 20px; flex:1; }
  .pf { padding:12px 20px; border-top:1px solid var(--line); background:#fff; position:sticky; bottom:0; border-radius:0 0 12px 12px; }
  label.small { font-size:12px; color:var(--muted); display:block; margin-bottom:4px; }
  .search { display:flex; gap:8px; margin:0; }
  input[type=text] { flex:1; padding:9px 10px; border:1px solid #cbd5e1; border-radius:8px; font-size:14px; font-family:inherit; color:var(--ink); background:#fff; }
  .qwrap { position:relative; flex:1; display:flex; }
  .qwrap input { flex:1; padding-right:34px; }
  .qclear { position:absolute; right:6px; top:50%; transform:translateY(-50%); width:24px; height:24px; border-radius:50%; border:0; background:#e2e8f0; color:#475569; font-size:16px; line-height:24px; cursor:pointer; padding:0; font-family:inherit; }
  .qclear:hover { background:#cbd5e1; }
  .btn { padding:9px 14px; border-radius:8px; border:1px solid #cbd5e1; background:#fff; color:var(--ink); cursor:pointer; font-weight:600; font-size:14px; font-family:inherit; transition:transform .08s, background-color .15s, opacity .15s; }
  .btn:active:not(:disabled) { transform:scale(.97); }
  .btn.primary { background:var(--brand); color:#fff; border-color:var(--brand); }
  .btn.primary:disabled { background:#93c5fd; border-color:#93c5fd; cursor:not-allowed; }
  .btn.full { width:100%; }
  .btn.sm { padding:2px 8px; font-size:12px; }
  .hint { font-size:12px; color:var(--muted); margin-top:6px; }
  .pill { display:inline-block; font-size:11px; padding:1px 7px; border-radius:999px; font-weight:600; white-space:nowrap; }
  .pill.ready { background:#dcfce7; color:var(--ok); }
  .pill.proc { background:#fef3c7; color:var(--warn); }
  .pill.pend { background:#e2e8f0; color:#475569; }
  .seg { display:flex; border:1px solid #cbd5e1; border-radius:8px; overflow:hidden; margin:6px 0 4px; }
  .seg button { flex:1; padding:9px; border:0; background:#fff; font-weight:600; cursor:pointer; font-size:14px; font-family:inherit; color:var(--ink); }
  .seg button.on { background:var(--brand); color:#fff; }
  .opt { display:flex; align-items:center; gap:8px; margin:10px 0 0; font-size:13px; }
  .total { display:flex; justify-content:space-between; font-weight:700; font-size:15px; margin:10px 0; }
  .confirm { border:1px solid #bfdbfe; background:#eff6ff; border-radius:10px; padding:12px; }
  .confirm h3 { margin:0 0 8px; font-size:14px; }
  .confirm ul { margin:6px 0 0 18px; padding:0; }
  .result { padding:0; margin:0; }
  .result li { list-style:none; margin:4px 0; }
  .ok { color:var(--ok); font-weight:600; }
  .err { color:#b91c1c; font-weight:600; }
  .receipt { font:12px/1.35 ui-monospace, Consolas, monospace; background:#fff; border:1px dashed #94a3b8; width:290px; padding:10px; margin:12px auto; white-space:pre; overflow:hidden; }
  .hide { display:none !important; }
  /* Header ⚙ menu (rev 12): agent access switch + Activity in a popover; the dot shows the state at a glance. */
  .panel { position:relative; }
  .gear { border:1px solid var(--line); background:#fff; color:var(--muted); border-radius:999px; width:26px; height:26px; padding:0; cursor:pointer; font-size:14px; line-height:1; font-family:inherit; }
  .gear[aria-expanded="true"] { color:var(--brand); border-color:#c7d2fe; background:#eef2ff; }
  .gearpop { position:absolute; right:16px; top:52px; width:420px; max-width:calc(100% - 32px); z-index:5; background:#fff; border:1px solid var(--line); border-radius:10px; box-shadow:0 10px 30px rgba(15,23,42,.15); overflow:hidden; }
  .access { display:flex; align-items:center; gap:8px; padding:8px 16px; font-size:12px; border-bottom:1px solid var(--line); background:#f8fafc; }
  .dot { width:8px; height:8px; border-radius:50%; background:#16a34a; flex:none; }
  .access.off .dot { background:#94a3b8; }
  .access.down .dot { background:#f59e0b; }
  .linkbtn { margin-left:auto; border:0; background:none; color:var(--brand); font-weight:600; cursor:pointer; font-size:12px; white-space:nowrap; font-family:inherit; }
  .switch { position:relative; width:34px; height:20px; flex:none; }
  .switch input { opacity:0; width:0; height:0; }
  .switch span { position:absolute; inset:0; background:#cbd5e1; border-radius:999px; transition:.15s; cursor:pointer; }
  .switch span::before { content:''; position:absolute; width:16px; height:16px; left:2px; top:2px; background:#fff; border-radius:50%; transition:.15s; }
  .switch input:checked + span { background:#16a34a; }
  .switch input:checked + span::before { transform:translateX(14px); }
  .activity { padding:8px 16px 10px; border-bottom:1px solid var(--line); font-size:12px; background:#f8fafc; max-height:160px; overflow:auto; }
  .actrow { padding:3px 0; }
  .lhead { display:flex; align-items:baseline; justify-content:space-between; margin:16px 0 8px; gap:8px; }
  .lhead b { font-size:13px; }
  .plist { display:flex; flex-direction:column; border:1px solid var(--line); border-radius:10px; overflow:hidden; }
  .age { font-size:11px; color:var(--muted); white-space:nowrap; font-variant-numeric:tabular-nums; font-weight:400; }
  .age.old { color:#92400e; background:#fef3c7; padding:1px 7px; border-radius:999px; font-weight:600; }
  .page { min-width:72px; text-align:right; }
  .oage { margin-left:8px; }
  .prow { display:grid; grid-template-columns:auto minmax(0, 1fr) auto auto auto; width:100%; min-width:0; box-sizing:border-box; gap:12px; align-items:center; padding:9px 12px; border:0; border-bottom:1px solid var(--line); background:#fff; text-align:left; cursor:pointer; font:inherit; color:inherit; transition:background-color .12s; }
  .prow:last-child { border-bottom:0; }
  .prow:hover { background:#f8fafc; }
  .prow .pch { font-weight:700; font-variant-numeric:tabular-nums; min-width:56px; }
  .prow .pcu { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
  .prow .pcu small { color:var(--muted); margin-left:6px; font-variant-numeric:tabular-nums; }
  .prow .pdue { font-variant-numeric:tabular-nums; font-size:13px; text-align:right; min-width:76px; }
  .lempty { padding:24px; text-align:center; color:var(--muted); }
  /* Bulk edit (mock v6): toggle in the header, selectable rows, sticky three-button bar. Selection changes colours only. */
  .bulkt { border:1px solid var(--line); background:#fff; color:var(--muted); border-radius:999px; padding:3px 10px; font-size:11px; font-weight:600; cursor:pointer; font-family:inherit; transition:background-color .15s, color .15s; }
  .bulkt[aria-pressed="true"] { background:#eef2ff; color:var(--brand); border-color:#c7d2fe; }
  .bulkt:disabled { opacity:.45; cursor:not-allowed; }
  .plist.bulk .prow { grid-template-columns:20px auto minmax(0, 1fr) auto auto auto; user-select:none; }
  .prow .pchk { display:none; width:18px; height:18px; border-radius:5px; border:2px solid #cbd5e1; align-items:center; justify-content:center; box-sizing:border-box; transition:background-color .15s, border-color .15s; }
  .plist.bulk .prow .pchk { display:flex; }
  .prow .pchk svg { transform:scale(0); transition:transform .2s cubic-bezier(.3,1.6,.5,1); }
  .prow.sel { background:#eff6ff; }
  .prow.sel:hover { background:#e0ecff; }
  .prow.sel .pchk { background:var(--brand); border-color:var(--brand); }
  .prow.sel .pchk svg { transform:scale(1); }
  .bulkbar .bcount { display:flex; align-items:center; justify-content:space-between; font-size:13px; margin-bottom:8px; min-height:22px; }
  .bulkbar .bcount b { font-variant-numeric:tabular-nums; }
  .bcount .bp { display:flex; gap:14px; align-items:center; }
  .plink { border:0; background:none; padding:2px 0; color:var(--brand); font-weight:600; cursor:pointer; font-size:12px; font-family:inherit; }
  .plink:disabled { color:#94a3b8; cursor:not-allowed; }
  .bulkbar .bbtns { display:grid; grid-template-columns:repeat(3, 1fr); gap:8px; }
  .bulkbar .bbtns .btn { padding:10px 6px; }
  .bulkbar .bbtns .btn:disabled { opacity:.45; cursor:not-allowed; }
  .bulkbar .bbtns .btn.deliv:not(:disabled) { background:var(--brand); color:#fff; border-color:var(--brand); }
  .bulkbar .hint { margin-top:8px; }
  .back { color:#b45309; font-weight:600; }
  .confirm.warn { border-color:#fcd34d; background:#fffbeb; }
  .result li.skipped { color:var(--muted); }
  .lerr { padding:16px; text-align:center; color:#b91c1c; }
  .cust { margin:16px 0 8px; padding:10px 12px; background:#f1f5f9; border-radius:8px; }
  .cline { display:flex; align-items:center; gap:12px; }
  .cavatar { width:38px; height:38px; border-radius:50%; background:var(--brand); color:#fff; display:flex; align-items:center; justify-content:center; font-weight:700; font-size:14px; flex:none; }
  .cname { font-size:16px; }
  .cphone { font-size:14px; margin-top:2px; font-variant-numeric:tabular-nums; }
  .ccount { margin-left:auto; font-size:12px; color:var(--muted); white-space:nowrap; }
  .olist { display:flex; flex-direction:column; gap:8px; }
  .ocard { display:grid; grid-template-columns:26px 1fr auto; column-gap:10px; row-gap:2px; align-items:center;
           padding:10px 12px; border:1px solid var(--line); border-radius:10px; background:#fff; cursor:pointer; user-select:none;
           transition:background-color .12s, border-color .12s, box-shadow .12s; }
  .ocard:hover { border-color:#93c5fd; }
  .ocard.sel { background:#eff6ff; border-color:var(--brand); box-shadow:inset 0 0 0 1px var(--brand); }
  .ocheck { grid-row:1 / span 3; width:20px; height:20px; border-radius:50%; border:2px solid #cbd5e1; display:flex; align-items:center; justify-content:center; transition:background-color .15s, border-color .15s; }
  .ocheck svg { transform:scale(0); transition:transform .22s cubic-bezier(.3,1.6,.5,1); }
  .ocard.sel .ocheck { background:var(--brand); border-color:var(--brand); }
  .ocard.sel .ocheck svg { transform:scale(1); }
  .ocode { font-weight:700; font-size:14px; }
  .ocode small { font-weight:400; color:var(--muted); margin-left:6px; }
  .opill { justify-self:end; }
  .oitems { grid-column:2; font-size:12px; color:var(--muted); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .ometa { grid-column:3; justify-self:end; white-space:nowrap; font-size:12px; color:var(--muted); }
  .ometa b { color:var(--ink); font-weight:600; }
  .oset { grid-column:2; grid-row:3; display:flex; align-items:center; gap:8px; font-size:12px; color:var(--muted); margin-top:6px; }
  .ocollect { grid-column:3; grid-row:3; margin-top:6px; justify-self:end; display:flex; align-items:center; gap:6px; font-size:12px; height:30px; white-space:nowrap; }
  .ocollect input { width:96px; height:30px; padding:4px 8px; border:1px solid #cbd5e1; border-radius:6px; font-size:13px; text-align:right; font-family:inherit; color:var(--ink); background:#fff; }
  .ocollect input:read-only, .ocollect input:disabled { background:#f1f5f9; color:#94a3b8; }
  /* Per-challan payment tracker (rev 11): Unpaid is neutral, Cash / UPI use the brand colour when the card is selected. */
  .mini.pay button:disabled { text-decoration:none; }
  .ocard.sel .mini.pay button.on[data-pay="unpaid"] { background:#e2e8f0; color:#334155; }
  .onote { grid-column:2 / span 2; font-size:11px; height:14px; color:var(--warn); }
  .mini { display:inline-flex; border:1px solid #cbd5e1; border-radius:7px; overflow:hidden; }
  .mini button { border:0; background:#fff; padding:5px 10px; font-size:12px; font-weight:600; color:var(--muted); cursor:pointer; font-family:inherit; transition:background-color .15s, color .15s; }
  .mini button:disabled { color:#cbd5e1; cursor:not-allowed; text-decoration:line-through; }
  .mini button + button { border-left:1px solid #cbd5e1; }
  .ocard:not(.sel) .mini button.on { background:#f1f5f9; color:#475569; }
  .ocard.sel .mini button.on { background:var(--brand); color:#fff; }
  .single .ocard { padding:16px; cursor:default; }
  .single .ocard.sel { box-shadow:none; }
  .single .ocode { font-size:17px; }
  .single .oitems { white-space:normal; font-size:13px; }
  .single .ocheck { visibility:hidden; width:0; border:0; }
  .single .ocard { grid-template-columns:0 1fr auto; column-gap:0; }
  .single .mini button { padding:8px 14px; font-size:13px; }
  .single .ocollect input { width:120px; height:36px; font-size:15px; }
  .single .multihint { display:none; }
  /* Print without changing status or payment (mock v6): per card, in the bulk bar and on the order page bar */
  .oprint { grid-column:2 / span 2; display:flex; gap:14px; font-size:12px; }
  .toast { position:fixed; left:50%; bottom:24px; transform:translate(-50%, 16px); opacity:0; background:#0f172a; color:#fff; padding:9px 14px; border-radius:8px; font-size:13px; pointer-events:none; transition:transform .2s, opacity .2s; z-index:2147483000; max-width:min(560px, 90vw); }
  .toast.on { transform:translate(-50%, 0); opacity:1; }
  .toast.err { background:#991b1b; }
  /* Quick bar on the portal's order page (/store/orders/:id), mock v6 */
  .qbar { border:1px solid #bfdbfe; background:#eff6ff; border-radius:12px; padding:12px 14px; margin:0 0 18px; display:grid; grid-template-columns:auto auto auto 1fr; gap:10px 16px; align-items:center; color:var(--ink); }
  .qbar .qt { grid-column:1 / -1; display:flex; align-items:center; gap:8px; font-weight:700; font-size:13px; }
  .qbar .qt .ticon { color:var(--brand); flex:none; }
  .qbar .qt .hint { margin:0 0 0 auto; font-weight:400; text-align:right; }
  .qbar .ocollect { margin:0; grid-column:auto; grid-row:auto; justify-self:start; }
  .qbar .qact { display:flex; gap:8px; justify-self:end; flex-wrap:wrap; justify-content:flex-end; }
  .qbar .qact .btn { padding:7px 12px; }
  .qbar .qact .btn:disabled { opacity:.5; cursor:not-allowed; }
  .qbar .qmsg { grid-column:1 / -1; min-height:18px; font-size:12px; }
  .qbar .qmsg .ok { color:var(--ok); font-weight:600; }
  .qbar .qmsg .err { color:#b91c1c; font-weight:600; }
  .qbar .mini button.on { background:var(--brand); color:#fff; }
  .qbar .mini button.on[data-pay="unpaid"] { background:#e2e8f0; color:#334155; }
  .qbar.skel { min-height:96px; }
  @keyframes rise { from { opacity:0; transform:translateY(6px); } to { opacity:1; transform:none; } }
  @keyframes fade { from { opacity:0; } to { opacity:1; } }
  .fadein .cust, .fadein .ocard, .fadein .prow { animation:rise .3s ease both; animation-delay:var(--d,0ms); }
  .stepin { animation:fade .22s ease both; }
  .resin { animation:rise .3s ease both; animation-delay:var(--d,0ms); }
  .rcptwrap:not(.hide) { animation:rise .35s ease both; animation-delay:var(--d,0ms); }
  /* Rev 13 skeletons (mock v6): the skeleton is the real element (same markup, same size) with its content hidden
   * under one shimmering bar, so nothing moves when the data arrives. Apply rows also get a spinner. */
  .sr-only { position:absolute; width:1px; height:1px; overflow:hidden; clip:rect(0 0 0 0); white-space:nowrap; }
  @keyframes shimmer { from { background-position:100% 0; } to { background-position:0 0; } }
  @keyframes spin { to { transform:rotate(360deg); } }
  .skel { position:relative; pointer-events:none; }
  .skel > * { visibility:hidden; }
  .skel::after { content:''; position:absolute; inset:7px 12px; border-radius:6px; background:linear-gradient(90deg, #eef2f7 30%, #e2e8f0 50%, #eef2f7 70%); background-size:300% 100%; animation:shimmer 1.1s linear infinite; }
  li.skel::before { content:''; position:absolute; left:-18px; top:50%; width:12px; height:12px; margin-top:-6px; border-radius:50%; border:2px solid #cbd5e1; border-top-color:var(--brand); animation:spin .8s linear infinite; box-sizing:border-box; }
  li.skel::after { inset:2px 0; }
  #cList li { position:relative; }
  /* Reduced motion: no shimmer or spin; skeletons and the pending ring stay as static shapes. */
  @media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation:none !important; transition:none !important; } }
  `;
})(typeof globalThis !== 'undefined' ? globalThis : this);
