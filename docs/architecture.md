# Architecture and isolation decisions

## Runtime and data model

React/strict TypeScript and FastAPI share loopback `http://127.0.0.1:8040`; development Vite uses 5040 with an API proxy. SQLite provides transactional persistence; the application factory injects the database and clock. Runtime validators check API data before it enters UI state.

| Record | Responsibility |
| --- | --- |
| Tenants | Fictional workspace identity |
| Users | Canonical synthetic username, display name and Argon2id hash |
| Memberships | Composite tenant/user membership with owner/member role |
| Sessions | User, token digest and absolute expiry; revocation deletes the record |
| Login attempts | Bounded time-window reservations for username and actual client IP |
| Projects | Tenant-scoped metadata, creator, revision and timestamps |
| Tasks | Tenant/project-scoped metadata, status, assignee, creator and revision |
| Metadata | Database ownership marker and schema metadata |

Project/task creators and assignees reference membership within the same tenant. Tasks reference a project in that tenant through composite foreign keys. Expected revisions are strict positive integers; comparisons happen before no-op detection. Task counts are derived and do not silently change a project's metadata revision. Project deletion requires an empty project. Each tenant holds at most 100 projects and each project 200 tasks.

## Authentication and request boundaries

The maintained high-level Argon2id API generates random salts and checks rehash requirements after verification. The library's documented defaults use 64 MiB; this project makes no measured latency claim. [argon2-cffi guidance](https://argon2-cffi.readthedocs.io/en/stable/howto.html)

Login generates an opaque random token; only its SHA-256 digest is stored. Absolute expiry is one hour, at most five active sessions are retained per user, and logout revokes the presented session. A new login revokes a valid session previously presented by that client. Unknown-user attempts verify a dummy hash; this is not a constant-time guarantee. Every protected operation rechecks the session and current membership within its read/write transaction.

Malformed or duplicate session cookies reject authentication operations as well as protected requests; they never yield a false successful revocation. Missing cookies and expired well-formed cookies can log out idempotently. A manually corrupted local cookie may require clearing this demo's site cookie before signing in again; that client cleanup alone does not prove server revocation.

Login reserves attempts atomically before password hashing. Limits are five failed/in-flight attempts per username and 30 per actual client IP per 60 seconds, with at most two concurrent password hashes. Forwarded IP headers are not trusted. Expired attempt buckets are pruned and storage is bounded at 512 rows. Generic 401/422/429 responses omit submitted values and raw exception details.

The host-only cookie is `project100_session`, HttpOnly, SameSite Strict and Path `/`. Local HTTP requires `Secure=false`; a production deployment would require an intentionally designed HTTPS configuration and additional operational review. SameSite is defense in depth: every mutation, including login/logout/delete, also requires the exact permitted loopback Origin, JSON and `X-Requested-With: Project100`. There is no unrestricted CORS. Session tokens never belong in URLs or browser storage. [OWASP session guidance](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)

## Authorization matrix

| Operation within an authorized tenant | Owner | Member |
| --- | --- | --- |
| Read tenant, membership, projects and tasks | Yes | Yes |
| Create/edit/delete project | Yes | No — 403 |
| Create/edit/delete task | Yes | Yes |
| Change account, role or membership | No route | No route |

Absent tenant membership and unknown scoped resources return 404; missing/expired/revoked authentication returns 401. Authorization comes from the session plus current membership, never actor/tenant headers or body fields. Resource queries bind tenant ID, project ID and resource ID together. Assignees must belong to that tenant. Writes and their authorization/revision checks share a transaction; late failures roll back the mutation.

## API contract

All routes below have the `/api` prefix. Reference schemas are generated at `/openapi.json`, with a local `/docs` page.

| Method/route | Behavior |
| --- | --- |
| POST /auth/login | Generic failure or authenticated profile plus cookie |
| GET /auth/me | Current user, memberships and expiry |
| POST /auth/logout | Idempotent revocation and cookie clearing |
| GET /tenants and /tenants/{tenant} | Authorized workspaces only |
| GET /tenants/{tenant}/members | Same-tenant assignment choices |
| GET/POST /tenants/{tenant}/projects | List/create scoped projects; create requires owner |
| GET/PUT/DELETE /tenants/{tenant}/projects/{project} | Scoped metadata/read, revisioned owner updates/deletes |
| GET/POST /tenants/{tenant}/projects/{project}/tasks | Scoped list/create tasks |
| GET/PUT/DELETE /tenants/{tenant}/projects/{project}/tasks/{task} | Scoped read and revisioned task updates/deletes |

Project fields are name (1–120) and description (0–2,000). Task fields are title (1–160), description (0–4,000), status (`todo`, `in_progress`, `done`) and nullable assigned member. Updates/deletes include `expected_revision`; stale requests return 409/latest data. Tenant, project and actor body fields are forbidden. Task filters apply search, status and assignee inside the selected tenant/project scope.

## Frontend lifecycle and secret-safe evidence

A verified profile gates workspace rendering. Authentication epochs and tenant/request generations invalidate stale completions; changing tenant clears old data before fetching the next workspace. Dirty navigation requires explicit discard, and scope changes are blocked during writes because aborting a request does not roll back a server commit. A 401 clears workspace state. A 403 refreshes membership/action state.

Logout clears and locks client state immediately. A transport failure cannot prove revocation: the app shows an unconfirmed sign-out state and offers retry, without silently restoring the previous workspace.

Provisioning writes generated credentials to an exclusive 0600 ignored file and never prints their values. The database transaction encloses creation; file contents are flushed and fsynced before commit, and handled failures remove only the owned file inode. A process crash can still leave an orphan private file or an uncertain completion state. Inspect the owned database and file before recovery; provisioning never overwrites credentials or resets existing accounts. Test authentication actions use fixed-message error handling. Traces can contain DOM snapshots, request bodies and headers, so this project's browser configuration disables trace/HAR/video/storage export and automatic screenshots; only post-login screenshots are captured. [Playwright trace documentation](https://playwright.dev/docs/trace-viewer)

## Limits and independent practice

This is a single-process local educational system with synthetic data, bounded tables and no public deployment. It is not a security certification or production-readiness claim. Production account lifecycle, recovery, MFA, HTTPS termination, distributed throttling, monitoring and incident response are not implemented. Invitations, billing and role management are absent.

The reserved independent challenge is owner-authorized acceptance of short-lived, single-use synthetic invitations with atomic redemption and no actual email. It remains unimplemented.
