"""SQLite adapter with the small async D1-like API used by storage.py.

The Render Python service has no D1 binding. It stores snapshots in one local
SQLite file instead. Only the methods used by storage.py are implemented.
"""

import sqlite3
import threading


class _Result:
    def __init__(self, rows=None):
        self.results = rows or []


class _Statement:
    def __init__(self, db, sql):
        self.db = db
        self.sql = str(sql)
        self.params = ()

    def bind(self, *params):
        self.params = tuple(params)
        return self

    def _execute(self):
        with self.db.lock:
            cursor = self.db.connection.execute(self.sql, self.params)
            rows = []
            if cursor.description is not None:
                columns = [column[0] for column in cursor.description]
                rows = [dict(zip(columns, row)) for row in cursor.fetchall()]
            self.db.connection.commit()
            return _Result(rows)

    async def run(self):
        return self._execute()

    async def all(self):
        return self._execute()

    async def first(self):
        rows = self._execute().results
        return rows[0] if rows else None


class SQLiteDB:
    """SQLite connection that accepts the D1 statement calls from storage.py."""

    kind = "sqlite"

    def __init__(self, path):
        self.path = str(path)
        self.lock = threading.RLock()
        self.connection = sqlite3.connect(self.path, check_same_thread=False)
        self.connection.execute("PRAGMA journal_mode=WAL")

    def prepare(self, sql):
        return _Statement(self, sql)

    async def batch(self, statements):
        with self.lock:
            try:
                for statement in statements:
                    self.connection.execute(statement.sql, statement.params)
                self.connection.commit()
            except Exception:
                self.connection.rollback()
                raise
        return _Result([])

    def close(self):
        with self.lock:
            self.connection.close()
