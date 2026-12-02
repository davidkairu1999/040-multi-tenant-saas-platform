"""Connection ownership, schema validation, and transactional SQLite access."""

import os
import sqlite3
import stat
from collections.abc import Iterator
from contextlib import closing, contextmanager
from pathlib import Path

APPLICATION_ID = 0x50313040
SCHEMA_VERSION = 1
OWNER = "project100-saas"
MAX_REVISION = 2147483647
SCHEMA = [
    "CREATE TABLE metadata (key TEXT PRIMARY KEY,value TEXT NOT NULL)",
    """CREATE TABLE users (id TEXT PRIMARY KEY,username TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL,password_hash TEXT NOT NULL)""",
    "CREATE TABLE tenants (id TEXT PRIMARY KEY,name TEXT NOT NULL)",
    """CREATE TABLE memberships (tenant_id TEXT NOT NULL REFERENCES tenants(id),
        user_id TEXT NOT NULL REFERENCES users(id),role TEXT NOT NULL
        CHECK(role IN ('owner','member')),PRIMARY KEY(tenant_id,user_id))""",
    """CREATE TABLE projects (id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL,
        name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 120
            AND length(trim(name))>0),
        description TEXT NOT NULL CHECK(length(description)<=2000),
        revision INTEGER NOT NULL CHECK(typeof(revision)='integer'
            AND revision BETWEEN 1 AND 2147483647),created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,updated_at TEXT NOT NULL,UNIQUE(tenant_id,id),
        FOREIGN KEY(tenant_id,created_by) REFERENCES memberships(tenant_id,user_id))""",
    """CREATE TABLE tasks (id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL,
        project_id TEXT NOT NULL,title TEXT NOT NULL
        CHECK(length(title) BETWEEN 1 AND 160 AND length(trim(title))>0),
        description TEXT NOT NULL CHECK(length(description)<=4000),
        status TEXT NOT NULL CHECK(status IN ('todo','in_progress','done')),
        assigned_user_id TEXT,revision INTEGER NOT NULL CHECK(typeof(revision)='integer'
        AND revision BETWEEN 1 AND 2147483647),created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,updated_at TEXT NOT NULL,
        UNIQUE(tenant_id,project_id,id),
        FOREIGN KEY(tenant_id,project_id) REFERENCES projects(tenant_id,id),
        FOREIGN KEY(tenant_id,assigned_user_id)
            REFERENCES memberships(tenant_id,user_id),
        FOREIGN KEY(tenant_id,created_by) REFERENCES memberships(tenant_id,user_id))""",
    """CREATE TABLE sessions (digest TEXT PRIMARY KEY CHECK(length(digest)=64),
        user_id TEXT NOT NULL REFERENCES users(id),created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL CHECK(expires_at>created_at))""",
    """CREATE TABLE throttle (key TEXT PRIMARY KEY,started_at INTEGER NOT NULL,
        attempts INTEGER NOT NULL CHECK(attempts>=0))""",
    """CREATE TRIGGER project_limit BEFORE INSERT ON projects
        WHEN (SELECT count(*) FROM projects WHERE tenant_id=NEW.tenant_id)>=100
        BEGIN SELECT RAISE(ABORT,'Project limit reached'); END""",
    """CREATE TRIGGER task_limit BEFORE INSERT ON tasks
        WHEN (SELECT count(*) FROM tasks WHERE tenant_id=NEW.tenant_id
            AND project_id=NEW.project_id)>=200
        BEGIN SELECT RAISE(ABORT,'Task limit reached'); END""",
    """CREATE TRIGGER throttle_limit BEFORE INSERT ON throttle
        WHEN (SELECT count(*) FROM throttle)>=512
        AND NOT EXISTS(SELECT 1 FROM throttle WHERE key=NEW.key)
        BEGIN SELECT RAISE(ABORT,'Throttle capacity reached'); END""",
]


class DatabaseError(ValueError):
    """An unsafe path, foreign database, or unsupported schema was rejected."""


def safe_path(path: Path) -> Path:
    path = path.absolute()
    if path.suffix not in {".db", ".sqlite", ".sqlite3"}:
        raise DatabaseError("Database path must end in .db, .sqlite, or .sqlite3")
    for part in [path, *path.parents]:
        if part.is_symlink():
            raise DatabaseError("Database path cannot contain symbolic links")
    if path.exists():
        info = path.stat()
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise DatabaseError("Database must be a regular file with one link")
    for ending in ["-wal", "-shm", "-journal"]:
        sidecar = path.with_name(path.name + ending)
        if sidecar.is_symlink() or (
            sidecar.exists() and (not sidecar.is_file() or sidecar.stat().st_nlink != 1)
        ):
            raise DatabaseError("Unsafe database sidecar rejected")
    return path


class Database:
    def __init__(self, path: Path):
        self.path = safe_path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        if self.path.exists():
            self._validate_existing()
        else:
            for ending in ["-wal", "-shm", "-journal"]:
                if self.path.with_name(self.path.name + ending).exists():
                    raise DatabaseError("Orphaned database sidecar rejected")
            fd = os.open(self.path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
            os.close(fd)
            with self._connection() as conn:
                conn.execute("BEGIN IMMEDIATE")
                for statement in SCHEMA:
                    conn.execute(statement)
                conn.execute(f"PRAGMA application_id={APPLICATION_ID}")
                conn.execute(f"PRAGMA user_version={SCHEMA_VERSION}")
                conn.execute("INSERT INTO metadata VALUES (?, ?)", ("owner", OWNER))
                conn.commit()
        info = self.path.stat()
        self.identity = (info.st_dev, info.st_ino)

    def _validate_existing(self) -> None:
        try:
            with closing(
                sqlite3.connect(self.path.as_uri() + "?mode=ro&immutable=1", uri=True)
            ) as conn:
                app_id = conn.execute("PRAGMA application_id").fetchone()[0]
                version = conn.execute("PRAGMA user_version").fetchone()[0]
                if app_id != APPLICATION_ID or version != SCHEMA_VERSION:
                    raise DatabaseError("Existing database is unrelated or unsupported")
                owner = conn.execute(
                    "SELECT value FROM metadata WHERE key=?", ("owner",)
                ).fetchone()
                if owner != (OWNER,):
                    raise DatabaseError("Database ownership marker does not match")
                expected = {
                    "metadata",
                    "users",
                    "tenants",
                    "memberships",
                    "projects",
                    "tasks",
                    "sessions",
                    "throttle",
                }
                actual = {
                    row[0]
                    for row in conn.execute(
                        "SELECT name FROM sqlite_master WHERE type='table'"
                    )
                }
                if actual != expected:
                    raise DatabaseError(
                        "Database schema does not match the application"
                    )
                required = {
                    "users": "id,username,display_name,password_hash",
                    "tenants": "id,name",
                    "memberships": "tenant_id,user_id,role",
                    "projects": (
                        "id,tenant_id,name,description,revision,"
                        "created_by,created_at,updated_at"
                    ),
                    "tasks": (
                        "id,tenant_id,project_id,title,description,status,"
                        "assigned_user_id,revision,created_by,created_at,updated_at"
                    ),
                    "sessions": "digest,user_id,created_at,expires_at",
                    "throttle": "key,started_at,attempts",
                }
                for table, columns in required.items():
                    conn.execute(f"SELECT {columns} FROM {table} LIMIT 0")

        except sqlite3.DatabaseError as exc:
            raise DatabaseError("Existing file is not a valid owned database") from exc

    @contextmanager
    def _connection(self) -> Iterator[sqlite3.Connection]:
        conn = sqlite3.connect(
            self.path.as_uri() + "?mode=rw", uri=True, timeout=10, isolation_level=None
        )
        try:
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA foreign_keys=ON")
            yield conn
        finally:
            conn.close()

    @contextmanager
    def connect(self, *, write: bool = False) -> Iterator[sqlite3.Connection]:
        safe_path(self.path)
        info = self.path.stat()
        if (info.st_dev, info.st_ino) != self.identity:
            raise DatabaseError("Database file was replaced; restart after inspection")
        with self._connection() as conn:
            conn.execute("BEGIN IMMEDIATE" if write else "BEGIN")
            try:
                yield conn
                conn.commit()
            except BaseException:
                conn.rollback()
                raise
