"""Opaque digest-only sessions and bounded persistent attempt reservations."""

import hashlib
import re
import secrets
import threading
import time
from collections.abc import Callable
from datetime import UTC, datetime

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError

from .db import Database
from .models import Login

COOKIE = "project100_session"
SESSION_SECONDS = 3600


def timestamp(seconds: int) -> str:
    return datetime.fromtimestamp(seconds, UTC).isoformat().replace("+00:00", "Z")


def digest(token: str) -> str:
    return hashlib.sha256(token.encode("ascii")).hexdigest()


def session_token(cookie_headers: list[str]) -> str | None:
    values = []
    for header in cookie_headers:
        for part in header.split(";"):
            name, separator, value = part.strip().partition("=")
            if name == COOKIE:
                if not separator:
                    raise Unauthorized()
                values.append(value)
    if not values:
        return None
    if len(values) != 1 or not re.fullmatch(r"[A-Za-z0-9_-]{43}", values[0]):
        raise Unauthorized()
    return values[0]


class Unauthorized(Exception):
    pass


class InvalidCredentials(Exception):
    pass


class Throttled(Exception):
    pass


class Auth:
    def __init__(self, database: Database, clock: Callable[[], float] = time.time):
        self.database = database
        self.clock = clock
        self.hasher = PasswordHasher()
        self.hash_slots = threading.BoundedSemaphore(2)
        self.dummy_hash = self.hasher.hash(secrets.token_urlsafe(32))

    def now(self) -> int:
        return int(self.clock())

    def user(self, conn, token: str | None):
        if token is None:
            raise Unauthorized()
        row = conn.execute(
            "SELECT u.id,u.username,u.display_name,s.expires_at FROM sessions s "
            "JOIN users u ON u.id=s.user_id WHERE s.digest=? AND s.expires_at>?",
            (digest(token), self.now()),
        ).fetchone()
        if row is None:
            raise Unauthorized()
        return dict(row)

    def profile(self, conn, user):
        memberships = [
            dict(row)
            for row in conn.execute(
                "SELECT m.tenant_id,t.name AS tenant_name,m.role FROM memberships m "
                "JOIN tenants t ON t.id=m.tenant_id WHERE m.user_id=? "
                "ORDER BY t.name,t.id",
                (user["id"],),
            )
        ]
        return {
            "user": {key: user[key] for key in ["id", "username", "display_name"]},
            "memberships": memberships,
            "expires_at": timestamp(user["expires_at"]),
        }

    def me(self, token):
        with self.database.connect() as conn:
            return self.profile(conn, self.user(conn, token))

    def reserve(self, username: str, client_ip: str) -> int:
        now = self.now()
        keys = [("user:" + username, 5), ("ip:" + client_ip, 30)]
        with self.database.connect(write=True) as conn:
            conn.execute("DELETE FROM throttle WHERE started_at<=?", (now - 60,))
            rows = {
                key: conn.execute(
                    "SELECT * FROM throttle WHERE key=?", (key,)
                ).fetchone()
                for key, _ in keys
            }
            count = conn.execute("SELECT count(*) FROM throttle").fetchone()[0]
            if count + sum(row is None for row in rows.values()) > 512:
                raise Throttled()
            for key, limit in keys:
                if rows[key] is not None and rows[key]["attempts"] >= limit:
                    raise Throttled()
            for key, _ in keys:
                conn.execute(
                    "INSERT INTO throttle VALUES (?,?,1) ON CONFLICT(key) "
                    "DO UPDATE SET attempts=attempts+1",
                    (key, now),
                )
            return rows[keys[0][0]]["started_at"] if rows[keys[0][0]] else now

    def login(self, data: Login, client_ip: str, previous_token: str | None):
        reservation = self.reserve(data.username, client_ip)
        with self.database.connect() as conn:
            record = conn.execute(
                "SELECT * FROM users WHERE username=?", (data.username,)
            ).fetchone()
        encoded = record["password_hash"] if record else self.dummy_hash
        with self.hash_slots:
            try:
                valid = self.hasher.verify(encoded, data.password.get_secret_value())
            except (VerificationError, InvalidHashError):
                valid = False
            if not valid or record is None:
                raise InvalidCredentials()
            replacement = (
                self.hasher.hash(data.password.get_secret_value())
                if self.hasher.check_needs_rehash(encoded)
                else None
            )
        token = secrets.token_urlsafe(32)
        now = self.now()
        with self.database.connect(write=True) as conn:
            current = conn.execute(
                "SELECT password_hash FROM users WHERE id=?", (record["id"],)
            ).fetchone()
            if current is None or current["password_hash"] != encoded:
                raise InvalidCredentials()
            conn.execute(
                "UPDATE throttle SET attempts=attempts-1 WHERE key=? "
                "AND started_at=? AND attempts>0",
                ("user:" + data.username, reservation),
            )
            conn.execute("DELETE FROM sessions WHERE expires_at<=?", (now,))
            if previous_token is not None:
                conn.execute(
                    "DELETE FROM sessions WHERE digest=?", (digest(previous_token),)
                )
            active = conn.execute(
                "SELECT digest FROM sessions WHERE user_id=? "
                "ORDER BY created_at,digest",
                (record["id"],),
            ).fetchall()
            for old in active[: max(0, len(active) - 4)]:
                conn.execute("DELETE FROM sessions WHERE digest=?", (old["digest"],))
            if replacement:
                conn.execute(
                    "UPDATE users SET password_hash=? WHERE id=?",
                    (replacement, record["id"]),
                )
            conn.execute(
                "INSERT INTO sessions VALUES (?,?,?,?)",
                (digest(token), record["id"], now, now + SESSION_SECONDS),
            )
            result = self.profile(conn, self.user(conn, token))
        return token, result

    def logout(self, token):
        with self.database.connect(write=True) as conn:
            if token is not None:
                conn.execute("DELETE FROM sessions WHERE digest=?", (digest(token),))
