import json
import sys

import pytest

from saas.__main__ import main

from .conftest import safe_check


def test_cli_serve_loopback_and_origin_configuration(tmp_path, monkeypatch):
    observed = {}

    def run(app, **kwargs):
        observed.update(kwargs)
        observed["database"] = app.state.auth.database.path

    monkeypatch.setattr("saas.__main__.uvicorn.run", run)
    database = tmp_path / "cli.sqlite3"
    monkeypatch.setattr(
        sys, "argv", ["saas", "serve", "--db", str(database), "--port", "8888"]
    )
    main()
    assert observed == {
        "host": "127.0.0.1",
        "port": 8888,
        "log_level": "warning",
        "access_log": False,
        "database": database,
    }


def test_invalid_port_and_missing_command(monkeypatch):
    for arguments in [["saas", "serve", "--port", "0"], ["saas"]]:
        monkeypatch.setattr(sys, "argv", arguments)
        with pytest.raises(SystemExit) as caught:
            main()
        assert caught.value.code == 2


def test_cli_provision_path_only_and_repeat_error(tmp_path, monkeypatch, capsys):
    (tmp_path / ".git").mkdir()
    monkeypatch.chdir(tmp_path)
    destination = tmp_path / ".qa/demo.json"
    monkeypatch.setattr(
        sys,
        "argv",
        [
            "saas",
            "provision-demo",
            "--db",
            str(tmp_path / "cli.sqlite3"),
            "--credentials-file",
            str(destination),
        ],
    )
    main()
    output = capsys.readouterr()
    safe_check(output.out == str(destination) + "\n" and output.err == "")
    users = json.loads(destination.read_text())["users"]
    safe_check(all(user["password"] not in output.out for user in users))
    with pytest.raises(SystemExit) as caught:
        main()
    safe_check(caught.value.code == 2)
    failure = capsys.readouterr()
    safe_check(all(user["password"] not in failure.err for user in users))
