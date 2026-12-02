import json
import sqlite3
import threading
from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi.testclient import TestClient

from saas.db import MAX_REVISION

from .conftest import HEADERS, ORIGIN, authenticate

P = "/api/tenants/t1/projects"
T = P + "/p1/tasks"


def test_profile_and_membership_lists(owner, member):
    # owner and member share this fixture client; member is the latest identity.
    assert [r["id"] for r in member.get("/api/tenants").json()] == ["t1", "t2"]
    assert member.get("/api/tenants/t1").json() == {
        "id": "t1",
        "name": "Atlas demo",
        "role": "member",
    }
    assert [r["user_id"] for r in member.get("/api/tenants/t1/members").json()] == [
        "u1",
        "u3",
    ]
    assert member.get("/api/tenants/missing").status_code == 404


@pytest.mark.parametrize(
    "method,path",
    [
        ("GET", "/api/tenants/t2"),
        ("GET", "/api/tenants/t2/members"),
        ("GET", "/api/tenants/t2/projects"),
        ("POST", "/api/tenants/t2/projects"),
        ("GET", "/api/tenants/t2/projects/p3"),
        ("PUT", "/api/tenants/t2/projects/p3"),
        ("DELETE", "/api/tenants/t2/projects/p3"),
        ("GET", "/api/tenants/t2/projects/p3/tasks"),
        ("POST", "/api/tenants/t2/projects/p3/tasks"),
        ("GET", "/api/tenants/t2/projects/p3/tasks/k4"),
        ("PUT", "/api/tenants/t2/projects/p3/tasks/k4"),
        ("DELETE", "/api/tenants/t2/projects/p3/tasks/k4"),
    ],
)
def test_foreign_tenant_matrix(owner, method, path, project_data, task_data):
    payload = task_data if "/tasks" in path else project_data
    if method == "PUT":
        payload = {**payload, "expected_revision": 1}
    if method == "DELETE":
        payload = {"expected_revision": 1}
    response = owner.request(
        method,
        path,
        json=payload if method != "GET" else None,
        headers={"X-Tenant-ID": "t2", "X-Actor-ID": "u2"},
    )
    assert response.status_code == 404
    assert "latest" not in response.json()


@pytest.mark.parametrize(
    "path", [P + "/p3", P + "/p3/tasks", P + "/p3/tasks/k4", T + "/k4", T + "/missing"]
)
def test_foreign_or_missing_resource_ids(owner, path):
    assert owner.get(path).status_code == 404


def test_member_owner_policy_and_task_crud(member, project_data, task_data):
    assert member.post(P, json=project_data).status_code == 403
    assert (
        member.put(P + "/p1", json={**project_data, "expected_revision": 1}).status_code
        == 403
    )
    assert (
        member.request("DELETE", P + "/p2", json={"expected_revision": 1}).status_code
        == 403
    )
    created = member.post(T, json=task_data)
    assert created.status_code == 201
    task = created.json()
    path = T + "/" + task["id"]
    assert task["created_by"] == "u3"
    changed = member.put(
        path, json={**task_data, "status": "done", "expected_revision": 1}
    ).json()
    assert changed["revision"] == 2
    assert member.get(path).json() == changed
    assert (
        member.request("DELETE", path, json={"expected_revision": 2}).status_code == 204
    )
    assert member.get(path).status_code == 404
    assert member.get("/api/tenants/t2/projects/p3/tasks").status_code == 200


def test_projects_revision_noop_nonempty_and_delete(owner, project_data):
    response = owner.post(P, json=project_data)
    assert response.status_code == 201
    project = response.json()
    path = P + "/" + project["id"]
    assert project["created_by"] == "u1" and project["task_count"] == 0
    assert (
        owner.put(path, json={**project_data, "expected_revision": 1}).json() == project
    )
    changed = owner.put(
        path, json={**project_data, "name": "Changed", "expected_revision": 1}
    ).json()
    assert changed["revision"] == 2
    stale = owner.put(
        path, json={**project_data, "name": "Changed", "expected_revision": 1}
    )
    assert stale.status_code == 409 and stale.json()["latest"] == changed
    assert (
        owner.request("DELETE", path, json={"expected_revision": 1}).status_code == 409
    )
    assert (
        owner.request("DELETE", path, json={"expected_revision": 2}).status_code == 204
    )
    assert owner.get(path).status_code == 404
    nonempty = owner.request("DELETE", P + "/p1", json={"expected_revision": 1})
    assert nonempty.status_code == 409 and nonempty.json()["latest"]["task_count"] == 3


def test_task_noop_stale_assignment_filters(owner, task_data):
    first = owner.get(T + "/k1").json()
    fields = {key: first[key] for key in task_data}
    assert owner.put(T + "/k1", json={**fields, "expected_revision": 1}).json() == first
    changed = owner.put(
        T + "/k1", json={**fields, "assigned_user_id": "u3", "expected_revision": 1}
    ).json()
    assert changed["assigned_user_name"] == "Demo shared member"
    stale = owner.put(T + "/k1", json={**fields, "expected_revision": 1})
    assert stale.status_code == 409 and stale.json()["latest"] == changed
    assert (
        owner.request("DELETE", T + "/k1", json={"expected_revision": 1}).status_code
        == 409
    )
    assert (
        owner.post(T, json={**task_data, "assigned_user_id": "u2"}).status_code == 404
    )
    assert (
        owner.put(
            T + "/k1", json={**fields, "assigned_user_id": "u2", "expected_revision": 2}
        ).status_code
        == 404
    )
    assert owner.get(T + "/k1").json() == changed
    assert [
        r["id"]
        for r in owner.get(
            T,
            params={
                "q": "NAVIGATION",
                "status": "in_progress",
                "assigned_user_id": "u3",
            },
        ).json()
    ] == ["k2"]
    assert [
        r["id"] for r in owner.get(T, params={"assigned_user_id": "unassigned"}).json()
    ] == ["k3"]
    assert owner.get(T, params={"assigned_user_id": "u2"}).status_code == 404
    assert owner.get(T, params={"q": "' OR 1=1 --"}).json() == []
    assert owner.get(P + "/p1").json()["revision"] == 1


@pytest.mark.parametrize("value", [True, 1.0, "1", 0, -1, MAX_REVISION + 1])
def test_strict_revision(owner, project_data, value):
    assert (
        owner.put(
            P + "/p1", json={**project_data, "expected_revision": value}
        ).status_code
        == 422
    )


@pytest.mark.parametrize(
    "payload",
    [
        {"name": " ", "description": ""},
        {"name": "x" * 121, "description": ""},
        {"name": "x", "description": "x" * 2001},
        {"name": "x", "description": "", "tenant_id": "t2"},
        {"name": "x", "description": "", "created_by": "u2"},
        {"name": "x", "description": "\x00"},
        {"name": "x", "description": "\ud800"},
    ],
)
def test_project_validation(owner, payload):
    assert (
        owner.post(
            P, content=json.dumps(payload), headers={"Content-Type": "application/json"}
        ).status_code
        == 422
    )


def test_task_validation_and_literal_text(owner, task_data):
    for updates in [
        {"title": " "},
        {"title": "x" * 161},
        {"description": "x" * 4001},
        {"status": "invalid"},
        {"assigned_user_id": True},
        {"project_id": "p3"},
    ]:
        assert owner.post(T, json={**task_data, **updates}).status_code == 422
    literal = "<script>alert(1)</script> café 🪴"
    task = owner.post(T, json={**task_data, "description": literal}).json()
    assert task["description"] == literal
    assert owner.get(T, params={"status": "bad"}).status_code == 422
    assert owner.get(T, params={"q": "x" * 201}).status_code == 422


def test_revision_ceilings_allow_noop(owner, app, project_data, task_data):
    database = app.state.auth.database
    with database.connect(write=True) as conn:
        conn.execute("UPDATE projects SET revision=? WHERE id=?", (MAX_REVISION, "p1"))
        conn.execute("UPDATE tasks SET revision=? WHERE id=?", (MAX_REVISION, "k1"))
    assert (
        owner.put(
            P + "/p1", json={**project_data, "expected_revision": MAX_REVISION}
        ).status_code
        == 409
    )
    current = owner.get(P + "/p1").json()
    assert (
        owner.put(
            P + "/p1",
            json={key: current[key] for key in ["name", "description"]}
            | {"expected_revision": MAX_REVISION},
        ).json()
        == current
    )
    assert (
        owner.put(
            T + "/k1", json={**task_data, "expected_revision": MAX_REVISION}
        ).status_code
        == 409
    )


def test_current_membership_and_role_checked(owner, app):
    with app.state.auth.database.connect(write=True) as conn:
        conn.execute(
            "UPDATE memberships SET role='member' WHERE tenant_id='t1' AND user_id='u1'"
        )
    assert (
        owner.request("DELETE", P + "/p2", json={"expected_revision": 1}).status_code
        == 403
    )
    with app.state.auth.database.connect(write=True) as conn:
        conn.execute("INSERT INTO tenants VALUES ('t3','Temporary')")
        conn.execute("INSERT INTO memberships VALUES ('t3','u1','member')")
    assert owner.get("/api/tenants/t3/projects").status_code == 200
    with app.state.auth.database.connect(write=True) as conn:
        conn.execute("DELETE FROM memberships WHERE tenant_id='t3'")
    assert owner.get("/api/tenants/t3/projects").status_code == 404


def test_atomic_late_failure_rolls_back(owner, app, project_data, task_data):
    database = app.state.auth.database
    with database.connect(write=True) as conn:
        conn.execute(
            "CREATE TRIGGER fail_task AFTER UPDATE ON tasks BEGIN SELECT "
            "RAISE(ABORT,'injected'); END"
        )
        conn.execute(
            "CREATE TRIGGER fail_project AFTER INSERT ON projects BEGIN "
            "SELECT RAISE(ABORT,'injected'); END"
        )
    old = owner.get(T + "/k1").json()
    with pytest.raises(sqlite3.IntegrityError):
        owner.put(T + "/k1", json={**task_data, "expected_revision": 1})
    assert owner.get(T + "/k1").json() == old
    with pytest.raises(sqlite3.IntegrityError):
        owner.post(P, json=project_data)
    assert len(owner.get(P).json()) == 2


def test_scoped_foreign_keys(app):
    with app.state.auth.database.connect(write=True) as conn:
        for statement in [
            "UPDATE tasks SET project_id='p3' WHERE id='k1'",
            "UPDATE tasks SET assigned_user_id='u2' WHERE id='k1'",
            "UPDATE tasks SET created_by='u2' WHERE id='k1'",
            "UPDATE projects SET created_by='u2' WHERE id='p1'",
        ]:
            with pytest.raises(sqlite3.IntegrityError):
                conn.execute(statement)


def test_synchronized_update_race(app, credentials, project_data):
    barrier = threading.Barrier(2)

    def update(name):
        with TestClient(app, base_url=ORIGIN, headers=HEADERS) as client:
            authenticate(client, credentials)
            barrier.wait(timeout=10)
            return client.put(
                P + "/p1", json={**project_data, "name": name, "expected_revision": 1}
            ).status_code

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(update, ["First", "Second"]))
    assert sorted(results) == [200, 409]


def test_authorization_and_resource_share_transaction(
    app, owner, monkeypatch, project_data
):
    service = app.state.workspace
    original = service.authorize
    observed = []

    def inspect(conn, *args, **kwargs):
        observed.append(conn.in_transaction)
        return original(conn, *args, **kwargs)

    monkeypatch.setattr(service, "authorize", inspect)
    owner.get(P)
    owner.post(P, json=project_data)
    assert observed == [True, True]


def test_project_and_task_caps(owner, app, project_data, task_data):
    database = app.state.auth.database
    with database.connect(write=True) as conn:
        for i in range(98):
            conn.execute(
                "INSERT INTO projects SELECT "
                "?,tenant_id,name,description,1,created_by,created_at,updated_at "
                "FROM projects WHERE id='p1'",
                (f"extra{i}",),
            )
        for i in range(197):
            conn.execute(
                "INSERT INTO tasks SELECT "
                "?,tenant_id,project_id,title,description,status,assigned_user_id"
                ",1,created_by,created_at,updated_at FROM tasks WHERE id='k1'",
                (f"extra{i}",),
            )
    assert owner.post(P, json=project_data).status_code == 422
    assert owner.post(T, json=task_data).status_code == 422
    with database.connect(write=True) as conn:
        with pytest.raises(sqlite3.IntegrityError):
            conn.execute(
                "INSERT INTO projects SELECT "
                "'overflow',tenant_id,name,description,1,created_by,created_at,up"
                "dated_at FROM projects WHERE id='p1'"
            )
        with pytest.raises(sqlite3.IntegrityError):
            conn.execute(
                "INSERT INTO tasks SELECT "
                "'overflow',tenant_id,project_id,title,description,status,assigne"
                "d_user_id,1,created_by,created_at,updated_at FROM tasks WHERE "
                "id='k1'"
            )


def test_synchronized_update_delete_race(app, credentials, task_data):
    barrier = threading.Barrier(2)

    def mutate(method):
        with TestClient(app, base_url=ORIGIN, headers=HEADERS) as client:
            authenticate(client, credentials)
            barrier.wait(timeout=10)
            payload = {"expected_revision": 1}
            if method == "PUT":
                payload = {**task_data, **payload}
            return client.request(method, T + "/k1", json=payload).status_code

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(mutate, ["PUT", "DELETE"]))
    assert sorted(results) in [[200, 409], [204, 404]]


def test_delete_rollback_preserves_resource(owner, app):
    with app.state.auth.database.connect(write=True) as conn:
        conn.execute(
            "CREATE TRIGGER fail_delete AFTER DELETE ON tasks "
            "BEGIN SELECT RAISE(ABORT,'injected'); END"
        )
    before = owner.get(T + "/k1").json()
    with pytest.raises(sqlite3.IntegrityError):
        owner.request("DELETE", T + "/k1", json={"expected_revision": 1})
    assert owner.get(T + "/k1").json() == before


@pytest.mark.parametrize(
    "table,operation,path,payload",
    [
        (
            "projects",
            "UPDATE",
            P + "/p2",
            {"name": "Changed", "description": "", "expected_revision": 1},
        ),
        ("projects", "DELETE", P + "/p2", {"expected_revision": 1}),
        (
            "tasks",
            "INSERT",
            T,
            {
                "title": "New",
                "description": "",
                "status": "todo",
                "assigned_user_id": None,
            },
        ),
    ],
)
def test_remaining_late_mutation_failures_roll_back(
    owner, app, table, operation, path, payload
):
    with app.state.auth.database.connect(write=True) as conn:
        conn.execute(
            f"CREATE TRIGGER fail_write AFTER {operation} ON {table} "
            "BEGIN SELECT RAISE(ABORT,'injected'); END"
        )
    before = owner.get(path).json()
    method = {"UPDATE": "PUT", "DELETE": "DELETE", "INSERT": "POST"}[operation]
    with pytest.raises(sqlite3.IntegrityError):
        owner.request(method, path, json=payload)
    assert owner.get(path).json() == before
