import json
import shutil

import pytest
from fastapi.testclient import TestClient

from saas import create_app
from saas.provision import provision

ORIGIN = "http://127.0.0.1:8040"
HEADERS = {"Origin": ORIGIN, "X-Requested-With": "Project100"}


def safe_check(condition, message="Secret-safe verification failed"):
    if not condition:
        pytest.fail(message, pytrace=False)


class Credentials:
    def __init__(self, users):
        self.users = users

    def __repr__(self):
        return "<disposable credentials redacted>"

    def payload(self, index=0):
        user = self.users[index]
        return {"username": user["username"], "password": user["password"]}


@pytest.fixture(scope="session")
def template(tmp_path_factory):
    root = tmp_path_factory.mktemp("demo")
    database = root / "template.sqlite3"
    app = create_app(database)
    path = provision(app.state.auth, root / ".qa/credentials.json", root)
    credentials = Credentials(json.loads(path.read_text())["users"])
    path.unlink()
    return database, credentials


@pytest.fixture
def db_path(tmp_path):
    return tmp_path / "saas.sqlite3"


@pytest.fixture
def app(db_path, template):
    shutil.copyfile(template[0], db_path)
    return create_app(db_path)


@pytest.fixture
def credentials(template):
    return template[1]


@pytest.fixture
def client(app):
    with TestClient(app, base_url=ORIGIN, headers=HEADERS) as connection:
        yield connection


def authenticate(client, credentials, index=0):
    response = client.post("/api/auth/login", json=credentials.payload(index))
    safe_check(response.status_code == 200, "Disposable login failed")
    return response


@pytest.fixture
def owner(client, credentials):
    authenticate(client, credentials)
    return client


@pytest.fixture
def member(client, credentials):
    authenticate(client, credentials, 2)
    return client


@pytest.fixture
def project_data():
    return {"name": "Synthetic project", "description": "Fictional fixture"}


@pytest.fixture
def task_data():
    return {
        "title": "Synthetic task",
        "description": "Plain text",
        "status": "todo",
        "assigned_user_id": None,
    }
