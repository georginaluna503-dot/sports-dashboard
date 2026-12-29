import { defineConfig } from "@neon/config/v1";

export default defineConfig({
  // Public dashboard APIs: no user sign-in. CORS is open to the static site.
  auth: false,
  buckets: {
    // Client dashboard sync payloads (private, read through the clientsync function).
    uploads: { access: "private" },
    // Sportsdataverse compact snapshot blobs.
    sportsdataverse: { access: "private" },
  },
  functions: {
    sportsdataverse: {
      name: "Sportsdataverse API and ESPN enrichment",
      source: "neon/functions/sportsdataverse.ts",
    },
    clientsync: {
      name: "Dashboard client data sync",
      source: "neon/functions/clientsync.ts",
    },
    sharpfeed: {
      name: "Sharp feed API and durable Postgres store",
      source: "neon/functions/sharpfeed.ts",
    },
  },
  triggers: {
    "sportsdataverse-collect": {
      type: "schedule",
      function: "sportsdataverse",
      cron: "*/5 * * * *",
      functionPath: "/v1/collect",
    },
    "sharpfeed-collect": {
      type: "schedule",
      function: "sharpfeed",
      cron: "* * * * *",
      functionPath: "/v1/collect",
    },
  },
  // Branch policy: per-branch tuning
  branch: (branch) => {
    if (branch.isDefault) {
      // Default branch: no overrides, uses project defaults
      return {};
    }
    if (!branch.exists) {
      // New non-default branches: auto-expire
      // Run `neon checkout <name>` to create a new branch with these settings
      return { ttl: "7d" };
    }
    // Existing branch: no changes
    return {};
  },
});
