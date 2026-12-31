# TeamBrain member guardrails

This is the proposed host contract for the MCP and CLI clients. Ship the host
support first. A client that cannot verify a source rule pauses automatic filing
and refuses history copies.

## Member storage

Use the authenticated member's seat in the chosen team as the storage key.
Require the existing sync credential and active membership for all writes.
Do not put a member's choices into shared observations or another member's
status. Clear them on leave. A new membership must not reuse a prior revision.

* `GET /api/teambrain/cli/status` returns `guardrails` on each of the caller's
  memberships. Use null for an unset rule. For a saved choice, return
  `{revision, since, rule: {projects, repositories}}`. The revision is a
  monotonically increasing positive safe integer and since is the host
  timestamp in epoch milliseconds. Do not cache this response.
* `POST /api/teambrain/cli/guardrails` takes `{team_id, expected_revision, rule}`.
  Validate the strict source rule in `src/shared/team-guardrails.ts`. Atomically
  compare and replace only this member's rule. Zero expects no saved choice.
  Return HTTP 409 on a stale write. Return `{ok: true, team_id, guardrails}`
  after commit. Keep a revision even when both lists are empty.
* This operation never changes folder membership, enrolls a device or starts
  a backfill. Device-only legacy files may be shown as suggestions to their
  owner. Never upload them on login.

## History

`POST /api/teambrain/cli/guardrails/backfill` accepts only
`{team_id, days, expected_revision}`. Validate 1–90 whole days. Lock and
check the current seat and revision at copy time on every page. Reject a
changed revision with HTTP 409. Keep the existing consent, app, folder,
rate, row and deduplication limits. Enforce the same restrictions on legacy
and web entry points so another client cannot bypass a saved rule.

Use `permitsHistoricalSource` with trusted capture metadata for each candidate.
A named environment requires its recorded identity. A repository requires
the canonical host, full owner path and repository at capture time. A note's
text, current checkout, destination folder, filename or unqualified slug
cannot establish that identity. Skip records with missing required evidence.
Never send raw paths or Git credentials. The live-filing start time does
not itself grant permission to copy history.

Return the existing audit fields plus `team_id` and `applied_revision`. Keep
partial runs idempotent. An interrupted client must be able to request the
same window without creating duplicates.

Before rollout, exercise two separately authenticated devices, simultaneous
writes, a pause between pages, leave and rejoin, and legacy callers against
the actual hosted routes. Loopback fixtures cover the client protocol only.
