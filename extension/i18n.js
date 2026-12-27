/* Panel text, English and Hindi (REQ-MCQ-7). Wording follows the approved mock v4. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MCQI18N = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const rupees = p => '₹' + (p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const list = c => (c && c.length ? ' ' + c.join(', ') : '');

  // One activity entry (MCQAgent.activityEntry) in plain words; never command text.
  const actEn = e => {
    if (!e || !e.kind) return 'Agent request';
    if (!e.ok) return e.err === 'agent_access_off' ? 'Blocked: agent access is off' : `Failed${list(e.codes)}: ${String(e.err || 'error').replace(/_/g, ' ')}`;
    switch (e.kind) {
      case 'status': return 'Checked status';
      case 'list': return { orders: 'Listed orders', customers: 'Listed customers', leads: 'Listed pickups & leads' }[e.what] || 'Listed open orders';
      case 'find': return 'Looked up an order';
      case 'preview': return `Previewed a change${list(e.codes)}, nothing changed`;
      case 'print': return `${e.textOnly ? 'Showed' : 'Printed'} ${e.tag ? (e.bill ? 'the bill and cloth tags' : 'the cloth tags') : 'the bill'}${list(e.codes)}`;
      case 'items': return 'Looked at the price list';
      case 'orders_preview': return `Checked ${e.rows === 1 ? 'a new order' : `${e.rows | 0} new orders`}${list(e.codes)}${e.invalid ? ` · ${e.invalid} with problems` : ''}, nothing created`;
      case 'orders': return e.refused ? `Did not create new orders${list(e.codes)}: ${e.invalid} with problems`
        : `Created ${e.created === 1 ? '1 new order' : `${e.created | 0} new orders`}${list(e.codes)}${e.failed || e.invalid ? ` · ${(e.failed | 0) + (e.invalid | 0)} not created` : ''}`;
      case 'cancel_preview': return `Checked cancelling${list(e.codes)}, nothing changed`;
      case 'rebill_preview': return `Checked a new bill${list(e.codes)}, nothing changed`;
      case 'rebill': return e.rebilled ? `Re-billed${list(e.codes)}${e.totalPaise != null ? ` · new total ${rupees(e.totalPaise)}` : ''}${e.failed ? ' · a later step failed' : ''}`
        : e.created ? `Re-bill stopped${list(e.codes)}: new order made, old one still open` : `Re-bill not done${list(e.codes)}`;
      case 'cancel': return e.cancelled ? `Cancelled ${e.cancelled === 1 ? '1 order' : `${e.cancelled} orders`}${list(e.codes)}${e.notCancelled ? ` · ${e.notCancelled} not cancelled` : ''}`
        : `Cancelled nothing${e.notCancelled ? ` · ${e.notCancelled} not cancelled` : ''}`;
      case 'apply': {
        const did = [e.delivered ? 'Delivered' : e.ready ? 'Marked ready' : '', e.paidPaise ? `paid ${rupees(e.paidPaise)}${e.method ? ' ' + ({ upi: 'UPI', cash: 'cash', mixed: 'UPI + cash' }[e.method] || 'cash') : ''}` : ''].filter(Boolean);
        return (did.length ? did.join(' + ').replace(/^paid/, 'Paid') : 'Changed') + list(e.codes) + (e.printed ? ' · bill printed' : '') + (e.failed ? ` · ${e.failed} failed` : '');
      }
      default: return 'Agent request';
    }
  };
  const actHi = e => {
    if (!e || !e.kind) return 'एजेंट का अनुरोध';
    if (!e.ok) return e.err === 'agent_access_off' ? 'रोका गया: एजेंट एक्सेस बंद है' : `विफल${list(e.codes)}: ${String(e.err || 'error').replace(/_/g, ' ')}`;
    switch (e.kind) {
      case 'status': return 'स्थिति जाँची';
      case 'list': return { orders: 'ऑर्डर देखे', customers: 'ग्राहक देखे', leads: 'पिकअप और लीड देखीं' }[e.what] || 'खुले ऑर्डर देखे';
      case 'find': return 'ऑर्डर खोजा';
      case 'preview': return `बदलाव देखा${list(e.codes)}, कुछ नहीं बदला`;
      case 'print': return `${e.tag ? (e.bill ? 'बिल और कपड़े के टैग' : 'कपड़े के टैग') : 'बिल'} ${e.textOnly ? 'दिखाए' : 'प्रिंट किए'}${list(e.codes)}`;
      case 'items': return 'रेट लिस्ट देखी';
      case 'orders_preview': return `${e.rows | 0} नए ऑर्डर जाँचे${list(e.codes)}${e.invalid ? ` · ${e.invalid} में दिक्कत` : ''}, कुछ नहीं बना`;
      case 'orders': return e.refused ? `नए ऑर्डर नहीं बनाए${list(e.codes)}: ${e.invalid} में दिक्कत`
        : `${e.created | 0} नए ऑर्डर बनाए${list(e.codes)}${e.failed || e.invalid ? ` · ${(e.failed | 0) + (e.invalid | 0)} नहीं बने` : ''}`;
      case 'cancel_preview': return `रद्द करना जाँचा${list(e.codes)}, कुछ नहीं बदला`;
      case 'rebill_preview': return `नया बिल जाँचा${list(e.codes)}, कुछ नहीं बदला`;
      case 'rebill': return e.rebilled ? `नया बिल बनाया${list(e.codes)}${e.totalPaise != null ? ` · नया कुल ${rupees(e.totalPaise)}` : ''}${e.failed ? ' · बाद का एक कदम विफल' : ''}`
        : e.created ? `नया बिल अधूरा${list(e.codes)}: नया ऑर्डर बना, पुराना अभी खुला है` : `नया बिल नहीं बना${list(e.codes)}`;
      case 'cancel': return e.cancelled ? `${e.cancelled} ऑर्डर रद्द किए${list(e.codes)}${e.notCancelled ? ` · ${e.notCancelled} रद्द नहीं हुए` : ''}`
        : `कुछ रद्द नहीं हुआ${e.notCancelled ? ` · ${e.notCancelled} रद्द नहीं हुए` : ''}`;
      case 'apply': {
        const did = [e.delivered ? 'डिलीवर किया' : e.ready ? 'तैयार किया' : '', e.paidPaise ? `${rupees(e.paidPaise)}${e.method ? ' ' + ({ upi: 'UPI', cash: 'नकद', mixed: 'UPI + नकद' }[e.method] || 'नकद') : ''} भुगतान` : ''].filter(Boolean);
        return (did.length ? did.join(' + ') : 'बदला') + list(e.codes) + (e.printed ? ' · बिल प्रिंट' : '') + (e.failed ? ` · ${e.failed} विफल` : '');
      }
      default: return 'एजेंट का अनुरोध';
    }
  };

  return {
    en: {
      title: 'Quick deliver & pay', settings: 'Settings', agentAccess: 'Agent access', on: 'on', off: 'off', agentWho: 'agents on this PC can use the extension',
      agentSwitch: 'Allow agents on this PC to use the extension', activity: n => `Activity (${n})`, act: actEn,
      // Auto sign-in banner on the portal's sign-in page, and its ⚙ switch
      signInSoon: n => `Signing in automatically in ${n} s with the password saved in Chrome…`, signInCancel: 'Cancel',
      signInBusy: 'Signing in…', signInClick: 'Chrome needs one click to fill in your saved password.', signInGo: 'Click to sign in',
      signInFailed: m => `Auto sign-in did not work: ${m}. It will not try again; sign in by hand.`,
      signInNoAnswer: 'Auto sign-in got no answer from the portal. It will not try again; sign in by hand.',
      signInNoFill: 'Chrome did not fill in a saved password. Sign in by hand.',
      signInLocked: 'Auto sign-in is paused after a failed try. Sign in by hand.',
      autoSignIn: 'Auto sign-in', autoSignInWho: 'with the password saved in Chrome', autoSignInSwitch: 'Sign in automatically on the sign-in page',
      age: a => (!a ? '' : a.unit === 'now' ? 'just now' : a.unit === 'min' ? `${a.n} min ago` : a.unit === 'hr' ? `${a.n} hr ago` : `${a.n} day${a.n === 1 ? '' : 's'} ago`),
      actHint: 'Everything an agent does is listed here. Turn the switch off to block agent access.',
      actNone: 'No agent activity yet.', helperDown: 'The local helper is not connected. Ask your agent to check its setup once, then reload this page.',
      searchLabel: 'Challan no. or customer phone', placeholder: 'e.g. 455 or 9826012345', find: 'Find', clear: 'Clear (Esc)',
      allOpen: 'All open orders', matching: 'Matching orders', nOrders: n => `${n} order${n === 1 ? '' : 's'}`, noneOpen: 'No open orders 🎉', noMatch: 'Nothing matches yet. Press Find to search.',
      openOrders: n => `${n} open order${n === 1 ? '' : 's'}`, notFound: 'No customer or order found for that number.',
      manyFound: 'More than one customer matches. Tap the right order.',
      loading: 'Loading open orders…', signedOut: 'Signed out of the portal. Sign in again, then reopen this panel.', loadErr: e => `Could not load orders: ${e}`, refresh: 'Refresh',
      st: { pending: 'Pending', pickup_scheduled: 'Pickup scheduled', picked_up: 'Picked up', processing: 'In Processing', ready_for_delivery: 'Ready for Delivery', out_for_delivery: 'Out for delivery', delivered: 'Delivered' },
      setTo: 'Set to', to: { ready: 'Ready for pickup', deliv: 'Delivered' }, collect: 'Collect ₹', total: 'Total', due: 'Due',
      notAllowed: 'The portal does not allow this change for this order',
      statusSame: 'Status stays the same', partial: x => `Partial payment · ${x} stays due`, noPay: x => `Delivered without payment · ${x} stays due`,
      multiHint: 'Tap an order to select it, then choose Ready for pickup or Delivered and how much to collect. Nothing is sent until you press Apply.',
      payMethod: 'Payment method', cash: 'Cash', method: { upi: 'UPI', cash: 'Cash' }, pay: { unpaid: 'Unpaid', cash: 'Cash', upi: 'UPI' }, printAfter: 'Print receipt after (80 mm)',
      tapToSelect: 'Tap orders to select', apply: (n, sum, m) => `Apply ${n} change${n > 1 ? 's' : ''}` + (sum ? ` · collect ${sum} by ${m}` : ''),
      confirmTitle: 'Please confirm', ordersPaidBy: (n, m) => `${n} order(s)` + (m ? ` · paid by <b>${m}</b>` : ''), collectNow: 'Collect now',
      confirmHint: 'Status changes are applied first, then one payment per order of the amount shown (never more than its balance). The balance is re-checked just before paying, and each payment is recorded only once even if you click twice.',
      chSet: x => `set to <b>${x}</b>`, via: x => `via ${x}`, chCollect: x => `collect <b>${x}</b>`, stillDue: x => `${x} still due`,
      yesApply: 'Yes, apply now', applying: 'Applying…', back: 'Back', next: 'Next customer',
      recorded: (x, m) => `${x} ${m} recorded`, failPay: (s, why) => `${s ? s + ', but ' : ''}payment failed: ${why}. Nothing charged twice.`, retry: 'Retry payment',
      failStatus: why => `status change failed: ${why}`, alreadyPaid: 'already recorded',
      rcptHint: 'Receipt preview (80 mm). Sent to the printer automatically.', printAgain: 'Print receipt',
      // Bulk edit (mock v6)
      bulk: 'Bulk edit', bulkTitle: 'Select several orders and update them together', bulkList: 'Bulk edit · open orders',
      bulkHint: 'Click to select · Shift+click selects everything between your last click and this one',
      nSel: n => `<b>${n | 0}</b> selected`, selClear: 'Clear selection', bto: { proc: 'Processing', ready: 'Ready to pick up', deliv: 'Delivered' },
      bulkPayNote: 'Delivered also records the full balance as paid by UPI. Moving an order back asks first.',
      backTitle: 'Some orders would move back', backHint: 'These orders go to an earlier status. Apply anyway?',
      bulkSum: (n, x, sum) => `${n} order(s) → <b>${x}</b>` + (sum ? ` · collect <b>${sum}</b> by UPI` : ''),
      movesBack: (a, b) => `${a} → ${b}`, unchanged: x => `already ${x}, skipped`, closedSkip: x => `now ${x}, not open any more, skipped`,
      printingN: n => `Printing the bill for ${n} order(s)…`, printedN: n => `Bill printed for ${n} order(s) (Ready to pick up / Delivered).`,
      printFailed: 'Bills could not be printed.', backToList: 'Back to list', checking: 'Checking…',
      printBills: n => `🧾 Print ${n} bill${n === 1 ? '' : 's'}`, printTags: n => `🏷 Print ${n} tag${n === 1 ? '' : 's'}`,
      // Print only (mock v6): never changes status or payment
      printBill: '🧾 Print bill', printTag: '🏷 Print tag', printing: 'Printing…',
      sentBill: (n, p) => `${n} bill(s) sent to ${p || 'the receipt printer'} · status not changed`,
      sentTag: (n, p) => `${n} cloth tag(s) sent to ${p || 'the label printer'} · status not changed`,
      dialogBill: n => `Print dialog opened for ${n} bill(s) · status not changed`,
      dialogTag: n => `Print dialog opened for ${n} cloth tag(s), 55 × 55 mm · status not changed`,
      noTags: 'No cloth tags on the chosen order(s)', printErr: e => `Could not print: ${e}`, notRead: n => `${n} order(s) could not be read`,
      // Quick bar on the portal's order page (mock v6)
      qbTitle: 'Quick update', opInfo: (st, due) => `Now: ${st} · Due ${due}`, opApply: 'Apply', opConfirm: 'Yes, apply', opAsk: s => `Confirm: ${s}`,
      opDone: s => `✓ Done: ${s}`, opNothing: 'Nothing to change', opLoading: 'Loading order…', opLoadErr: e => `Could not read this order: ${e}`,
      opClosed: st => `${st}: nothing to update.`, opReload: 'Reload the page to see it in the portal', opFailed: 'Not done',
    },
    hi: {
      title: 'तुरंत डिलीवरी और भुगतान', settings: 'सेटिंग्स', agentAccess: 'एजेंट एक्सेस', on: 'चालू', off: 'बंद', agentWho: 'इस PC के एजेंट एक्सटेंशन इस्तेमाल कर सकते हैं',
      agentSwitch: 'इस PC के एजेंटों को एक्सटेंशन इस्तेमाल करने दें', activity: n => `गतिविधि (${n})`, act: actHi,
      signInSoon: n => `${n} सेकंड में Chrome में सेव पासवर्ड से अपने-आप साइन इन हो रहा है…`, signInCancel: 'रद्द करें',
      signInBusy: 'साइन इन हो रहा है…', signInClick: 'सेव पासवर्ड भरने के लिए Chrome को एक क्लिक चाहिए।', signInGo: 'साइन इन के लिए क्लिक करें',
      signInFailed: m => `अपने-आप साइन इन नहीं हुआ: ${m}। दोबारा कोशिश नहीं होगी; खुद साइन इन करें।`,
      signInNoAnswer: 'पोर्टल से जवाब नहीं मिला। दोबारा कोशिश नहीं होगी; खुद साइन इन करें।',
      signInNoFill: 'Chrome ने सेव पासवर्ड नहीं भरा। खुद साइन इन करें।',
      signInLocked: 'एक असफल कोशिश के बाद अपने-आप साइन इन रुका है। खुद साइन इन करें।',
      autoSignIn: 'अपने-आप साइन इन', autoSignInWho: 'Chrome में सेव पासवर्ड से', autoSignInSwitch: 'साइन इन पेज पर अपने-आप साइन इन करें',
      age: a => (!a ? '' : a.unit === 'now' ? 'अभी' : a.unit === 'min' ? `${a.n} मिनट पहले` : a.unit === 'hr' ? `${a.n} घंटे पहले` : `${a.n} दिन पहले`),
      actHint: 'एजेंट की हर कार्रवाई यहाँ दिखती है। एजेंट एक्सेस रोकने के लिए स्विच बंद करें।',
      actNone: 'अभी तक किसी एजेंट ने कुछ नहीं किया।', helperDown: 'लोकल हेल्पर जुड़ा नहीं है। अपने एजेंट से एक बार सेटअप जाँचने को कहें, फिर यह पेज रीलोड करें।',
      searchLabel: 'चालान नंबर या ग्राहक का फ़ोन', placeholder: 'जैसे 455 या 9826012345', find: 'खोजें', clear: 'साफ़ करें (Esc)',
      allOpen: 'सभी खुले ऑर्डर', matching: 'मिलते ऑर्डर', nOrders: n => `${n} ऑर्डर`, noneOpen: 'कोई खुला ऑर्डर नहीं 🎉', noMatch: 'अभी कुछ नहीं मिला। खोजने के लिए "खोजें" दबाएँ।',
      openOrders: n => n === 1 ? '1 खुला ऑर्डर' : `${n} खुले ऑर्डर`, notFound: 'इस नंबर से कोई ग्राहक या ऑर्डर नहीं मिला।',
      manyFound: 'एक से ज़्यादा ग्राहक मिले। सही ऑर्डर पर टैप करें।',
      loading: 'खुले ऑर्डर लोड हो रहे हैं…', signedOut: 'पोर्टल से साइन आउट हो गए। फिर से साइन इन करें, फिर यह पैनल दोबारा खोलें।', loadErr: e => `ऑर्डर लोड नहीं हुए: ${e}`, refresh: 'रीफ़्रेश',
      st: { pending: 'लंबित', pickup_scheduled: 'पिकअप तय', picked_up: 'पिकअप हो गया', processing: 'प्रोसेस में', ready_for_delivery: 'डिलीवरी के लिए तैयार', out_for_delivery: 'डिलीवरी पर निकला', delivered: 'डिलीवर किया' },
      setTo: 'स्थिति', to: { ready: 'पिकअप के लिए तैयार', deliv: 'डिलीवर किया' }, collect: 'वसूली ₹', total: 'कुल', due: 'बाकी',
      notAllowed: 'पोर्टल इस ऑर्डर के लिए यह बदलाव नहीं करने देता',
      statusSame: 'स्थिति वही रहेगी', partial: x => `आंशिक भुगतान · ${x} बाकी रहेगा`, noPay: x => `बिना भुगतान डिलीवर · ${x} बाकी रहेगा`,
      multiHint: 'ऑर्डर चुनने के लिए टैप करें, फिर "पिकअप के लिए तैयार" या "डिलीवर किया" और वसूली की रकम चुनें। "लागू करें" दबाने तक कुछ नहीं भेजा जाता।',
      payMethod: 'भुगतान का तरीका', cash: 'नकद', method: { upi: 'UPI', cash: 'नकद' }, pay: { unpaid: 'बाकी', cash: 'नकद', upi: 'UPI' }, printAfter: 'बाद में रसीद प्रिंट करें (80 mm)',
      tapToSelect: 'ऑर्डर चुनने के लिए टैप करें', apply: (n, sum, m) => `${n} बदलाव लागू करें` + (sum ? ` · ${m} से ${sum} वसूलें` : ''),
      confirmTitle: 'कृपया पुष्टि करें', ordersPaidBy: (n, m) => `${n} ऑर्डर` + (m ? ` · भुगतान <b>${m}</b>` : ''), collectNow: 'अभी वसूलें',
      confirmHint: 'पहले स्थिति बदली जाती है, फिर हर ऑर्डर पर दिखाई गई रकम का एक भुगतान (बाकी से ज़्यादा कभी नहीं)। भुगतान से ठीक पहले बाकी रकम फिर जाँची जाती है, और दो बार क्लिक करने पर भी भुगतान एक ही बार दर्ज होता है।',
      chSet: x => `<b>${x}</b> करें`, via: x => `${x} होकर`, chCollect: x => `<b>${x}</b> वसूलें`, stillDue: x => `${x} बाकी`,
      yesApply: 'हाँ, अभी लागू करें', applying: 'लागू हो रहा है…', back: 'वापस', next: 'अगला ग्राहक',
      recorded: (x, m) => `${x} ${m} दर्ज`, failPay: (s, why) => `${s ? s + ', पर ' : ''}भुगतान विफल: ${why}। दो बार कुछ नहीं लिया गया।`, retry: 'फिर से भुगतान करें',
      failStatus: why => `स्थिति नहीं बदली: ${why}`, alreadyPaid: 'पहले ही दर्ज',
      rcptHint: 'रसीद का पूर्वावलोकन (80 mm)। अपने आप प्रिंटर पर भेजी गई।', printAgain: 'रसीद प्रिंट करें',
      // एक साथ बदलें (mock v6)
      bulk: 'एक साथ बदलें', bulkTitle: 'कई ऑर्डर चुनकर एक साथ बदलें', bulkList: 'एक साथ बदलें · खुले ऑर्डर',
      bulkHint: 'चुनने के लिए क्लिक करें · Shift+क्लिक से पिछले क्लिक से यहाँ तक सब चुने जाते हैं',
      nSel: n => `<b>${n | 0}</b> चुने गए`, selClear: 'चुनाव हटाएँ', bto: { proc: 'प्रोसेसिंग', ready: 'पिकअप के लिए तैयार', deliv: 'डिलीवर किया' },
      bulkPayNote: '"डिलीवर किया" पूरी बाकी रकम UPI से भुगतान के रूप में भी दर्ज करता है। ऑर्डर को पीछे ले जाने से पहले पूछा जाता है।',
      backTitle: 'कुछ ऑर्डर पीछे जाएँगे', backHint: 'ये ऑर्डर पिछली स्थिति में जाएँगे। फिर भी लागू करें?',
      bulkSum: (n, x, sum) => `${n} ऑर्डर → <b>${x}</b>` + (sum ? ` · UPI से <b>${sum}</b> वसूलें` : ''),
      movesBack: (a, b) => `${a} → ${b}`, unchanged: x => `पहले से ${x}, छोड़ा`, closedSkip: x => `अब ${x}, खुला नहीं, छोड़ा`,
      printingN: n => `${n} ऑर्डर का बिल प्रिंट हो रहा है…`, printedN: n => `${n} ऑर्डर का बिल प्रिंट हुआ (पिकअप के लिए तैयार / डिलीवर)।`,
      printFailed: 'बिल प्रिंट नहीं हो सके।', backToList: 'सूची पर वापस', checking: 'जाँच हो रही है…',
      printBills: n => `🧾 ${n} बिल प्रिंट`, printTags: n => `🏷 ${n} टैग प्रिंट`,
      printBill: '🧾 बिल प्रिंट', printTag: '🏷 टैग प्रिंट', printing: 'प्रिंट हो रहा है…',
      sentBill: (n, p) => `${n} बिल ${p || 'रसीद प्रिंटर'} पर भेजे · स्थिति नहीं बदली`,
      sentTag: (n, p) => `${n} कपड़े के टैग ${p || 'लेबल प्रिंटर'} पर भेजे · स्थिति नहीं बदली`,
      dialogBill: n => `${n} बिल के लिए प्रिंट विंडो खुली · स्थिति नहीं बदली`,
      dialogTag: n => `${n} कपड़े के टैग (55 × 55 mm) के लिए प्रिंट विंडो खुली · स्थिति नहीं बदली`,
      noTags: 'चुने गए ऑर्डर पर कोई कपड़े का टैग नहीं', printErr: e => `प्रिंट नहीं हुआ: ${e}`, notRead: n => `${n} ऑर्डर पढ़े नहीं जा सके`,
      qbTitle: 'तुरंत बदलाव', opInfo: (st, due) => `अभी: ${st} · बाकी ${due}`, opApply: 'लागू करें', opConfirm: 'हाँ, लागू करें', opAsk: s => `पुष्टि करें: ${s}`,
      opDone: s => `✓ हो गया: ${s}`, opNothing: 'बदलने को कुछ नहीं', opLoading: 'ऑर्डर लोड हो रहा है…', opLoadErr: e => `यह ऑर्डर पढ़ा नहीं जा सका: ${e}`,
      opClosed: st => `${st}: बदलने को कुछ नहीं।`, opReload: 'पोर्टल में देखने के लिए पेज रीलोड करें', opFailed: 'नहीं हुआ',
    },
  };
});
