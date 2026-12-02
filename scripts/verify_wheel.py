"""Clean installed-wheel HTTP checks; authentication diagnostics are always fixed."""

import http.cookiejar
import json
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import venv
from pathlib import Path


def require(condition):
    if not condition:
        raise RuntimeError("Installed workflow verification failed")


def main():
    root = Path(__file__).resolve().parents[1]
    qa = root / ".qa"
    qa.mkdir(exist_ok=True)
    wheels = list((root / "backend/dist").glob("*.whl"))
    require(len(wheels) == 1)
    with tempfile.TemporaryDirectory(prefix="wheel-", dir=qa) as folder:
        temporary = Path(folder)
        environment = temporary / "environment"
        venv.EnvBuilder(with_pip=True).create(environment)
        python = environment / "bin/python"
        subprocess.run(
            [
                str(python),
                "-m",
                "pip",
                "--disable-pip-version-check",
                "install",
                "--constraint",
                str(root / "backend/requirements-dev.txt"),
                str(wheels[0]),
            ],
            check=True,
            cwd=temporary,
        )
        subprocess.run(
            [
                str(python),
                "-I",
                "-c",
                "import saas,pathlib,sys; p=pathlib.Path(saas.__file__).resolve(); "
                "assert 'site-packages' in p.parts; "
                "assert p.is_relative_to(pathlib.Path(sys.prefix)); "
                "print('PASS: installed import outside source tree')",
            ],
            check=True,
            cwd=temporary,
        )
        subprocess.run([str(python), "-m", "pip", "check"], check=True, cwd=temporary)
        database = temporary / "probe.sqlite3"
        credentials = temporary / "credentials.json"
        result = subprocess.run(
            [
                str(python),
                "-I",
                "-m",
                "saas",
                "provision-demo",
                "--db",
                str(database),
                "--credentials-file",
                str(credentials),
            ],
            cwd=temporary,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
        )
        require(result.returncode == 0 and result.stdout.strip() == str(credentials))
        require(credentials.stat().st_mode & 0o777 == 0o600)
        users = json.loads(credentials.read_text())["users"]
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            port = probe.getsockname()[1]
        base = f"http://127.0.0.1:{port}"
        owner = urllib.request.build_opener(
            urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar())
        )
        member = urllib.request.build_opener(
            urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar())
        )
        anonymous = urllib.request.build_opener()

        def request(opener, path, payload=None, method=None, status=200):
            headers = {"Origin": base, "X-Requested-With": "Project100"}
            if payload is not None:
                headers["Content-Type"] = "application/json"
            req = urllib.request.Request(
                base + path,
                data=json.dumps(payload).encode() if payload is not None else None,
                headers=headers,
                method=method,
            )
            try:
                response = opener.open(req, timeout=10)
            except urllib.error.HTTPError as error:
                response = error
            with response:
                require(response.status == status)
                return None if response.status == 204 else json.load(response)

        def login(opener, index):
            user = users[index]
            return request(
                opener,
                "/api/auth/login",
                {"username": user["username"], "password": user["password"]},
            )

        def start():
            process = subprocess.Popen(
                [
                    str(python),
                    "-I",
                    "-m",
                    "saas",
                    "serve",
                    "--db",
                    str(database),
                    "--port",
                    str(port),
                ],
                cwd=temporary,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            for _ in range(100):
                if process.poll() is not None:
                    raise RuntimeError("Installed server failed")
                try:
                    request(anonymous, "/api/health")
                    return process
                except (urllib.error.URLError, TimeoutError):
                    time.sleep(0.05)
            process.terminate()
            process.wait(timeout=10)
            raise RuntimeError("Installed server not ready")

        process = start()
        try:
            request(anonymous, "/api/tenants", status=401)
            profile = login(owner, 0)
            require(profile["user"]["id"] == "u1")
            require(len(request(owner, "/api/tenants")) == 1)
            request(owner, "/api/tenants/t2/projects", status=404)
            profile = login(member, 2)
            require(len(profile["memberships"]) == 2)
            body = {"name": "Installed project", "description": "Synthetic fixture"}
            request(member, "/api/tenants/t1/projects", body, status=403)
            project = request(owner, "/api/tenants/t1/projects", body, status=201)
            scope = "/api/tenants/t1/projects/" + project["id"]
            changed = request(
                owner,
                scope,
                {**body, "name": "Installed edited", "expected_revision": 1},
                "PUT",
            )
            require(changed["revision"] == 2)
            require(
                request(owner, scope, {**body, "expected_revision": 1}, "PUT", 409)[
                    "latest"
                ]
                == changed
            )
            task_body = {
                "title": "Installed task",
                "description": "Fictional text",
                "status": "todo",
                "assigned_user_id": "u3",
            }
            task = request(member, scope + "/tasks", task_body, status=201)
            task_path = scope + "/tasks/" + task["id"]
            task = request(
                member,
                task_path,
                {**task_body, "status": "done", "expected_revision": 1},
                "PUT",
            )
            require(task["revision"] == 2 and task["created_by"] == "u3")
            request(
                member, "/api/tenants/t2/projects/p3/tasks/" + task["id"], status=404
            )
            request(owner, scope, {"expected_revision": 2}, "DELETE", 409)
            require(request(owner, scope)["task_count"] == 1)
        finally:
            process.terminate()
            process.wait(timeout=10)
        process = start()
        try:
            require(request(owner, "/api/auth/me")["user"]["id"] == "u1")
            require(request(member, task_path) == task)
            require(request(owner, scope)["revision"] == 2)
            request(member, task_path, {"expected_revision": 2}, "DELETE", 204)
            request(owner, scope, {"expected_revision": 2}, "DELETE", 204)
            request(owner, "/api/auth/logout", {}, status=204)
            request(owner, "/api/auth/me", status=401)
            request(member, "/api/auth/logout", {}, status=204)
        finally:
            process.terminate()
            process.wait(timeout=10)
        credentials.unlink()
    print(
        "PASS: installed HTTP authentication, tenant/role isolation, "
        "guarded project/task CRUD, session/resource restart and logout"
    )


if __name__ == "__main__":
    try:
        main()
    except Exception:
        # Never expose a request object, cookie jar, password or chained traceback.
        print(
            "FAIL: installed workflow; authentication diagnostics suppressed",
            file=sys.stderr,
        )
        raise SystemExit(1) from None
