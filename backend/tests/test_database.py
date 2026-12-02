import os
import sqlite3

import pytest

from saas.db import APPLICATION_ID, Database, DatabaseError


def test_reject_foreign_database_without_changes(db_path):
    conn = sqlite3.connect(db_path)
    conn.execute("CREATE TABLE precious(data TEXT)")
    conn.execute("INSERT INTO precious VALUES ('preserved')")
    conn.commit()
    conn.close()
    before = db_path.read_bytes()
    with pytest.raises(DatabaseError, match="unrelated"):
        Database(db_path)
    assert db_path.read_bytes() == before
    conn = sqlite3.connect(db_path)
    assert conn.execute("SELECT data FROM precious").fetchone() == ("preserved",)
    conn.close()


def test_reject_foreign_wal_without_side_effects(db_path):
    conn = sqlite3.connect(db_path)
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("CREATE TABLE precious(data TEXT)")
    conn.commit()
    files = [
        db_path,
        db_path.with_name(db_path.name + "-wal"),
        db_path.with_name(db_path.name + "-shm"),
    ]
    before = {p: p.read_bytes() for p in files}
    with pytest.raises(DatabaseError):
        Database(db_path)
    assert {p: p.read_bytes() for p in files} == before
    conn.close()


@pytest.mark.parametrize("contents", [b"", b"not a database"])
def test_existing_empty_or_non_database_refused(db_path, contents):
    db_path.write_bytes(contents)
    with pytest.raises(DatabaseError):
        Database(db_path)
    assert db_path.read_bytes() == contents


def test_unsafe_paths(tmp_path, db_path):
    with pytest.raises(DatabaseError, match="end in"):
        Database(tmp_path / "data.txt")
    db_path.mkdir()
    with pytest.raises(DatabaseError, match="regular"):
        Database(db_path)
    db_path.rmdir()
    target = tmp_path / "target.sqlite3"
    target.write_text("untouched")
    db_path.symlink_to(target)
    with pytest.raises(DatabaseError, match="symbolic"):
        Database(db_path)
    assert target.read_text() == "untouched"
    db_path.unlink()
    parent = tmp_path / "alias"
    parent.symlink_to(tmp_path, target_is_directory=True)
    with pytest.raises(DatabaseError, match="symbolic"):
        Database(parent / "new.sqlite3")
    os.link(target, db_path)
    with pytest.raises(DatabaseError, match="one link"):
        Database(db_path)


def test_sidecars_rejected_before_creating_database(tmp_path, db_path):
    sidecar = db_path.with_name(db_path.name + "-wal")
    sidecar.write_text("orphan")
    with pytest.raises(DatabaseError, match="Orphaned"):
        Database(db_path)
    assert not db_path.exists()
    sidecar.unlink()
    target = tmp_path / "target"
    target.write_text("preserve")
    sidecar.symlink_to(target)
    with pytest.raises(DatabaseError, match="sidecar"):
        Database(db_path)
    assert target.read_text() == "preserve"


def test_invalid_schema_version_and_owner(db_path):
    database = Database(db_path)
    with database.connect(write=True) as conn:
        conn.execute("PRAGMA user_version=2")
    with pytest.raises(DatabaseError, match="unsupported"):
        Database(db_path)
    with database.connect(write=True) as conn:
        conn.execute("PRAGMA user_version=1")
        conn.execute("UPDATE metadata SET value='foreign' WHERE key='owner'")
    with pytest.raises(DatabaseError, match="ownership"):
        Database(db_path)
    with database.connect(write=True) as conn:
        conn.execute("UPDATE metadata SET value='project100-saas' WHERE key='owner'")
        conn.execute("DROP TABLE sessions")
    with pytest.raises(DatabaseError, match="schema"):
        Database(db_path)


def test_missing_columns_detected(db_path):
    database = Database(db_path)
    with database.connect(write=True) as conn:
        conn.execute("DROP TABLE sessions")
        conn.execute("CREATE TABLE sessions (wrong TEXT)")
    with pytest.raises(DatabaseError):
        Database(db_path)


def test_replacement_refused_and_permissions(db_path):
    database = Database(db_path)
    assert db_path.stat().st_mode & 0o777 == 0o600
    original = db_path.with_name("original.sqlite3")
    db_path.rename(original)
    Database(db_path)
    with pytest.raises(DatabaseError, match="replaced"), database.connect():
        pass


def test_ownership_and_connection_lifecycle(db_path):
    database = Database(db_path)
    with database.connect() as conn:
        assert conn.execute("PRAGMA application_id").fetchone()[0] == APPLICATION_ID
        assert conn.execute("PRAGMA foreign_keys").fetchone()[0] == 1
    with pytest.raises(sqlite3.ProgrammingError):
        conn.execute("SELECT 1")
    reopened = Database(db_path)
    with reopened.connect() as conn:
        assert conn.execute("SELECT COUNT(*) FROM sessions").fetchone()[0] == 0


def test_connection_setup_failure_still_closes(db_path, monkeypatch):
    database = Database(db_path)

    class FailedConnection:
        closed = False

        def execute(self, _statement):
            raise RuntimeError("Injected connection setup failure")

        def close(self):
            self.closed = True

    connection = FailedConnection()
    monkeypatch.setattr(sqlite3, "connect", lambda *args, **kwargs: connection)
    with pytest.raises(RuntimeError, match="setup failure"), database._connection():
        pass
    assert connection.closed
