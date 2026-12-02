"""Membership authorization and scoped project/task work share one transaction."""

from uuid import uuid4

from .auth import Auth, timestamp
from .db import MAX_REVISION
from .models import ProjectInput, ProjectUpdate, TaskInput, TaskUpdate


class MissingResource(Exception):
    pass


class Forbidden(Exception):
    pass


class Conflict(Exception):
    def __init__(self, message, latest):
        super().__init__(message)
        self.latest = latest


def guard(latest, expected):
    if latest["revision"] != expected:
        raise Conflict("Resource changed; review the latest version", latest)


def incrementable(latest):
    if latest["revision"] >= MAX_REVISION:
        raise Conflict("Revision limit reached", latest)


class Workspace:
    def __init__(self, auth: Auth):
        self.auth = auth
        self.database = auth.database

    def authorize(self, conn, token, tenant_id, *, owner=False):
        user = self.auth.user(conn, token)
        membership = conn.execute(
            "SELECT m.role,t.name FROM memberships m "
            "JOIN tenants t ON t.id=m.tenant_id WHERE m.tenant_id=? AND m.user_id=?",
            (tenant_id, user["id"]),
        ).fetchone()
        if membership is None:
            raise MissingResource("Tenant not found")
        if owner and membership["role"] != "owner":
            raise Forbidden()
        return user, membership

    def tenants(self, token):
        with self.database.connect() as conn:
            user = self.auth.user(conn, token)
            return [
                dict(row)
                for row in conn.execute(
                    "SELECT t.id,t.name,m.role "
                    "FROM tenants t JOIN memberships m ON m.tenant_id=t.id "
                    "WHERE m.user_id=? ORDER BY t.name,t.id",
                    (user["id"],),
                )
            ]

    def tenant(self, token, tenant_id):
        with self.database.connect() as conn:
            _, membership = self.authorize(conn, token, tenant_id)
            return {"id": tenant_id, **dict(membership)}

    def members(self, token, tenant_id):
        with self.database.connect() as conn:
            self.authorize(conn, token, tenant_id)
            return [
                dict(row)
                for row in conn.execute(
                    "SELECT m.user_id,u.display_name,m.role "
                    "FROM memberships m JOIN users u ON u.id=m.user_id "
                    "WHERE m.tenant_id=? ORDER BY u.display_name,u.id",
                    (tenant_id,),
                )
            ]

    def _project(self, conn, tenant_id, project_id):
        row = conn.execute(
            "SELECT p.*,(SELECT count(*) FROM tasks t WHERE "
            "t.tenant_id=p.tenant_id AND t.project_id=p.id) AS task_count "
            "FROM projects p WHERE p.tenant_id=? AND p.id=?",
            (tenant_id, project_id),
        ).fetchone()
        if row is None:
            raise MissingResource("Project not found")
        return dict(row)

    def projects(self, token, tenant_id):
        with self.database.connect() as conn:
            self.authorize(conn, token, tenant_id)
            return [
                self._project(conn, tenant_id, row["id"])
                for row in conn.execute(
                    "SELECT id FROM projects WHERE tenant_id=? ORDER BY name,id",
                    (tenant_id,),
                )
            ]

    def project(self, token, tenant_id, project_id):
        with self.database.connect() as conn:
            self.authorize(conn, token, tenant_id)
            return self._project(conn, tenant_id, project_id)

    def create_project(self, token, tenant_id, data: ProjectInput):
        with self.database.connect(write=True) as conn:
            user, _ = self.authorize(conn, token, tenant_id, owner=True)
            if (
                conn.execute(
                    "SELECT count(*) FROM projects WHERE tenant_id=?", (tenant_id,)
                ).fetchone()[0]
                >= 100
            ):
                raise ValueError("Project limit reached")
            identity = uuid4().hex
            now = timestamp(self.auth.now())
            conn.execute(
                "INSERT INTO projects VALUES (?,?,?,?,1,?,?,?)",
                (
                    identity,
                    tenant_id,
                    data.name,
                    data.description,
                    user["id"],
                    now,
                    now,
                ),
            )
            return self._project(conn, tenant_id, identity)

    def update_project(self, token, tenant_id, project_id, data: ProjectUpdate):
        with self.database.connect(write=True) as conn:
            self.authorize(conn, token, tenant_id, owner=True)
            current = self._project(conn, tenant_id, project_id)
            guard(current, data.expected_revision)
            if (
                current["name"] == data.name
                and current["description"] == data.description
            ):
                return current
            incrementable(current)
            conn.execute(
                "UPDATE projects SET name=?,description=?,revision=revision+1,"
                "updated_at=? WHERE tenant_id=? AND id=?",
                (
                    data.name,
                    data.description,
                    timestamp(self.auth.now()),
                    tenant_id,
                    project_id,
                ),
            )
            return self._project(conn, tenant_id, project_id)

    def delete_project(self, token, tenant_id, project_id, expected):
        with self.database.connect(write=True) as conn:
            self.authorize(conn, token, tenant_id, owner=True)
            current = self._project(conn, tenant_id, project_id)
            guard(current, expected)
            if current["task_count"]:
                raise Conflict("Delete the project tasks first", current)
            conn.execute(
                "DELETE FROM projects WHERE tenant_id=? AND id=?",
                (tenant_id, project_id),
            )

    def _task(self, conn, tenant_id, project_id, task_id):
        row = conn.execute(
            "SELECT t.*,u.display_name AS assigned_user_name FROM tasks t "
            "LEFT JOIN users u ON u.id=t.assigned_user_id WHERE t.tenant_id=? "
            "AND t.project_id=? AND t.id=?",
            (tenant_id, project_id, task_id),
        ).fetchone()
        if row is None:
            raise MissingResource("Task not found")
        return dict(row)

    def assignee(self, conn, tenant_id, user_id):
        if (
            user_id is not None
            and conn.execute(
                "SELECT 1 FROM memberships WHERE tenant_id=? AND user_id=?",
                (tenant_id, user_id),
            ).fetchone()
            is None
        ):
            raise MissingResource("Assignee not found")

    def tasks(
        self, token, tenant_id, project_id, q="", status=None, assigned_user_id=None
    ):
        with self.database.connect() as conn:
            self.authorize(conn, token, tenant_id)
            self._project(conn, tenant_id, project_id)
            clauses = ["tenant_id=?", "project_id=?"]
            values = [tenant_id, project_id]
            if q:
                clauses.append(
                    "(instr(lower(title),lower(?))>0 OR "
                    "instr(lower(description),lower(?))>0)"
                )
                values.extend([q, q])
            if status is not None:
                clauses.append("status=?")
                values.append(status)
            if assigned_user_id == "unassigned":
                clauses.append("assigned_user_id IS NULL")
            elif assigned_user_id is not None:
                self.assignee(conn, tenant_id, assigned_user_id)
                clauses.append("assigned_user_id=?")
                values.append(assigned_user_id)
            return [
                self._task(conn, tenant_id, project_id, row["id"])
                for row in conn.execute(
                    "SELECT id FROM tasks WHERE "
                    + " AND ".join(clauses)
                    + " ORDER BY created_at,id",
                    values,
                )
            ]

    def task(self, token, tenant_id, project_id, task_id):
        with self.database.connect() as conn:
            self.authorize(conn, token, tenant_id)
            self._project(conn, tenant_id, project_id)
            return self._task(conn, tenant_id, project_id, task_id)

    def create_task(self, token, tenant_id, project_id, data: TaskInput):
        with self.database.connect(write=True) as conn:
            user, _ = self.authorize(conn, token, tenant_id)
            self._project(conn, tenant_id, project_id)
            self.assignee(conn, tenant_id, data.assigned_user_id)
            if (
                conn.execute(
                    "SELECT count(*) FROM tasks WHERE tenant_id=? AND project_id=?",
                    (tenant_id, project_id),
                ).fetchone()[0]
                >= 200
            ):
                raise ValueError("Task limit reached")
            identity = uuid4().hex
            now = timestamp(self.auth.now())
            conn.execute(
                "INSERT INTO tasks VALUES (?,?,?,?,?,?,?,1,?,?,?)",
                (
                    identity,
                    tenant_id,
                    project_id,
                    data.title,
                    data.description,
                    data.status,
                    data.assigned_user_id,
                    user["id"],
                    now,
                    now,
                ),
            )
            return self._task(conn, tenant_id, project_id, identity)

    def update_task(self, token, tenant_id, project_id, task_id, data: TaskUpdate):
        with self.database.connect(write=True) as conn:
            self.authorize(conn, token, tenant_id)
            self._project(conn, tenant_id, project_id)
            current = self._task(conn, tenant_id, project_id, task_id)
            guard(current, data.expected_revision)
            self.assignee(conn, tenant_id, data.assigned_user_id)
            fields = ["title", "description", "status", "assigned_user_id"]
            if all(current[key] == getattr(data, key) for key in fields):
                return current
            incrementable(current)
            conn.execute(
                "UPDATE tasks SET title=?,description=?,status=?,assigned_user_id=?, "
                "revision=revision+1,updated_at=? WHERE tenant_id=? "
                "AND project_id=? AND id=?",
                (
                    data.title,
                    data.description,
                    data.status,
                    data.assigned_user_id,
                    timestamp(self.auth.now()),
                    tenant_id,
                    project_id,
                    task_id,
                ),
            )
            return self._task(conn, tenant_id, project_id, task_id)

    def delete_task(self, token, tenant_id, project_id, task_id, expected):
        with self.database.connect(write=True) as conn:
            self.authorize(conn, token, tenant_id)
            self._project(conn, tenant_id, project_id)
            current = self._task(conn, tenant_id, project_id, task_id)
            guard(current, expected)
            conn.execute(
                "DELETE FROM tasks WHERE tenant_id=? AND project_id=? AND id=?",
                (tenant_id, project_id, task_id),
            )
