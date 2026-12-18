"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadAppUi, propFixture, settle } = require("./app-ui-harness");

const root = path.join(__dirname, "..");
const uiFiles = [
  "index.html", "app-ui-state.js", "renderer-core.js", "app-ui-render.js", "app-renderers-scores.js",
  "app-ui-actions.js", "app-ui-intel.js", "app-ui-modals.js", "app-renderers-intel.js", "app-ui-events-core.js",
  "app-renderers-markets.js", "app-ui-status.js", "dashboard-i18n.js", "manifest.webmanifest", "sw.js", "app-ui-mobile.js"
];
const emojiRe = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{2300}-\u{23FF}\u{25A0}-\u{25A1}\u{25AA}-\u{25B1}\u{25B3}-\u{25BB}\u{25BD}-\u{25FF}\u{2190}-\u{21FF}\u{2715}-\u{2718}]/u;

describe("UI cleanup patch", () => {
  it("removes emoji characters from UI source and the manifest icon", () => {
    for (const f of uiFiles) {
      const text = fs.readFileSync(path.join(root, f), "utf8");
      assert.ok(!emojiRe.test(text), `${f} still contains an emoji or emoji-like glyph`);
    }
    const manifest = fs.readFileSync(path.join(root, "manifest.webmanifest"), "utf8");
    assert.ok(manifest.includes("%3ESA%3C") || manifest.includes(">SA<"), "manifest icon must use plain text");
    assert.ok(!/F0%9F%8F%86/i.test(manifest));
  });

  it("ships accessible labels, decorative SVG aria-hidden, and light-theme terminal colors", () => {
    const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
    for (const [id, label] of [
      ["calendarSearchInput", "Search calendar"],
      ["calendarDateSelect", "Filter calendar by date"],
      ["calendarStatusSelect", "Filter calendar by status"],
      ["recapSearchInput", "Search completed matches"],
      ["standingsLeagueSelect", "Filter standings by league"],
      ["golfSearchInput", "Search golfers"],
      ["golfSortSelect", "Sort golf leaderboard"],
      ["bbPropsFileInput", "Upload BetBetter props JSON file"],
      ["bbPropsJsonInput", "Paste BetBetter props JSON"],
      ["ppRawJson", "2. Paste PrizePicks JSON"]
    ]) {
      const tag = html.match(new RegExp(`<(?:input|select|textarea)[^>]*id="${id}"[^>]*>`))?.[0] || "";
      assert.ok(tag, `missing control #${id}`);
      const labelFor = new RegExp(`<label[^>]*for="${id}"[^>]*>${label}</label>`).test(html);
      assert.ok(tag.includes(`aria-label="${label}"`) || (id === "ppRawJson" && labelFor), `missing accessible label for #${id}`);
    }
    assert.ok((html.match(/aria-hidden="true" focusable="false"/g) || []).length >= 4, "decorative header SVGs need aria-hidden and focusable=false");
    assert.ok(html.includes("body.light-theme #dataTerminalPanel"), "light theme must style the terminal panel");
    assert.ok(html.includes("body.light-theme #terminalOutput"), "light theme must style the terminal log area");
    assert.ok(html.includes("body.light-theme #terminalProgressWrap .terminal-progress-track"), "light theme must keep the terminal progress track visible");
    assert.ok(html.includes("body.light-theme #terminalProgressBar"), "light theme must darken the terminal progress bar");
    assert.ok(html.includes("body.light-theme .hover\\:bg-slate-800:hover") && html.includes("body.light-theme .hover\\:text-white:hover"), "light theme hover controls must stay readable");
    assert.ok(html.includes("body.light-theme ::-webkit-scrollbar-track") && html.includes("body.light-theme ::selection"), "light theme needs readable scrollbars and selected log text");
    assert.ok(html.includes("body.light-theme .text-amber-300") && html.includes("body.light-theme .bg-amber-500\\/20"), "light theme must keep amber cache tags distinct from red warnings");
    assert.ok(html.includes("body.light-theme .bg-slate-950\\/90"), "light theme must cover bg-slate-950/90");
    assert.ok(!html.includes('id="sportEmojiBox"') && !html.includes(">ALL</div>"), "ALL badge must be removed from the header title");
    assert.ok(!html.includes("&times;") && !html.includes("&#9776;"), "old symbol entities must be removed");
    assert.ok(html.includes("body.light-theme .text-violet-200") && html.includes("body.light-theme .text-cyan-300") && html.includes("body.light-theme .text-lime-300"), "light theme must override violet, cyan and lime accents");
    assert.ok(html.includes("#headerActions:not(.open) > :not(#btnRefreshData)") && html.includes("aria-haspopup=\"true\""), "secondary header actions must collapse into a menu");
    assert.ok(html.includes("#headerActions.open{position:fixed;") && html.includes("z-index:60") && html.includes("header.menu-open{backdrop-filter:none"), "mobile header menu must stay above the sticky tab dock");
    assert.ok(html.includes("canvas { max-width: 100%; }") && html.includes(".grid > * { min-width: 0; }"), "responsive chart and grid guards required");
    assert.ok(html.includes("#leaguePills{flex-wrap:nowrap;min-width:0}"), "league filters must stay on one scrollable row");
    assert.ok(html.includes('<section id="tab-golf" role="tabpanel" aria-label="Golf"'), "golf tab needs a tabpanel role");
    const mobileSrc = fs.readFileSync(path.join(root, "app-ui-mobile.js"), "utf8");
    assert.ok(!mobileSrc.includes('nav.addEventListener("keydown"'), "mobile module must not duplicate the tab keyboard handler");
    assert.ok(mobileSrc.includes('header.classList.toggle("menu-open"'), "mobile menu must clear the header backdrop containing block");
  });

  it("keeps translated sport labels aligned after emoji removal", () => {
    const sandbox = { window: {}, console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON };
    sandbox.window = sandbox;
    const vm = require("node:vm");
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(root, "dashboard-i18n.js"), "utf8"), sandbox);
    const dict = sandbox.window.DashboardI18n.I18N_DICT;
    const labels = ["All Sports", "Basketball", "Football", "Hockey", "Baseball", "Soccer", "Tennis", "MMA", "Boxing", "Golf", "Racing", "Esports", "Sort: Best Edge (High to Low)", "Sort: Win Probability (High to Low)"];
    for (const lang of ["es", "fr", "pt", "de"]) {
      for (const label of labels) assert.ok(label in dict[lang], `${lang} missing translation key: ${label}`);
      for (const [k, v] of Object.entries(dict[lang])) {
        assert.ok(!emojiRe.test(k) && !emojiRe.test(String(v)), `${lang} has emoji in translation: ${k}`);
      }
    }
  });

  it("shows plain sport badges and finds props by display line", async () => {
    const stateSb = { window: {}, console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON };
    stateSb.window = stateSb;
    const vm = require("node:vm");
    vm.createContext(stateSb);
    vm.runInContext(fs.readFileSync(path.join(root, "app-ui-state.js"), "utf8"), stateSb);
    const stateTools = stateSb.window.AppUiState.createStateTools();
    assert.equal(stateTools.getSportEmoji("all"), "ALL");
    assert.equal(stateTools.getSportEmoji("basketball"), "NBA");
    assert.equal(stateTools.getSportEmoji("golf"), "PGA");

    const app = loadAppUi();
    await settle(30);
    const state = app.sandbox.window.__QUANT_STATE__;
    state.scores = [];
    state.activeTab = "props";
    state.filters.propSearch = "18+";
    state.props = [
      propFixture({ id: "p-milestone", line: 17.5, lineDisplay: "18+", player: "Milestone Man" }),
      propFixture({ id: "p-binary", line: 0.5, lineDisplay: "Yes", player: "Binary Man" })
    ];
    app.sandbox.window.renderAll();
    const filtered = app.sandbox.window.__QUANT_STATE__._lastFilteredProps || [];
    assert.equal(filtered.length, 1, "prop search must match lineDisplay text");
    assert.equal(filtered[0].id, "p-milestone");
  });
});
