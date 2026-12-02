# Learning guide

Personal documentation review, walkthrough and independent practice remain pending. Delivered code and automated checks do not establish mastery or a Completed milestone.

## Source-reading order

1. Backend models and schema: synthetic identifiers, session digests, membership composites and scoped resource foreign keys.
2. Authentication service: Argon2id verification/rehash, attempt reservations, opaque sessions, expiry and logout.
3. Resource service: current membership/role checks, tenant/project/resource query predicates, revisions and transaction boundaries.
4. API middleware and handlers: generic failures, exact Origin/custom header and cookie handling.
5. Frontend API validators and authentication/tenant lifecycle: scope validation, cache clearing and late-response rejection.
6. Negative authorization, rollback, secret-safe diagnostics and actual two-context browser tests.

## Predict and debug

- Guess a Cedar project ID while signed in only to Atlas. Predict list/read/update/delete responses and explain the SQL predicates involved.
- Attempt an owner project action as the shared member; explain why hiding a button alone is insufficient.
- Assign a task to a user outside its tenant. Locate both service checks and composite database constraints.
- Delay Atlas data, switch to Cedar, then release the response. Explain why it cannot repopulate the current workspace.
- Expire a stored session without changing its browser cookie. Predict the next protected response and frontend state.
- Lose a logout response after server revocation. Explain why the UI initially reports uncertainty and why retry is safe.
- Fail a transaction after a write and verify no partial data survives.
- Inspect tests without printing credentials. Explain why an assertion or trace can leak input even when the UI masks it.

## Interview prompts

- What distinguishes authentication, membership and role authorization?
- Why store token digests and check expiry on the server?
- Why must list endpoints enforce membership too?
- What does a composite foreign key prevent that frontend validation cannot?
- Why are SameSite and HttpOnly insufficient descriptions of a complete CSRF/XSS strategy?
- Why is client request cancellation different from server rollback?
- Why are a passing negative test suite and independent implementation review still not security certification?

## Reserved challenge — unimplemented

Add owner-authorized invitation acceptance using short-lived, single-use synthetic tokens and atomic redemption. Define scope/role constraints, expiry, replay behavior, collision handling and rollback; store only appropriate token digests. Use no actual email delivery. Keep this exercise pending until the learner independently implements, tests and explains it.
