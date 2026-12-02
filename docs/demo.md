# Local demonstration

Harbor is a local project/task workspace with real server authentication and fictional tenants/users. It does not connect to actual organizations, billing or remote invitations.

Follow [installation and startup](../README.md#install-and-run). Provisioning writes generated disposable credentials only to the private ignored file supplied by `--credentials-file`; open it privately to sign in. Do not publish or paste its contents. Reuse the existing database on restart instead of provisioning again.

## Walkthrough

1. Sign in as the fictional Atlas owner. Inspect Atlas projects and tasks; Cedar is not an authorized tenant option.
2. Create a separate fictional project, add a task, assign a same-tenant member, edit status and reload to verify persistence.
3. Confirm task deletion explicitly, then delete the empty project. Nonempty projects cannot be deleted.
4. Use a separate browser session as the Cedar owner and observe an independent workspace.
5. Sign in as the shared member; switch between Atlas/Cedar and verify old data clears before the new scope loads. Project management controls follow the member role; task editing remains allowed.
6. Make an edit stale, preserve its draft on conflict and explicitly review/reload. Exercise an interrupted request and retry without assuming the server rolled back.
7. Sign out and verify the workspace clears. If revocation could not be confirmed, use Retry sign out; do not describe the session as revoked until the server confirms.

Local verification passed 125 backend tests, 48 frontend tests, ten actual browser cases (11.7 seconds) and 93 independent authorization assertions. See [verification](verification.md) for scope and limitations. **Implemented — source release PASS.** The [`6af6eeb6b8de56d9cba04cc659a3c8eef103d312`](https://github.com/davidkairu1999/040-multi-tenant-saas-platform/commit/6af6eeb6b8de56d9cba04cc659a3c8eef103d312) application revision passed [Full-stack verification — run 46988490733](https://github.com/davidkairu1999/040-multi-tenant-saas-platform/actions/runs/46988490733); all 125 backend, 48 frontend and ten browser cases repeated successfully in CI. See [release checkpoint](release.md). Shared integration was pending at this checkpoint and is tracked separately in the consolidated batch report.

## Screenshots

These actual post-login captures show the pristine fictional Atlas owner workspace, two projects, two authorized members and three tasks (one in each status). The real API and database supply the records. No credential field, token or private file is present. All three were visually reviewed independently; final PNG hashes exactly matched the root-approved images after the last build. The mobile task table scrolls inside its region, with visible task-title edit actions.

| Viewport | Actual dimensions | Evidence |
| --- | --- | --- |
| Mobile | 375 × 2,449 | [Screenshot](screenshots/saas-375.png) |
| Tablet | 768 × 1,768 | [Screenshot](screenshots/saas-768.png) |
| Desktop | 1,440 × 1,396 | [Screenshot](screenshots/saas-1440.png) |

## Limits

Loopback HTTP uses a cookie without Secure; this must not be publicly exposed. No production-readiness or security-certification claim is made. Personal review/walkthrough and the unimplemented synthetic invitation-acceptance challenge remain pending.
