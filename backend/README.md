# SaaS backend

Python 3.12, FastAPI, SQLite and maintained Argon2id implement an educational,
loopback-only multi-tenant project/task workspace. All seed users and records are
fictional. No real personal data or public hosting is intended.

From the repository root:

```sh
python3.12 -m venv backend/.venv
backend/.venv/bin/python -m pip install -r backend/requirements-dev.txt
backend/.venv/bin/python -m pip install -e backend
backend/.venv/bin/python -m saas provision-demo --db .data/saas.sqlite3 --credentials-file .data/demo-credentials.json
backend/.venv/bin/python -m saas serve --db .data/saas.sqlite3 --port 8040 --frontend frontend/dist
```

Provisioning prints only the credential file path. Open that ignored, exclusive
0600 file locally; never paste its contents into logs, screenshots or reports.
Provisioning refuses an existing credential file and any nonempty owned domain,
session or throttle table. Normal failures roll back records and remove only the
newly created file inode. A process crash can leave an orphan credential file;
inspect the owned database and file manually before deciding recovery. No reset
or overwrite operation is provided. Credential files must be inside this clone's
`.data` or `.qa` directory, without symbolic links. SQLite must be an owned,
versioned database at a safe regular path; unrelated files are never adopted.

The API contract is generated at `/docs` and `/openapi.json`. Exact loopback Host,
Origin and `X-Requested-With: Project100` plus JSON are required for every
mutation, including login/logout and DELETE. Protected operations validate the
session and current tenant membership inside the same database transaction.
Owners manage projects; owners and members manage tasks. Every task path contains
tenant, project and task IDs. Composite foreign keys prevent cross-tenant
projects, creators or assignees. Project deletion requires no remaining tasks.

Sessions use random opaque tokens, store SHA-256 digests only, expire absolutely
after one hour, and are revoked on logout. At most five sessions per user persist.
Cookies are host-only, HttpOnly and SameSite Strict. Secure is false solely because
this demo runs over local HTTP; production requires HTTPS, secure transport,
operational controls and independent review. Malformed or duplicate session
cookies return 401 even on login/logout; clear this local site's cookies before
retrying. Missing or expired valid-format logout remains idempotent 204.

Login uses default Argon2id parameters with random salts, dummy verification for
unknown users, rehash after successful verification, at most two concurrent
hash operations, and atomic persisted reservations: five failed/inflight attempts
per username and thirty total attempts per actual client IP per sixty seconds.
The throttle table is bounded to 512 buckets. Forwarded-IP headers are ignored.
Validation errors are fixed and omit all submitted values. These safeguards are
educational evidence, not a security certification.

Revisions are strict integers up to 2,147,483,647. Stale writes return 409 with the
latest scoped resource; current no-ops preserve revisions. Project revisions
cover metadata only; task_count can change independently. Limits: 100 projects
per tenant and 200 tasks per project. No memberships, roles, accounts or
invitations can be edited. The invitation-acceptance learner challenge remains
unimplemented.

Verification:

```sh
cd backend
.venv/bin/ruff check . ../scripts/serve_e2e.py ../scripts/verify_wheel.py
.venv/bin/ruff format --check . ../scripts/serve_e2e.py ../scripts/verify_wheel.py
.venv/bin/pytest --cov=saas --cov-branch --cov-report=term-missing --cov-report=json
.venv/bin/python -m pip check
.venv/bin/pip-audit -r requirements-dev.txt --no-deps --disable-pip
.venv/bin/python -m build --no-isolation
.venv/bin/python ../scripts/verify_wheel.py
```

Authentication tests use generated values with fixed-message assertions. Browser
verification must disable traces, HAR, video, storageState, HTML action reports
and automatic failure screenshots. Capture only explicit post-login screenshots.
