// @ts-check
/* ═══════════════════════════════════════════════════════════════════════
 * sportsdata-worker/fly_sqlite.mjs — D1-like adapter over node:sqlite
 *
 * Lets the Fly.io sharp-feed mirror reuse store.mjs and its SQL without a
 * D1 binding. SQLite has no daily row-read limit, so this mirror keeps the
 * sharp feed available when the Cloudflare D1 free tier is exhausted.
 * ═══════════════════════════════════════════════════════════════════════ */

import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

class SqliteStatement {
  constructor(db, sql) {
    this.db = db;
    this.sql = String(sql);
    this.params = [];
  }

  bind(...params) {
    this.params = params;
    return this;
  }

  async all() {
    return { results: this.db.connection.prepare(this.sql).all(...this.params) };
  }

  async first() {
    return this.db.connection.prepare(this.sql).get(...this.params) ?? null;
  }

  async run() {
    const info = this.db.connection.prepare(this.sql).run(...this.params);
    return {
      results: [],
      meta: {
        changes: Number(info?.changes || 0),
        last_row_id: Number(info?.lastInsertRowid || 0)
      }
    };
  }
}

export function createSqliteD1(path = ":memory:") {
  const target = String(path || ":memory:");
  if (target !== ":memory:") mkdirSync(dirname(target), { recursive: true });
  const connection = new DatabaseSync(target);
  connection.exec("PRAGMA journal_mode = WAL");
  connection.exec("PRAGMA busy_timeout = 5000");
  const db = {
    kind: "sqlite",
    connection,
    prepare(sql) {
      return new SqliteStatement(db, sql);
    },
    async batch(statements) {
      connection.exec("BEGIN IMMEDIATE");
      try {
        const results = [];
        for (const statement of statements || []) results.push(await statement.run());
        connection.exec("COMMIT");
        return results;
      } catch (err) {
        try { connection.exec("ROLLBACK"); } catch (_) {}
        throw err;
      }
    },
    exec(sql) {
      connection.exec(String(sql));
    },
    close() {
      connection.close();
    }
  };
  return db;
}
