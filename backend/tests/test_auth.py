import json
import secrets
import sqlite3
import threading
from concurrent.futures import ThreadPoolExecutor

import pytest
from argon2 import PasswordHasher, Type
from fastapi.testclient import TestClient

from saas import create_app
from saas.auth import COOKIE, Throttled, Unauthorized, digest, session_token

from .conftest import HEADERS, ORIGIN, authenticate, safe_check


def test_cookie_flags_digest_storage_logout_and_expiry(client, credentials, app):
    now = [1800000000]
    app.state.auth.clock = lambda: now[0]
    response = authenticate(client, credentials)
    value = client.cookies.get(COOKIE)
    header = response.headers.get("set-cookie", "")
    safe_check(
        "HttpOnly" in header
        and "SameSite=strict" in header
        and "Max-Age=3600" in header
    )
    safe_check("Domain=" not in header and "Secure" not in header)
    with app.state.auth.database.connect() as conn:
        row = conn.execute("SELECT digest,expires_at FROM sessions").fetchone()
        safe_check(row["digest"] == digest(value) and row["digest"] != value)
        safe_check(row["expires_at"] == now[0] + 3600)
        encoded = conn.execute(
            "SELECT password_hash FROM users WHERE id=?", ("u1",)
        ).fetchone()[0]
        safe_check(encoded.startswith("$argon2id$"))
        safe_check(encoded != credentials.payload()["password"])
    safe_check(response.json()["user"]["id"] == "u1")
    safe_check(
        response.json()["memberships"]
        == [{"tenant_id": "t1", "tenant_name": "Atlas demo", "role": "owner"}]
    )
    now[0] += 3599
    safe_check(client.get("/api/auth/me").status_code == 200)
    now[0] += 1
    safe_check(client.get("/api/auth/me").status_code == 401)
    authenticate(client, credentials)
    current = client.cookies.get(COOKIE)
    safe_check(client.post("/api/auth/logout", json={}).status_code == 204)
    safe_check(client.get("/api/auth/me").status_code == 401)
    safe_check(app.state.auth.database.path.read_bytes().find(current.encode()) < 0)
    safe_check(
        client.get(
            "/api/auth/me", headers={"Cookie": COOKIE + "=" + current}
        ).status_code
        == 401
    )
    safe_check(client.post("/api/auth/logout", json={}).status_code == 204)


def test_default_argon_parameters(app):
    hasher = app.state.auth.hasher
    safe_check(hasher.type == Type.ID)
    safe_check(
        (
            hasher.time_cost,
            hasher.memory_cost,
            hasher.parallelism,
            hasher.hash_len,
            hasher.salt_len,
        )
        == (3, 65536, 4, 32, 16)
    )


def test_generic_failures_and_secret_safe_validation(client, credentials):
    password = secrets.token_urlsafe(24)
    responses = []
    for username in ["SYN-UNKNOWN", "SYN-ATLAS-OWNER"]:
        responses.append(
            client.post(
                "/api/auth/login", json={"username": username, "password": password}
            )
        )
    safe_check(all(r.status_code == 401 for r in responses))
    safe_check(
        responses[0].json() == responses[1].json() == {"detail": "Invalid credentials"}
    )
    for payload in [
        {"username": "invalid", "password": password},
        {**credentials.payload(), "extra": password},
        {"username": True, "password": password},
        {"username": "SYN-ATLAS-OWNER", "password": password * 10},
        {"username": "SYN-ATLAS-OWNER", "password": 123},
        {"username": "SYN-ATLAS-OWNER", "password": ""},
        {"username": "SYN-ATLAS-OWNER\n", "password": password},
        {"username": "SYN-ATLAS-OWNER", "password": "\ud800"},
        {"username": "SYN-ATLAS-OWNER", "password": "\x00"},
    ]:
        # JSON ASCII escaping permits sending invalid Unicode deliberately.
        response = client.post(
            "/api/auth/login",
            content=json.dumps(payload),
            headers={"Content-Type": "application/json"},
        )
        safe_check(response.status_code == 422)
        safe_check(response.json() == {"detail": "Invalid request"})
        safe_check(password not in response.text)
    malformed = client.post(
        "/api/auth/login",
        content="{invalid",
        headers={"Content-Type": "application/json"},
    )
    safe_check(
        malformed.status_code == 422
        and malformed.json() == {"detail": "Invalid request"}
    )


@pytest.mark.parametrize(
    "header",
    [
        "project100_session",
        "project100_session=bad",
        "project100_session=" + ("x" * 43) + "; project100_session=" + ("x" * 43),
    ],
)
def test_malformed_and_duplicate_cookies(client, header):
    safe_check(
        client.get("/api/auth/me", headers={"Cookie": header}).status_code == 401
    )
    safe_check(
        client.post("/api/auth/logout", json={}, headers={"Cookie": header}).status_code
        == 401
    )


def test_cookie_parser_rejects_multiple_headers():
    safe_check(session_token([]) is None)
    safe_check(session_token(["unrelated=value"]) is None)
    with pytest.raises(Unauthorized):
        session_token([COOKIE + "=" + "x" * 43, COOKIE + "=" + "x" * 43])


def test_session_cap_relogin_revokes_and_invalid_cookie_rejected(app, credentials):
    tokens = []
    for _ in range(6):
        with TestClient(app, base_url=ORIGIN, headers=HEADERS) as client:
            authenticate(client, credentials)
            tokens.append(client.cookies.get(COOKIE))
    with app.state.auth.database.connect() as conn:
        safe_check(conn.execute("SELECT count(*) FROM sessions").fetchone()[0] == 5)
    with TestClient(app, base_url=ORIGIN, headers=HEADERS) as client:
        authenticate(client, credentials)
        previous = client.cookies.get(COOKIE)
        authenticate(client, credentials)
        safe_check(
            client.get(
                "/api/auth/me", headers={"Cookie": COOKIE + "=" + previous}
            ).status_code
            == 401
        )
        response = client.post(
            "/api/auth/login",
            json=credentials.payload(),
            headers={"Cookie": COOKIE + "=bad"},
        )
        safe_check(response.status_code == 401)


def test_unknown_user_performs_dummy_hash(app, client, monkeypatch):
    called = []
    original = app.state.auth.hasher.verify

    def verify(_self, encoded, password):
        called.append(True)
        return original(encoded, password)

    monkeypatch.setattr(PasswordHasher, "verify", verify)
    response = client.post(
        "/api/auth/login",
        json={"username": "SYN-UNKNOWN", "password": secrets.token_urlsafe(24)},
    )
    safe_check(response.status_code == 401)
    safe_check(called == [True])


def test_username_throttle_and_reset(client, app, credentials):
    now = [1800000000]
    app.state.auth.clock = lambda: now[0]
    payload = {"username": "SYN-ATLAS-OWNER", "password": secrets.token_urlsafe(24)}
    for _ in range(5):
        safe_check(client.post("/api/auth/login", json=payload).status_code == 401)
    response = client.post("/api/auth/login", json=credentials.payload())
    safe_check(response.status_code == 429 and response.headers["retry-after"] == "60")
    now[0] += 60
    authenticate(client, credentials)
    with app.state.auth.database.connect() as conn:
        safe_check(
            conn.execute(
                "SELECT attempts FROM throttle WHERE key='user:SYN-ATLAS-OWNER'"
            ).fetchone()[0]
            == 0
        )


def test_ip_throttle_ignores_forwarding_and_bounded_capacity(app, client, credentials):
    auth = app.state.auth
    for i in range(30):
        auth.reserve(f"SYN-UNKNOWN-{i}", "testclient")
    response = client.post(
        "/api/auth/login",
        json=credentials.payload(),
        headers={"X-Forwarded-For": "different"},
    )
    safe_check(response.status_code == 429)
    with auth.database.connect(write=True) as conn:
        conn.execute("DELETE FROM throttle")
        conn.executemany(
            "INSERT INTO throttle VALUES (?,?,0)",
            [(f"padding{i}", auth.now()) for i in range(510)],
        )
        conn.execute(
            "INSERT INTO throttle VALUES (?,?,0)", ("user:SYN-ATLAS-OWNER", auth.now())
        )
        conn.execute(
            "INSERT INTO throttle VALUES (?,?,0)", ("ip:testclient", auth.now())
        )
    # Existing keys must still update at the cap: BEFORE INSERT triggers run on UPSERT.
    authenticate(client, credentials)
    response = client.post(
        "/api/auth/login",
        json={"username": "SYN-NEW", "password": secrets.token_urlsafe(24)},
    )
    safe_check(response.status_code == 429)
    with auth.database.connect(write=True) as conn:
        safe_check(conn.execute("SELECT count(*) FROM throttle").fetchone()[0] == 512)
        with pytest.raises(sqlite3.IntegrityError):
            conn.execute(
                "INSERT INTO throttle VALUES (?,?,0)", ("overflow", auth.now())
            )


def test_synchronized_attempt_reservations(app):
    barrier = threading.Barrier(8)

    def reserve(_):
        barrier.wait(timeout=10)
        try:
            app.state.auth.reserve("SYN-RACE", "loopback")
            return True
        except Throttled:
            return False

    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(reserve, range(8)))
    safe_check(sum(results) == 5)


def test_rehash_and_login_transaction_failure(app, credentials, client):
    weak = PasswordHasher(time_cost=1, memory_cost=8192, parallelism=1)
    with app.state.auth.database.connect(write=True) as conn:
        conn.execute(
            "UPDATE users SET password_hash=? WHERE id=?",
            (weak.hash(credentials.payload()["password"]), "u1"),
        )
    authenticate(client, credentials)
    with app.state.auth.database.connect(write=True) as conn:
        encoded = conn.execute(
            "SELECT password_hash FROM users WHERE id='u1'"
        ).fetchone()[0]
        safe_check(not app.state.auth.hasher.check_needs_rehash(encoded))
        before = conn.execute("SELECT count(*) FROM sessions").fetchone()[0]
        conn.execute(
            "CREATE TRIGGER fail_session AFTER INSERT ON sessions BEGIN "
            "SELECT RAISE(ABORT,'injected'); END"
        )
    with pytest.raises(sqlite3.IntegrityError):
        authenticate(client, credentials)
    with app.state.auth.database.connect() as conn:
        safe_check(
            conn.execute("SELECT count(*) FROM sessions").fetchone()[0] == before
        )
    safe_check(client.get("/api/auth/me").status_code == 200)


def test_persisted_session_and_resource_restart(owner, db_path):
    token = owner.cookies.get(COOKIE)
    with TestClient(create_app(db_path), base_url=ORIGIN, headers=HEADERS) as restarted:
        response = restarted.get(
            "/api/tenants/t1/projects", headers={"Cookie": COOKIE + "=" + token}
        )
        safe_check(response.status_code == 200)
        safe_check(len(response.json()) == 2)


@pytest.mark.parametrize(
    "method,path",
    [
        ("GET", "/api/auth/me"),
        ("GET", "/api/tenants"),
        ("GET", "/api/tenants/t1"),
        ("GET", "/api/tenants/t1/members"),
        ("GET", "/api/tenants/t1/projects"),
        ("POST", "/api/tenants/t1/projects"),
        ("GET", "/api/tenants/t1/projects/p1"),
        ("PUT", "/api/tenants/t1/projects/p1"),
        ("DELETE", "/api/tenants/t1/projects/p1"),
        ("GET", "/api/tenants/t1/projects/p1/tasks"),
        ("POST", "/api/tenants/t1/projects/p1/tasks"),
        ("GET", "/api/tenants/t1/projects/p1/tasks/k1"),
        ("PUT", "/api/tenants/t1/projects/p1/tasks/k1"),
        ("DELETE", "/api/tenants/t1/projects/p1/tasks/k1"),
    ],
)
def test_anonymous_matrix(client, method, path, project_data, task_data):
    payload = task_data if "/tasks" in path else project_data
    if method == "PUT":
        payload = {**payload, "expected_revision": 1}
    if method == "DELETE":
        payload = {"expected_revision": 1}
    response = client.request(method, path, json=payload if method != "GET" else None)
    safe_check(response.status_code == 401)


def test_ambiguous_cookie_neither_revokes_nor_creates(owner, credentials, app):
    value = owner.cookies.get(COOKIE)
    with app.state.auth.database.connect() as conn:
        before = conn.execute("SELECT count(*) FROM sessions").fetchone()[0]
    ambiguous = COOKIE + "=" + value + "; " + COOKIE + "=" + value
    for path, payload in [
        ("/api/auth/login", credentials.payload()),
        ("/api/auth/logout", {}),
    ]:
        response = owner.post(path, json=payload, headers={"Cookie": ambiguous})
        safe_check(response.status_code == 401)
        safe_check("set-cookie" not in response.headers)
    with app.state.auth.database.connect() as conn:
        safe_check(
            conn.execute("SELECT count(*) FROM sessions").fetchone()[0] == before
        )
    safe_check(owner.get("/api/auth/me").status_code == 200)


def test_success_cannot_release_newer_throttle_window(
    client, app, credentials, monkeypatch
):
    auth = app.state.auth
    now = [1800000000]
    auth.clock = lambda: now[0]
    original = PasswordHasher.verify

    def delayed(self, encoded, password):
        valid = original(self, encoded, password)
        now[0] += 60
        auth.reserve("SYN-ATLAS-OWNER", "new-client")
        return valid

    monkeypatch.setattr(PasswordHasher, "verify", delayed)
    authenticate(client, credentials)
    with auth.database.connect() as conn:
        row = conn.execute(
            "SELECT attempts,started_at FROM throttle WHERE key='user:SYN-ATLAS-OWNER'"
        ).fetchone()
        safe_check(row["attempts"] == 1 and row["started_at"] == now[0])


def test_changed_password_during_hash_rejects_session(
    client, app, credentials, monkeypatch
):
    original = PasswordHasher.verify

    def changed(self, encoded, password):
        valid = original(self, encoded, password)
        with app.state.auth.database.connect(write=True) as conn:
            conn.execute("UPDATE users SET password_hash='invalidated' WHERE id='u1'")
        return valid

    monkeypatch.setattr(PasswordHasher, "verify", changed)
    response = client.post("/api/auth/login", json=credentials.payload())
    safe_check(response.status_code == 401)
    with app.state.auth.database.connect() as conn:
        safe_check(conn.execute("SELECT count(*) FROM sessions").fetchone()[0] == 0)


def test_two_concurrent_hash_limit(app, credentials, monkeypatch):
    import time

    original = PasswordHasher.verify
    lock = threading.Lock()
    active = 0
    maximum = 0
    barrier = threading.Barrier(4)

    def measured(self, encoded, password):
        nonlocal active, maximum
        with lock:
            active += 1
            maximum = max(active, maximum)
        try:
            time.sleep(0.03)
            return original(self, encoded, password)
        finally:
            with lock:
                active -= 1

    monkeypatch.setattr(PasswordHasher, "verify", measured)

    def login(_):
        barrier.wait(timeout=10)
        with TestClient(app, base_url=ORIGIN, headers=HEADERS) as client:
            authenticate(client, credentials)

    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(login, range(4)))
    safe_check(maximum == 2)


def test_authentication_never_comes_from_headers_or_query(client):
    response = client.get(
        "/api/tenants?session=pretend",
        headers={
            "Authorization": "Bearer pretend",
            "X-Actor-ID": "u1",
            "X-Tenant-ID": "t1",
            "X-Role": "owner",
        },
    )
    safe_check(response.status_code == 401)
