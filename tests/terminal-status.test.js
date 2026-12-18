"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const src = fs.readFileSync(path.join(__dirname, "..", "app-ui-status.js"), "utf8");

function loadStatus(state) {
  const children = [];
  const box = {
    innerHTML: "",
    scrollTop: 0,
    scrollHeight: 0,
    get childElementCount() { return children.length; },
    get firstElementChild() { return children[0] || null; },
    appendChild(node) {
      if (node && node.__frag) {
        for (const child of node.children) this.appendChild(child);
      } else {
        children.push(node);
      }
      return node;
    },
    removeChild(node) {
      const i = children.indexOf(node);
      if (i >= 0) children.splice(i, 1);
      return node;
    }
  };
  Object.defineProperty(box, "innerHTML", {
    get() { return ""; },
    set(v) { if (v === "") children.length = 0; }
  });
  const document = {
    getElementById: (id) => (id === "terminalOutput" ? box : null),
    createDocumentFragment: () => ({ __frag: true, children: [], appendChild(n) { this.children.push(n); } }),
    createElement: () => ({ className: "", innerHTML: "" })
  };
  const sandbox = {
    document, console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON,
    setTimeout: (fn) => { fn(); return 0; }, clearTimeout: () => {}
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  const tools = sandbox.AppUiStatus.createStatusTools({
    state,
    ALL_ESPN_LEAGUES: [],
    escapeHtml: (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c]))
  });
  return { tools, box, children };
}

test("terminal renders unmapped error entries with warning colors and keeps cache tags amber", () => {
  const state = {
    terminalLogs: [
      { seq: 1, ts: "12:00:00", tag: "EXPORT", message: "export failed", level: "error" },
      { seq: 2, ts: "12:00:01", tag: "INFO", message: "plain info", level: "info" },
      { seq: 3, ts: "12:00:02", tag: "CACHE", message: "hydrated cache", level: "info" }
    ],
    providerSync: {}
  };
  const { tools, box, children } = loadStatus(state);
  tools.renderTerminal(true);
  assert.equal(box.childElementCount, 3);
  assert.match(children[0].innerHTML, /bg-rose-500\/20 text-rose-300/, "error level must use warning colors");
  assert.match(children[1].innerHTML, /bg-slate-800 text-slate-300/, "plain info keeps neutral tag colors");
  assert.match(children[2].innerHTML, /bg-amber-500\/20 text-amber-300/, "CACHE tag keeps amber colors");
});
