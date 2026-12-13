const { defineConfig } = require("@playwright/test");

module.exports = defineConfig({
  testDir: "./tests",
  testMatch: /.*\.spec\.js/,
  timeout: 30000,
  use: {
    baseURL: "http://127.0.0.1:8787",
    headless: true
  },
  webServer: {
    command: "python3 -m http.server 8787",
    url: "http://127.0.0.1:8787/index.html",
    reuseExistingServer: !process.env.CI,
    timeout: 15000
  }
});
