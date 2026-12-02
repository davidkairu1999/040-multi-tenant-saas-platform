# Project 040 report — Multi-Tenant SaaS Platform

Date: **2026-12-02**. Level 4 — Full-Stack Engineering. Product label: **Harbor**.

## Delivery status

**Implemented — local verification, mandatory independent isolation review and source release PASS.** Personal learning remains pending; the project is not Completed.

| Evidence | State |
| --- | --- |
| Public repository | [davidkairu1999/040-multi-tenant-saas-platform](https://github.com/davidkairu1999/040-multi-tenant-saas-platform); authorized owner, `main` |
| Verified application commit | [`6af6eeb6b8de56d9cba04cc659a3c8eef103d312`](https://github.com/davidkairu1999/040-multi-tenant-saas-platform/commit/6af6eeb6b8de56d9cba04cc659a3c8eef103d312) |
| Matching successful workflow | [Full-stack verification — run 46988490733](https://github.com/davidkairu1999/040-multi-tenant-saas-platform/actions/runs/46988490733) |
| Portfolio/index synchronization | At this application-release checkpoint: pending; tracked separately in the consolidated batch report |
| Documentation review / walkthrough / independent change | Pending |

## Implementation scope

A React/TypeScript workspace and FastAPI/SQLite backend provide real Argon2id authentication, opaque expiring/revocable sessions, owner/member permissions, tenant-scoped projects and task CRUD. Composite constraints and authenticated membership checks protect resource relationships. The frontend validates scopes, protects drafts and clears old tenant state and session state.

Design details and routes are in [architecture](architecture.md), setup in [README](../README.md), actual evidence in [verification](verification.md), and reviewed screenshots in [demonstration](demo.md).

## Verification evidence

| Area | Actual result |
| --- | --- |
| Backend tests/coverage/quality/audit/packages | PASS — 125 tests; statements 661/663 (99.70%), branches 148/150 (98.67%); Ruff/pip check, 56-pin clean audit and sdist/wheel |
| Clean installed-package HTTP/restart | PASS — isolated installed CLI authentication, tenant/role/guarded CRUD, session/resource restart persistence and logout |
| Frontend tests/coverage/quality/audit | PASS — 48 tests; statements 486/534 (91.01%), branches 362/415 (87.22%), functions 142/154 (92.20%), lines 360/377 (95.49%); install/lint/TypeScript/build/audit clean |
| Real two-context browser workflows | PASS — ten cases in 11.7 seconds, including actual owner/member isolation, scoped CRUD, delayed cache responses, expiry/revocation and logout retry |
| Responsive/accessibility/screenshots | PASS — 375/768/1440px, axe zero violations, keyboard/overflow/page errors and actual independently reviewed post-login screenshots |
| Independent tenant-isolation review | PASS — source review plus 93 independent actual-client assertions, with explicit evidence boundaries |
| Secret-safe diagnostics/artifact inspection | PASS — sanitized authentication helpers, disabled sensitive browser recording, generated-value scans and owned resource cleanup |
| Source publication and matching CI | PASS — published tree verified (62 file blobs), clean synchronized application revision and matching successful workflow |

CI repeated 125 backend tests in 21.01 seconds, 48 frontend tests in 3.53 seconds and ten browser cases in 14.1 seconds. Actual job logs and the downloaded verification artifact were inspected independently; raw coverage matches local counts. Uploaded files and nested packages contain no credential/database/recording artifacts. See [verification](verification.md) for the bounded source/log/artifact review.

## Decisions and limitations

Authentication, current membership and role checks occur on the server for each protected operation. Tenant/project/resource identifiers scope queries; client headers never grant authority. Owner-only project management and shared task editing are deliberately small, fixed permissions. No role-management, invitations, billing or actual organization data is included.

This is a local HTTP educational release, not a public deployment, production-readiness claim or independent security certification. Production HTTPS and operational account/session controls require separate engineering. Generated private credentials and auth tokens must never appear in public artifacts.

## Pending learning and draft résumé evidence

The reserved challenge is owner-authorized, short-lived, single-use synthetic invitation acceptance with atomic redemption and no actual email. It remains unimplemented. Documentation review, personal walkthrough and independent practice remain pending.

**Draft résumé evidence:** Built a React/TypeScript and FastAPI multi-tenant workspace with Argon2id authentication, digest-only expiring sessions, server-enforced owner/member authorization and composite SQLite tenant constraints; verified negative access paths and scoped CRUD through 125 backend tests, 48 frontend tests, ten actual browser cases and 93 independent authorization assertions.

This is verified implementation evidence, not a security certification or personal mastery claim. Personal learning remains pending. [Release evidence](release.md) distinguishes the verified application commit from this subsequent documentation checkpoint.
