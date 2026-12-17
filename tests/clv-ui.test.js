"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { loadAppUi, waitReady, waitFor, dispatch, settle } = require("./app-ui-harness");

describe("CLV archive dashboard controls", () => {
  it("exports JSON/NDJSON and imports an archive file from the Local Odds Archive panel", async () => {
    const harness = loadAppUi();
    await waitReady(harness);
    const { sandbox, getEl, urlBlobs, createdElements } = harness;
    const df = sandbox.window.DataFeeds;
    assert.ok(df, "DataFeeds must be loaded in the dashboard");
    const calls = [];
    sandbox.window.DataFeeds = Object.assign({}, df, {
      exportClvArchive: async (format) => {
        calls.push(["export", format]);
        return format === "ndjson" ? '{"eventId":"e1"}\n{"eventId":"e2"}\n' : '[{"eventId":"e1"}]';
      },
      importClvArchive: async (text) => {
        calls.push(["import", text.includes("e1")]);
        return { imported: 1, skipped: 0, total: 1 };
      },
      flushClvArchive: async () => true
    });

    dispatch(getEl("btnExportClvArchive"), "click");
    await waitFor(() => calls.some(c => c[0] === "export" && c[1] === "json"));
    await settle(20);
    const jsonDownload = createdElements.find(el => /clv-archive-.*\.json$/.test(String(el.download || "")));
    assert.ok(jsonDownload, "JSON export must download a clv-archive JSON file");
    assert.match(urlBlobs[urlBlobs.length - 1].textContent, /"eventId":"e1"/);

    dispatch(getEl("btnExportClvArchiveNdjson"), "click");
    await waitFor(() => calls.some(c => c[0] === "export" && c[1] === "ndjson"));
    await settle(20);
    const ndDownload = createdElements.find(el => /clv-archive-.*\.ndjson$/.test(String(el.download || "")));
    assert.ok(ndDownload, "NDJSON export must download a clv-archive.ndjson file");
    assert.match(urlBlobs[urlBlobs.length - 1].textContent, /"eventId":"e2"/);

    dispatch(getEl("btnImportClvArchive"), "click");
    assert.equal(getEl("clvArchiveFileInput").clickCount, 1, "Import button must open the file picker");
    const input = getEl("clvArchiveFileInput");
    dispatch(input, "change", {
      target: { files: [{ name: "clv.ndjson", text: async () => '{"eventId":"e1"}\n' }], value: "clv.ndjson" },
      stopPropagation() {}
    });
    await waitFor(() => calls.some(c => c[0] === "import"));
    await settle(10);
    assert.ok(calls.some(c => c[0] === "import" && c[1] === true));
    assert.ok(sandbox.__QUANT_STATE__.terminalLogs.some(l => /Imported 1 CLV rows/.test(l.message)), "Import must log the imported row count");
  });
});
