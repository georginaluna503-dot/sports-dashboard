const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");

test("sportsdataverse-py Python Worker unit tests pass", () => {
  const root = path.resolve(__dirname, "..");
  const result = spawnSync(
    "python3",
    ["-m", "unittest", "discover", "-s", "sportsdataverse-py/tests", "-t", "sportsdataverse-py"],
    { cwd: root, encoding: "utf8" }
  );
  const output = `${result.stdout || ""}${result.stderr || ""}`;
  assert.equal(result.status, 0, output);
  assert.match(output, /Ran \d+ tests/);
  assert.match(output, /OK/);
});
