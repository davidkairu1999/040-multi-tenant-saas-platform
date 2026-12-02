"""HTTP routes and loopback request boundary for the saas application."""

import json
import re
import time
from collections.abc import Callable
from html import escape
from pathlib import Path
from typing import Annotated
from urllib.parse import urlsplit

from fastapi import FastAPI, Query, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from .auth import (
    COOKIE,
    SESSION_SECONDS,
    Auth,
    InvalidCredentials,
    Throttled,
    Unauthorized,
    session_token,
)
from .db import Database
from .models import (
    Guard,
    Health,
    Login,
    Member,
    Model,
    Profile,
    Project,
    ProjectInput,
    ProjectUpdate,
    Status,
    Task,
    TaskInput,
    TaskUpdate,
    Tenant,
)
from .service import Conflict, Forbidden, MissingResource, Workspace

DEFAULT_ORIGINS = ("http://127.0.0.1:8040", "http://127.0.0.1:5040")


def checked_origins(origins: tuple[str, ...]) -> tuple[str, ...]:
    for origin in origins:
        if not re.fullmatch(r"http://127\.0\.0\.1:[0-9]{1,5}", origin):
            raise ValueError("Only exact http://127.0.0.1:PORT origins are supported")
        port = urlsplit(origin).port
        if port is None or not 1 <= port <= 65535:
            raise ValueError("Origin port is outside the supported range")
    if not origins:
        raise ValueError("At least one allowed origin is required")
    return origins


def create_app(
    database_path: Path,
    frontend_dir: Path | None = None,
    *,
    allowed_origins: tuple[str, ...] = DEFAULT_ORIGINS,
    clock: Callable[[], float] = time.time,
) -> FastAPI:
    """Create an independently configured app; import never opens a database."""
    origins = checked_origins(allowed_origins)
    hosts = {urlsplit(origin).netloc for origin in origins}
    auth = Auth(Database(database_path), clock)
    service = Workspace(auth)
    app = FastAPI(
        title="Project 040 · Multi-Tenant SaaS Platform",
        version="1.0.0",
        docs_url=None,
        redoc_url=None,
    )
    app.state.workspace = service
    app.state.auth = auth

    @app.middleware("http")
    async def local_boundary(request: Request, call_next):
        if (
            len(request.headers.getlist("host")) != 1
            or request.headers.get("host") not in hosts
        ):
            return JSONResponse({"detail": "Untrusted request host"}, status_code=400)
        if request.method not in {"GET", "HEAD", "OPTIONS"}:
            if request.headers.getlist("origin") not in [
                [origin] for origin in origins
            ] or request.headers.getlist("x-requested-with") != ["Project100"]:
                return JSONResponse(
                    {"detail": "Mutation origin or request header rejected"},
                    status_code=403,
                )
            if (
                request.method in {"POST", "PUT", "PATCH", "DELETE"}
                and request.headers.get("content-type", "").split(";")[0]
                != "application/json"
            ):
                return JSONResponse({"detail": "Use application/json"}, status_code=415)
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Cache-Control"] = "no-store"
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; script-src 'self'; "
            "style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
            "connect-src 'self'; frame-ancestors 'none'"
        )
        return response

    @app.exception_handler(RequestValidationError)
    @app.exception_handler(ValueError)
    async def invalid_request(_request, _exc):
        return JSONResponse({"detail": "Invalid request"}, status_code=422)

    @app.exception_handler(MissingResource)
    async def missing(_request, exc):
        return JSONResponse({"detail": str(exc)}, status_code=404)

    @app.exception_handler(Unauthorized)
    async def unauthorized(_request, _exc):
        return JSONResponse({"detail": "Authentication required"}, status_code=401)

    @app.exception_handler(InvalidCredentials)
    async def invalid_credentials(_request, _exc):
        return JSONResponse({"detail": "Invalid credentials"}, status_code=401)

    @app.exception_handler(Forbidden)
    async def forbidden(_request, _exc):
        return JSONResponse({"detail": "Owner role required"}, status_code=403)

    @app.exception_handler(Throttled)
    async def throttled(_request, _exc):
        return JSONResponse(
            {"detail": "Too many login attempts"},
            status_code=429,
            headers={"Retry-After": "60"},
        )

    def token(request: Request):
        return session_token(request.headers.getlist("cookie"))

    @app.post("/api/auth/login", response_model=Profile)
    def login(data: Login, request: Request, response: Response):
        previous = token(request)
        value, profile = auth.login(
            data, request.client.host if request.client else "unknown", previous
        )
        response.set_cookie(
            COOKIE,
            value,
            max_age=SESSION_SECONDS,
            httponly=True,
            samesite="strict",
            secure=False,
            path="/",
        )
        return profile

    @app.get("/api/auth/me", response_model=Profile)
    def profile(request: Request):
        return auth.me(token(request))

    @app.post("/api/auth/logout", status_code=204)
    def logout(data: Model, request: Request):
        previous = token(request)
        auth.logout(previous)
        response = Response(status_code=204)
        response.delete_cookie(COOKIE, httponly=True, samesite="strict", path="/")
        return response

    @app.get("/api/health", response_model=Health)
    def health():
        with service.database.connect() as conn:
            conn.execute("SELECT 1").fetchone()
        return {
            "status": "ok",
            "application": "project100-saas",
            "schema_version": 1,
        }

    @app.exception_handler(Conflict)
    async def conflict(_request, exc):
        return JSONResponse({"detail": str(exc), "latest": exc.latest}, status_code=409)

    @app.get("/api/tenants", response_model=list[Tenant])
    def tenants(request: Request):
        return service.tenants(token(request))

    @app.get("/api/tenants/{tenant_id}", response_model=Tenant)
    def tenant(tenant_id: str, request: Request):
        return service.tenant(token(request), tenant_id)

    @app.get("/api/tenants/{tenant_id}/members", response_model=list[Member])
    def members(tenant_id: str, request: Request):
        return service.members(token(request), tenant_id)

    @app.get("/api/tenants/{tenant_id}/projects", response_model=list[Project])
    def projects(tenant_id: str, request: Request):
        return service.projects(token(request), tenant_id)

    @app.post(
        "/api/tenants/{tenant_id}/projects", response_model=Project, status_code=201
    )
    def create_project(tenant_id: str, data: ProjectInput, request: Request):
        return service.create_project(token(request), tenant_id, data)

    @app.get("/api/tenants/{tenant_id}/projects/{project_id}", response_model=Project)
    def project(tenant_id: str, project_id: str, request: Request):
        return service.project(token(request), tenant_id, project_id)

    @app.put("/api/tenants/{tenant_id}/projects/{project_id}", response_model=Project)
    def update_project(
        tenant_id: str, project_id: str, data: ProjectUpdate, request: Request
    ):
        return service.update_project(token(request), tenant_id, project_id, data)

    @app.delete("/api/tenants/{tenant_id}/projects/{project_id}", status_code=204)
    def delete_project(tenant_id: str, project_id: str, data: Guard, request: Request):
        service.delete_project(
            token(request), tenant_id, project_id, data.expected_revision
        )
        return Response(status_code=204)

    @app.get(
        "/api/tenants/{tenant_id}/projects/{project_id}/tasks",
        response_model=list[Task],
    )
    def tasks(
        tenant_id: str,
        project_id: str,
        request: Request,
        q: Annotated[str, Query(max_length=200)] = "",
        status: Status | None = None,
        assigned_user_id: Annotated[str | None, Query(max_length=64)] = None,
    ):
        return service.tasks(
            token(request), tenant_id, project_id, q, status, assigned_user_id
        )

    @app.post(
        "/api/tenants/{tenant_id}/projects/{project_id}/tasks",
        response_model=Task,
        status_code=201,
    )
    def create_task(tenant_id: str, project_id: str, data: TaskInput, request: Request):
        return service.create_task(token(request), tenant_id, project_id, data)

    @app.get(
        "/api/tenants/{tenant_id}/projects/{project_id}/tasks/{task_id}",
        response_model=Task,
    )
    def task(tenant_id: str, project_id: str, task_id: str, request: Request):
        return service.task(token(request), tenant_id, project_id, task_id)

    @app.put(
        "/api/tenants/{tenant_id}/projects/{project_id}/tasks/{task_id}",
        response_model=Task,
    )
    def update_task(
        tenant_id: str,
        project_id: str,
        task_id: str,
        data: TaskUpdate,
        request: Request,
    ):
        return service.update_task(token(request), tenant_id, project_id, task_id, data)

    @app.delete(
        "/api/tenants/{tenant_id}/projects/{project_id}/tasks/{task_id}",
        status_code=204,
    )
    def delete_task(
        tenant_id: str, project_id: str, task_id: str, data: Guard, request: Request
    ):
        service.delete_task(
            token(request), tenant_id, project_id, task_id, data.expected_revision
        )
        return Response(status_code=204)

    @app.get("/docs", response_class=HTMLResponse, include_in_schema=False)
    def documentation():
        schema = app.openapi()
        operations = "".join(
            "<details><summary>"
            + escape(method.upper() + " " + path)
            + "</summary><pre>"
            + escape(json.dumps(operation, indent=2))
            + "</pre></details>"
            for path, methods in schema["paths"].items()
            for method, operation in methods.items()
        )
        return (
            "<!doctype html><html lang='en'><meta charset='utf-8'>"
            "<meta name='viewport' content='width=device-width,initial-scale=1'>"
            "<title>SaaS API reference</title><style>"
            "body{font:1rem system-ui;max-width:70rem;margin:2rem auto;padding:1rem}"
            "summary{cursor:pointer;padding:.8rem;background:#e9f1ef;margin-top:1rem}"
            "pre{white-space:pre-wrap;overflow-wrap:anywhere}"
            ":focus-visible{outline:3px solid #086b57}</style><main>"
            "<h1>SaaS API reference</h1><p>Generated from the OpenAPI contract. "
            "<a href='/openapi.json'>Download OpenAPI JSON</a>.</p>"
            "<p>Mutations require an allowed Origin and "
            "X-Requested-With: Project100 header. "
            "This is a loopback educational workspace with synthetic identities; "
            "sessions require same-origin cookies.</p>"
            + operations
            + "<h2>Models</h2><pre>"
            + escape(json.dumps(schema.get("components", {}), indent=2))
            + "</pre></main></html>"
        )

    if frontend_dir is not None:
        directory = frontend_dir.resolve(strict=True)
        if not directory.is_dir() or not (directory / "index.html").is_file():
            raise ValueError("Frontend directory must contain a production index.html")
        app.mount("/", StaticFiles(directory=directory, html=True), name="frontend")
    return app
