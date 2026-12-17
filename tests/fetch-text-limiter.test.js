"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const DFmod = require("../data-feeds.js");

test("fetchTextWithTimeout runs through the shared EHO request limiter slot", async () => {
  const previousFetch = global.fetch;
  let slotCalls = 0;
  global.fetch = async () => ({
    ok: true, status: 200,
    text: async () => "team,rating\nA,1.5"
  });
  try {
    DFmod.configure({
      getState: () => ({ dataSettings: {}, betBetterProps: [], props: [] }),
      log: () => {},
      getEHO: () => ({
        isValidHttpUrl: (u) => /^https?:\/\//.test(String(u)),
        runWithRequestSlot: async (task) => { slotCalls += 1; return task(); }
      })
    });
    const txt = await DFmod.fetchTextWithTimeout("https://example.test/limiter-check.csv", 1000);
    assert.equal(txt, "team,rating\nA,1.5");
    assert.equal(slotCalls, 1, "text fetches must use the same shared request limiter as JSON fetches");
  } finally {
    global.fetch = previousFetch;
  }
});
