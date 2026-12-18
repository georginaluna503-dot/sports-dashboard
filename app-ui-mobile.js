/* app-ui-mobile.js - mobile header menu, sticky tab dock, tab semantics, control hints.
 * Loads after app-ui.js. Purely additive: it never changes application state. */
(function () {
  "use strict";
  if (typeof document === "undefined") return;
  const $ = (s) => (typeof document.querySelector === "function" ? document.querySelector(s) : null);
  const nav = $('nav[aria-label="Dashboard sections"]');
  const header = $("header");
  const actions = $("#headerActions");
  const menuBtn = $("#btnHeaderMenu");

  if (menuBtn && actions) {
    const setOpen = (open) => {
      if (open) actions.classList.add("open"); else actions.classList.remove("open");
      if (header) header.classList.toggle("menu-open", Boolean(open));
      menuBtn.setAttribute("aria-expanded", String(Boolean(open)));
    };
    menuBtn.addEventListener("click", () => setOpen(!actions.classList.contains("open")));
    if (typeof actions.addEventListener === "function") {
      actions.addEventListener("click", (e) => {
        const t = e && e.target;
        const btn = t && typeof t.closest === "function" ? t.closest("button") : null;
        if (btn) setOpen(false);
      });
    }
    if (typeof document.addEventListener === "function") {
      document.addEventListener("click", (e) => {
        if (!actions.classList.contains("open")) return;
        const t = e && e.target;
        const insideMenu = t && typeof actions.contains === "function" && actions.contains(t);
        const insideBtn = t && typeof menuBtn.contains === "function" && menuBtn.contains(t);
        if (t === menuBtn || insideBtn || insideMenu) return;
        setOpen(false);
      });
      document.addEventListener("keydown", (e) => {
        if (e && e.key === "Escape" && actions.classList.contains("open")) {
          setOpen(false);
          if (typeof menuBtn.focus === "function") menuBtn.focus();
        }
      });
    }
  }

  // On phones the tab bar lives in a sticky dock so it stays reachable while the header scrolls away.
  if (nav && header && nav.parentNode && header.after && typeof window.matchMedia === "function") {
    const doc = header.ownerDocument || document;
    const marker = doc.createComment ? doc.createComment("tab-nav-home") : null;
    if (marker) {
      nav.parentNode.insertBefore(marker, nav);
      const dock = document.createElement("div");
      dock.id = "mobileTabDock";
      header.after(dock);
      const mq = window.matchMedia("(max-width: 639px)");
      const place = () => {
        if (mq.matches) dock.appendChild(nav);
        else if (marker.parentNode) marker.parentNode.insertBefore(nav, marker.nextSibling);
      };
      place();
      if (mq.addEventListener) mq.addEventListener("change", place);
      else if (mq.addListener) mq.addListener(place);
    }
  }

  if (nav) {
    const tabs = Array.from(nav.querySelectorAll("[data-tab]"));
    const sync = () => tabs.forEach((t) =>
      t.setAttribute("aria-selected", String(t.classList.contains("bg-slate-800"))));
    if (typeof MutationObserver === "function") new MutationObserver(sync).observe(nav, { attributes: true, subtree: true, attributeFilter: ["class"] });
    sync();
  }

  const hints = {
    inputModelWeight: "How much the model counts versus the market price. Lower is more cautious: the market is usually well calibrated.",
    inputKellyMult: "Share of the full Kelly stake to use. 0.25x is a common cautious choice.",
    selectMinEdge: "Hide matchups whose best edge is below this many percentage points.",
    btnToggleMobileView: "Force the compact phone layout",
    btnToggleTerminal: "Show or hide the data-retrieval log",
    btnRefreshBetBetter: "Pull the latest BetBetter picks",
    btnRefreshOdds: "Re-price moneylines, spreads and props with the latest odds",
    btnRefreshData: "Fetch the latest ESPN scores and odds"
  };
  Object.keys(hints).forEach((id) => { const el = document.getElementById(id); if (el && !el.title) el.title = hints[id]; });
  const auto = document.getElementById("autoRefreshLabel");
  const autoBtn = auto && typeof auto.closest === "function" ? auto.closest("button") : null;
  if (autoBtn && !autoBtn.title) autoBtn.title = "Automatically refresh data on a timer; tap to change the interval";
})();
