/* Portal integration (rev 9): a "Quick deliver & pay" item (bolt line icon) at the top of the portal's own sidebar, and the tool as a
 * full page in the portal's main area. It is the default page when the store dashboard (/store) loads; every portal
 * page stays reachable through the sidebar. No floating launcher, no overlay, no keyboard shortcut.
 *
 * The portal is a React app, so we never move or remove its nodes: we add one <li> to its nav list, add our page host
 * to <main>, and hide main's other children with a stylesheet keyed on an attribute we set (data-mcq-page).
 * install({ host, open, title, onLang, win }) -> { show, hide, active, sync } */
(function (root) {
  'use strict';
  const NAV_SEL = '#backoffice-sidebar-nav';
  const HOME = '/store';
  const ATTR = 'data-mcq-page';
  const ITEM = 'data-mcq-nav';
  // Line icon in the portal's own icon style (24-unit viewBox, 16 px, stroke 2, currentColor, round caps/joins), so it
  // takes the same colour as the portal's icons when active and on hover. Rev 14: no emoji.
  const BOLT = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="h-4 w-4" aria-hidden="true">' +
    '<path d="M13 2 4 14h7l-1 8 9-12h-7l1-8z"/></svg>';

  const CSS = `
    main[${ATTR}] > :not(#mcq-quick-root) { display: none !important; }
    main:not([${ATTR}]) > #mcq-quick-root { display: none !important; }
    /* main's own bottom padding would leave a strip under our sticky Apply bar where the list shows through. */
    main[${ATTR}] { padding-bottom: 0 !important; }
    #mcq-quick-root { display: block; }
    ${NAV_SEL}[${ATTR}] a:not([${ITEM}]) { background: transparent !important; box-shadow: none !important; color: rgb(214 211 209) !important; }
    a[${ITEM}] .mcq-bolt { display: flex; width: 1.25rem; height: 1.25rem; align-items: center; justify-content: center; flex: none; }
    a[${ITEM}] .mcq-bolt svg { width: 1rem; height: 1rem; }
    a[${ITEM}] .mcq-label[hidden] { display: none !important; }`;

  function install({ host, open, title, onLang, win = root }) {
    const doc = win.document;
    let active = false, lastClick = null, lastPath = win.location.pathname, defaulted = false;

    const style = doc.createElement('style');
    style.id = 'mcq-portal-style';
    style.textContent = CSS;
    (doc.head || doc.documentElement).appendChild(style);

    const navList = () => {
      const nav = doc.querySelector(NAV_SEL);
      const home = nav && nav.querySelector(`a[href="${HOME}"]`);
      return home ? home.closest('ul') : null;
    };
    const mainEl = () => doc.querySelector('main');

    // Copy the look of the portal's own links: the selected one (ring) and a plain one.
    function looks(list) {
      const links = [...list.querySelectorAll('a[href]')].filter(a => !a.hasAttribute(ITEM));
      const on = links.find(a => /\bring-1\b/.test(a.className) || a.getAttribute('aria-current') === 'page') || null;
      const off = links.find(a => a !== on) || on;
      return { on: on ? on.className : off ? off.className : '', off: off ? off.className : '' };
    }

    const isCollapsed = list => {
      const links = [...list.querySelectorAll('a[href]')].filter(a => !a.hasAttribute(ITEM));
      return links.length > 0 && links.every(a => !a.textContent.trim());
    };

    function ensureItem() {
      const list = navList();
      if (!list) return null;
      let li = list.querySelector(`a[${ITEM}]`);
      li = li && li.closest('li');
      if (!li) {
        li = doc.createElement('li');
        const a = doc.createElement('a');
        a.setAttribute(ITEM, '');
        a.href = HOME;
        a.innerHTML = `<span class="mcq-bolt relative flex h-5 w-5 items-center justify-center text-inherit" aria-hidden="true">${BOLT}</span><span class="mcq-label"></span>`;
        a.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); lastClick = null; show(); });
        li.appendChild(a);
        list.insertBefore(li, list.firstChild);
      }
      const a = li.querySelector('a'), lk = looks(list);
      const cls = active ? lk.on : lk.off;
      if (cls && a.className !== cls) a.className = cls;
      if (active) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
      const label = a.querySelector('.mcq-label');
      if (label.textContent !== title()) label.textContent = title();
      // Collapsed sidebar (rev 14): the portal then renders its links icon-only (no text), so ours hides its label too
      // and keeps the name as tooltip / accessible name.
      const collapsed = isCollapsed(list);
      if (label.hidden !== collapsed) label.hidden = collapsed;
      if (a.title !== (collapsed ? title() : '')) a.title = collapsed ? title() : '';
      if (a.getAttribute('aria-label') !== title()) a.setAttribute('aria-label', title());
      return list;
    }

    function ensurePage() {
      const main = mainEl();
      if (!main) return null;
      if (host.parentNode !== main) main.insertBefore(host, main.firstChild);
      if (active !== main.hasAttribute(ATTR)) active ? main.setAttribute(ATTR, '') : main.removeAttribute(ATTR);
      const nav = doc.querySelector(NAV_SEL);
      if (nav && active !== nav.hasAttribute(ATTR)) active ? nav.setAttribute(ATTR, '') : nav.removeAttribute(ATTR);
      return main;
    }

    function sync() {
      const was = active && host.isConnected, path = win.location.pathname;
      const portalClick = lastClick && Date.now() - lastClick < 5000;
      if (path !== lastPath) {
        // The portal navigated (one of its own links, back/forward): its page shows; /store reached by any route
        // other than a click on a portal sidebar link (e.g. after sign-in) opens ours again (the default page).
        lastPath = path; lastClick = null;
        active = path === HOME && !portalClick;
      } else if (!defaulted && path === HOME && navList() && mainEl()) {
        active = true;                     // first load of the dashboard
      }
      if (navList() && mainEl()) defaulted = true;
      ensureItem(); ensurePage();
      if (active && host.isConnected && !was) open();
    }

    function show() { active = true; ensureItem(); ensurePage(); open(); }
    function hide() { active = false; ensureItem(); ensurePage(); }

    // Any other sidebar link (including Dashboard) hands the main area back to the portal at once.
    doc.addEventListener('click', e => {
      const a = e.target && e.target.closest && e.target.closest(`${NAV_SEL} a[href]`);
      if (!a || a.hasAttribute(ITEM)) return;
      lastClick = Date.now();
      hide();
    }, true);

    // React re-renders the sidebar and main on navigation: re-add our item and host when they disappear.
    let queued = false;
    const later = () => { if (queued) return; queued = true; win.requestAnimationFrame(() => { queued = false; sync(); }); };
    new win.MutationObserver(later).observe(doc.body, { childList: true, subtree: true });
    win.addEventListener('popstate', later);
    win.setInterval(() => { if (win.location.pathname !== lastPath) sync(); }, 400);   // pushState is not observable from here
    if (onLang) onLang(() => ensureItem());
    sync();
    return { show, hide, sync, active: () => active };
  }

  root.MCQPortal = { install };
})(typeof globalThis !== 'undefined' ? globalThis : this);
