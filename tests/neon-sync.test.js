"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

function fakeStorage(initial = {}) {
  const data = { ...initial };
  return {
    data,
    get length() { return Object.keys(data).length; },
    key(index) { return Object.keys(data)[index] ?? null; },
    getItem(key) { return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null; },
    setItem(key, value) { data[key] = String(value); },
    removeItem(key) { delete data[key]; }
  };
}

test("neon-sync keeps safe browser data, drops secrets, and reports status", async () => {
  const root = globalThis;
  root.__NEON_CONFIG__ = { clientsyncUrl: "https://clientsync.example" };
  root.localStorage = fakeStorage({
    apexquant_view: "analyst",
    apexquant_secret_token: "do-not-sync",
    "apexquant_espn_dashboard_v3__secret_sbr_token": "hidden"
  });
  root.sessionStorage = fakeStorage({ active_tab: "props", session_passphrase: "hidden" });
  let captured = null;
  root.fetch = async (url, init) => {
    captured = { url: String(url), init, body: JSON.parse(String(init.body)) };
    return {
      ok: true,
      status: 201,
      json: async () => ({ ok: true, id: 9, byteSize: 123, deduped: false })
    };
  };
  delete require.cache[require.resolve("../neon-sync.js")];
  const NeonSync = require("../neon-sync.js");
  const result = await NeonSync.syncNow();
  assert.equal(result.ok, true);
  assert.equal(captured.url, "https://clientsync.example/api/sync");
  assert.ok(captured.body.clientId);
  assert.equal(captured.body.payload.localStorage.apexquant_view, "analyst");
  assert.equal(captured.body.payload.localStorage.apexquant_secret_token, undefined);
  assert.equal(captured.body.payload.localStorage["apexquant_espn_dashboard_v3__secret_sbr_token"], undefined);
  assert.equal(captured.body.payload.sessionStorage.active_tab, "props");
  assert.equal(captured.body.payload.sessionStorage.session_passphrase, undefined);
  assert.equal(captured.body.payload.indexedDb && typeof captured.body.payload.indexedDb, "object");
  assert.equal(captured.body.payload.schema, "dashboard-client-sync-v1");
  assert.equal(NeonSync.getStatus().status, "ok");
  assert.match(NeonSync.getStatus().detail, /snapshot 9/);
});
