# Harbor — Multi-Tenant SaaS Platform

Project 040 of Project 100, Level 4 — Full-Stack Engineering. An educational React/TypeScript and FastAPI project/task workspace with Argon2id authentication, opaque sessions, owner/member permissions and server-enforced tenant boundaries.

**Implemented — local verification, independent isolation review and source release PASS:** 125 backend tests, 48 frontend tests, ten actual browser cases and 93 independent authorization assertions. The [`6af6eeb6b8de56d9cba04cc659a3c8eef103d312`](https://github.com/davidkairu1999/040-multi-tenant-saas-platform/commit/6af6eeb6b8de56d9cba04cc659a3c8eef103d312) application revision passed [Full-stack verification — run 46988490733](https://github.com/davidkairu1999/040-multi-tenant-saas-platform/actions/runs/46988490733). See [release checkpoint](docs/release.md). Personal documentation review, walkthrough and independent practice remain pending.

## Install and run

Use Python 3.12 and Node 24.22.3 (`.nvmrc`). Install dependencies in the project-local environments:

```sh
python3.12 -m venv backend/.venv
backend/.venv/bin/python -m pip install -r backend/requirements-dev.txt
backend/.venv/bin/python -m pip install --no-build-isolation -e backend
cd frontend
npm ci
npm run build
cd ..
backend/.venv/bin/python -m saas provision-demo --db .data/saas.sqlite --credentials-file .data/demo-credentials.json
backend/.venv/bin/python -m saas serve --db .data/saas.sqlite --frontend frontend/dist --port 8040
```

Open `http://127.0.0.1:8040`. Provisioning creates fictional Atlas/Cedar tenants, a distinct owner for each, and a shared member. Disposable random passwords are written only to the exclusive local credential file with mode 0600; the command prints its path. Open that file privately to sign in. Do not paste its contents into issue reports, logs, screenshots or source control. Repeated provisioning never overwrites or resets an existing setup. Keep the database and credential file local and ignored.

The same-origin frontend/API use loopback HTTP. For frontend development, leave the backend running and run `npm run dev` inside `frontend`; Vite uses loopback 5040 and proxies `/api`. This demo is not publicly deployed and does not model actual organizations or identities.

## Workspace behavior

Owners manage projects; all tenant members can read projects and create/update/delete tasks. Every server operation authenticates the session and checks current tenant membership and role. Tenant/project/resource IDs scope queries and database relationships. Client controls describe permissions but do not establish authorization.

Expected revisions reject stale edits/deletes. The UI protects dirty drafts, clears tenant state when switching, and ignores obsolete requests. Signing out clears the workspace immediately; a failed revocation request leaves sign-out explicitly unconfirmed until retry succeeds.

Sessions expire after one hour, use high-entropy opaque cookies and store only digests on the server. Cookies are HttpOnly/SameSite Strict; exact loopback Origin plus the required mutation header protects all state-changing requests. `Secure` is intentionally false for this local HTTP workflow. Production HTTPS, distributed operations and production authentication hardening are outside this educational release; do not expose this backend publicly.

## Verify

```sh
cd backend
.venv/bin/ruff check --config pyproject.toml . ../scripts
.venv/bin/ruff format --config pyproject.toml --check . ../scripts
.venv/bin/pytest --cov=saas --cov-branch --cov-report=term-missing --cov-report=json
.venv/bin/python -m pip check
.venv/bin/pip-audit --disable-pip --no-deps -r requirements-dev.txt
.venv/bin/python -m build --no-isolation
cd ..
backend/.venv/bin/python scripts/verify_wheel.py
cd frontend
npm ci
npm run lint
npm run typecheck
npm test
npm run build
PLAYWRIGHT_BROWSERS_PATH=../.qa/browsers npx playwright install chromium
npm run test:e2e
npm audit
```

The browser suite owns an isolated real server/database on 8040. It uses generated private credentials, a list-only reporter, no traces/HAR/video/storage-state export or automatic screenshots, and only explicit post-login captures. CI uploads selected coverage/audit/package files and reviewed screenshots, never credentials or databases.

See [architecture](docs/architecture.md), [verification](docs/verification.md), [demonstration](docs/demo.md), [learning guide](docs/learning-guide.md) and [project report](docs/project-report.md). Generated local API references are `/docs` and `/openapi.json`.

The independent invitation-acceptance challenge remains unimplemented. There is no billing, role management, remote invitation/email delivery, public backend or security-certification claim.
