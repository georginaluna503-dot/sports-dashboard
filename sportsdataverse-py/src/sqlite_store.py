"""SQLite adapter for the Fly.io fallback service.

It exposes the small D1-like interface used by storage.py so the same service
logic runs on Cloudflare D1 and on a Fly.io volume without a second code path.
"""

import sqlite3
import threading


def _plain_row(row):
    if row is None:
        return None
    if isinstance(row, dict):
        return row
    try:
        return dict(row)
    except Exception:
        return row


class SqliteStatement:
    def __init__(self, db, sql):
        self.db = db
        self.sql = str(sql)
        self.params = ()

    def bind(self, *params):
        self.params = params
        return self

    async def run(self):
        with self.db.lock:
            cursor = self.db.connection.execute(self.sql, self.params)
            rows = []
            if cursor.description is not None:
                rows = [dict(row) for row in cursor.fetchall()]
            self.db.connection.commit()
            return {
                "results": rows,
                "meta": {
                    "changes": max(0, cursor.rowcount),
                    "last_row_id": cursor.lastrowid,
                },
            }

    async def all(self):
        with self.db.lock:
            cursor = self.db.connection.execute(self.sql, self.params)
            rows = [dict(row) for row in cursor.fetchall()]
            return {"results": rows}

    async def first(self):
        with self.db.lock:
            cursor = self.db.connection.execute(self.sql, self.params)
            row = cursor.fetchone()
            return dict(row) if row is not None else None


class SqliteDB:
    """Thread-safe SQLite binding with D1-like async statements."""

    kind = "sqlite"

    def __init__(self, path):
        self.path = str(path)
        self.lock = threading.RLock()
        self.connection = sqlite3.connect(self.path, check_same_thread=False)
        self.connection.row_factory = sqlite3.Row
        with self.lock:
            self.connection.execute("PRAGMA journal_mode=WAL")
            self.connection.execute("PRAGMA busy_timeout=5000")
            self.connection.execute("PRAGMA synchronous=NORMAL")
            self.connection.commit()

    def prepare(self, sql):
        return SqliteStatement(self, sql)

    async def batch(self, statements):
        results = []
        with self.lock:
            try:
                for statement in statements:
                    cursor = self.connection.execute(statement.sql, statement.params)
                    rows = []
                    if cursor.description is not None:
                        rows = [dict(row) for row in cursor.fetchall()]
                    results.append(
                        {
                            "results": rows,
                            "meta": {
                                "changes": max(0, cursor.rowcount),
                                "last_row_id": cursor.lastrowid,
                            },
                        }
                    )
                self.connection.commit()
            except Exception:
                self.connection.rollback()
                raise
        return results

    def close(self):
        with self.lock:
            self.connection.close()
