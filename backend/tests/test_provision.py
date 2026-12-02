import json
import os

import pytest

from saas import create_app
from saas.provision import credential_path, provision

from .conftest import safe_check


def test_provision_permissions_unique_secrets_and_no_overwrite(tmp_path):
    app = create_app(tmp_path / "owned.sqlite3")
    destination = tmp_path / ".qa/demo.json"
    provision(app.state.auth, destination, tmp_path)
    safe_check(destination.stat().st_mode & 0o777 == 0o600)
    users = json.loads(destination.read_text())["users"]
    safe_check(len({row["password"] for row in users}) == 3)
    before = destination.read_bytes()
    with pytest.raises(ValueError):
        provision(app.state.auth, destination, tmp_path)
    safe_check(destination.read_bytes() == before)
    with pytest.raises(ValueError):
        provision(app.state.auth, tmp_path / ".qa/other.json", tmp_path)
    assert not (tmp_path / ".qa/other.json").exists()


def test_nonempty_owned_domain_rejected(tmp_path):
    app = create_app(tmp_path / "owned.sqlite3")
    with app.state.auth.database.connect(write=True) as conn:
        conn.execute("INSERT INTO tenants VALUES ('prior','Preserved')")
    destination = tmp_path / ".qa/demo.json"
    with pytest.raises(ValueError):
        provision(app.state.auth, destination, tmp_path)
    assert not destination.exists()
    with app.state.auth.database.connect() as conn:
        assert conn.execute("SELECT name FROM tenants").fetchone()[0] == "Preserved"
        assert conn.execute("SELECT count(*) FROM users").fetchone()[0] == 0


def test_credential_path_policy(tmp_path):
    with pytest.raises(ValueError):
        credential_path(tmp_path / "unsafe.json", tmp_path)
    external = tmp_path / "external"
    external.mkdir()
    (tmp_path / ".qa").symlink_to(external, target_is_directory=True)
    with pytest.raises(ValueError):
        credential_path(tmp_path / ".qa/demo.json", tmp_path)


def test_fsync_failure_rolls_back_database_and_owned_file(tmp_path, monkeypatch):
    app = create_app(tmp_path / "owned.sqlite3")
    destination = tmp_path / ".qa/demo.json"

    def failure(_fd):
        raise OSError("Injected sync failure")

    monkeypatch.setattr(os, "fsync", failure)
    with pytest.raises(OSError):
        provision(app.state.auth, destination, tmp_path)
    assert not destination.exists()
    with app.state.auth.database.connect() as conn:
        assert conn.execute("SELECT count(*) FROM users").fetchone()[0] == 0
        assert conn.execute("SELECT count(*) FROM projects").fetchone()[0] == 0


def test_cleanup_does_not_unlink_replaced_inode(tmp_path, monkeypatch):
    app = create_app(tmp_path / "owned.sqlite3")
    destination = tmp_path / ".qa/demo.json"
    original = tmp_path / ".qa/original.json"

    def replacement(_fd):
        destination.rename(original)
        destination.write_text("Externally replaced file")
        raise OSError("Injected replacement")

    monkeypatch.setattr(os, "fsync", replacement)
    with pytest.raises(OSError):
        provision(app.state.auth, destination, tmp_path)
    assert destination.read_text() == "Externally replaced file"
    original.unlink()
    with app.state.auth.database.connect() as conn:
        assert conn.execute("SELECT count(*) FROM users").fetchone()[0] == 0
