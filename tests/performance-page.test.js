"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { buildPerformancePage } = require("../scripts/build-performance-page.js");
const { collectRuntimeRefs } = require("../scripts/stage-pages-site.js");

const root = path.join(__dirname, "..");
const report = JSON.parse(fs.readFileSync(path.join(root, "reports", "calibration-report.json"), "utf8"));
const readme = fs.readFileSync(path.join(root, "README.md"), "utf8");
const indexHtml = fs.readFileSync(path.join(root, "index.html"), "utf8");

test("calibration report includes an overall market-informed curve with five bins", () => {
  const sep = report.separateBacktests || {};
  const cal = sep.calibration || {};
  assert.ok(cal.marketInformed, "overall market-informed calibration curve must exist");
  assert.ok(cal.marketOnly, "closing-line calibration curve must exist");
  assert.equal(cal.bins, 5);
  assert.equal(cal.marketInformed.n, sep.pairedN);
  assert.equal(cal.marketInformed.bins.length, 5);
  assert.equal(cal.marketInformed.bins.reduce((s, b) => s + Number(b.n || 0), 0), sep.pairedN);
  for (const b of cal.marketInformed.bins) {
    if (!b.n) continue;
    assert.ok(b.predicted >= 0 && b.predicted <= 1, `predicted probability out of range: ${b.predicted}`);
    assert.ok(b.observed >= 0 && b.observed <= 1, `observed rate out of range: ${b.observed}`);
    assert.ok(b.ciLow <= b.observed && b.ciHigh >= b.observed, "Wilson interval must cover observed rate");
  }
  assert.ok(Math.abs(Number(cal.marketInformed.ece) - Number(report.baseline.modelInformedEce)) < 1e-4);
});

test("published performance summary is current and states the honest result", () => {
  const res = buildPerformancePage({ check: true });
  assert.equal(res.ok, true, "run npm run performance:build after changing the report");
  const html = res.html;
  assert.match(html, /Backtest Performance Summary/);
  assert.match(html, /NO PROVEN EDGE/);
  assert.doesNotMatch(html, />PROVEN EDGE</, "must not claim a proven edge");
  assert.ok(html.includes(`${report.evidence.pairedGames}/${report.evidence.minGames} paired games`), "page must show the report's paired-game sample");
  assert.match(html, /Calibration plot/);
  assert.match(html, /<svg[^>]*role="img"[^>]*aria-label="Calibration plot/);
  assert.match(html, /<circle /, "calibration plot must draw observed points");
  assert.match(html, /Brier score vs\. closing line/);
  assert.ok(html.includes(Number(report.baseline.modelInformedBrier).toFixed(4)), "page must show the committed model-informed Brier");
  assert.ok(html.includes(Number(report.baseline.marketOnlyBrier).toFixed(4)), "page must show the committed closing-line Brier");
  const brierImp = report.separateBacktests.informedVsMarket.brierImprovement;
  assert.ok(html.includes(`${Number(brierImp.low).toFixed(4)} to ${Number(brierImp.high).toFixed(4)}`), "page must show the committed paired Brier improvement interval");
  assert.match(html, /Realized CLV/);
  const clvMean = Number(report.clvEvidence.mean);
  const clvText = `${clvMean >= 0 ? "+" : ""}${(clvMean * 100).toFixed(2)}%`;
  assert.ok(html.includes(clvText), `expected the committed CLV ${clvText} in the page`);
  assert.ok(html.includes(`n=${report.clvEvidence.n}`), "page must show the committed CLV sample size");
  assert.match(html, /ESPN closing odds proxy/);
  assert.ok(collectRuntimeRefs(root).includes("performance.html"), "performance.html must be staged for Pages");
  assert.match(indexHtml, /href="\.\/performance\.html"/, "dashboard must link to the performance summary");
});

test("blank tables start with an explicit loading state", () => {
  const tbodies = Array.from(indexHtml.matchAll(/<tbody\b[^>]*id="([^"]+)"[^>]*>([\s\S]*?)<\/tbody>/g));
  assert.ok(tbodies.length >= 15, "expected table bodies in index.html");
  for (const [, id, content] of tbodies) {
    assert.ok(content.replace(/<[^>]+>/g, "").trim().length > 0, `tbody #${id} must not start blank`);
  }
  for (const id of [
    "marketsTableBody", "propsTableBody", "espnOddsTableBody", "futuresTableBody",
    "betBetterPredBody", "betBetterPropsBody", "betBetterSrsBody", "golfLeaderboardBody", "dataSourcesEndpointBody"
  ]) {
    const row = indexHtml.match(new RegExp(`<tbody[^>]*id="${id}"[^>]*>([\\s\\S]*?)<\\/tbody>`));
    assert.ok(row, `missing tbody #${id}`);
    assert.match(row[1], /Loading /, `tbody #${id} should read as loading before data arrives`);
    assert.match(row[1], /data-loading-state="true"/);
  }
});

test("README covers scope, data sources, setup, fallback, and limitations", () => {
  for (const heading of ["## Scope", "## Data sources", "## Setup", "## Fallback when SBR or Pinnacle feeds fail", "## Known limitations"]) {
    assert.ok(readme.includes(heading), `README missing section ${heading}`);
  }
  assert.match(readme, /NO PROVEN EDGE/);
  assert.match(readme, /performance\.html/);
  assert.match(readme, /Cloudflare Worker fallback/);
  assert.match(readme, /skips the SBR merge/);
  assert.match(readme, /never delete stored props/);
  assert.match(readme, /No synthetic odds/);
  assert.match(indexHtml, /Fallback: if Pinnacle fails/);
  assert.match(indexHtml, /Fallback when SBR or Pinnacle fails/);
});
