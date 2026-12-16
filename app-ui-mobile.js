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
    menuBtn.addEventListener("click", () => {
      const open = actions.classList.toggle("open");
      menuBtn.setAttribute("aria-expanded", String(open));
    });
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
    nav.addEventListener("keydown", (e) => {
      const i = tabs.indexOf(document.activeElement);
      if (i < 0) return;
      const next = { ArrowRight: (i + 1) % tabs.length, ArrowLeft: (i - 1 + tabs.length) % tabs.length, Home: 0, End: tabs.length - 1 }[e.key];
      if (next !== undefined) { e.preventDefault(); tabs[next].focus(); }
    });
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
