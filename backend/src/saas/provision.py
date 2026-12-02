"""Generate disposable credentials without printing or retaining raw auth tokens."""

import json
import os
import secrets
from pathlib import Path

from .auth import Auth

USERS = [
    ("u1", "SYN-ATLAS-OWNER", "Demo Atlas owner"),
    ("u2", "SYN-CEDAR-OWNER", "Demo Cedar owner"),
    ("u3", "SYN-SHARED-MEMBER", "Demo shared member"),
]


def credential_path(path: Path, root: Path) -> Path:
    root = root.absolute()
    path = path.absolute()
    if root.resolve() != root or path.resolve() != path:
        raise ValueError("Credential path cannot contain symbolic links")
    if not any(path.is_relative_to(root / folder) for folder in [".qa", ".data"]):
        raise ValueError(
            "Credentials must be inside this project .qa or .data directory"
        )
    if path.exists():
        raise ValueError("Credential destination already exists")
    return path


def provision(auth: Auth, credentials_file: Path, root: Path) -> Path:
    path = credential_path(credentials_file, root)
    path.parent.mkdir(parents=True, exist_ok=True)
    created_identity = None
    try:
        with auth.database.connect(write=True) as conn:
            if any(
                conn.execute(f"SELECT count(*) FROM {table}").fetchone()[0]
                for table in [
                    "users",
                    "tenants",
                    "memberships",
                    "projects",
                    "tasks",
                    "sessions",
                    "throttle",
                ]
            ):
                raise ValueError("Demo provisioning requires an empty owned database")
            users = []
            for identity, username, name in USERS:
                password = secrets.token_urlsafe(24)
                encoded = auth.hasher.hash(password)
                conn.execute(
                    "INSERT INTO users VALUES (?,?,?,?)",
                    (identity, username, name, encoded),
                )
                users.append(
                    {"id": identity, "username": username, "password": password}
                )
            conn.executemany(
                "INSERT INTO tenants VALUES (?,?)",
                [("t1", "Atlas demo"), ("t2", "Cedar demo")],
            )
            conn.executemany(
                "INSERT INTO memberships VALUES (?,?,?)",
                [
                    ("t1", "u1", "owner"),
                    ("t2", "u2", "owner"),
                    ("t1", "u3", "member"),
                    ("t2", "u3", "member"),
                ],
            )
            now = "2026-12-01T09:00:00Z"
            for identity, tenant, name, owner in [
                ("p1", "t1", "Atlas launch", "u1"),
                ("p2", "t1", "Atlas sandbox", "u1"),
                ("p3", "t2", "Cedar release", "u2"),
                ("p4", "t2", "Cedar sandbox", "u2"),
            ]:
                conn.execute(
                    "INSERT INTO projects VALUES (?,?,?,?,1,?,?,?)",
                    (
                        identity,
                        tenant,
                        name,
                        "Fictional workspace project",
                        owner,
                        now,
                        now,
                    ),
                )
            for identity, tenant, project, title, status, assigned, owner in [
                ("k1", "t1", "p1", "Draft launch brief", "todo", "u1", "u1"),
                (
                    "k2",
                    "t1",
                    "p1",
                    "Review accessible navigation",
                    "in_progress",
                    "u3",
                    "u1",
                ),
                ("k3", "t1", "p1", "Prepare synthetic fixtures", "done", None, "u1"),
                ("k4", "t2", "p3", "Write release checklist", "todo", "u3", "u2"),
                ("k5", "t2", "p3", "Review empty states", "in_progress", None, "u2"),
            ]:
                conn.execute(
                    "INSERT INTO tasks VALUES (?,?,?,?,?,?,?,1,?,?,?)",
                    (
                        identity,
                        tenant,
                        project,
                        title,
                        "Synthetic task for local practice",
                        status,
                        assigned,
                        owner,
                        now,
                        now,
                    ),
                )
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            info = os.fstat(fd)
            created_identity = (info.st_dev, info.st_ino)
            with os.fdopen(fd, "w") as file:
                json.dump({"users": users}, file)
                file.flush()
                os.fsync(file.fileno())
        return path
    except BaseException:
        if created_identity is not None and path.exists():
            info = path.lstat()
            if (info.st_dev, info.st_ino) == created_identity:
                path.unlink()
        raise
