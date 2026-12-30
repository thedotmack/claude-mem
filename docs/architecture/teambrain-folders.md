# TeamBrain folder setup for hosts

Team folders are scoped to a team ID. They have stable IDs, editable names and
matching phrases. Members follow the current folder list only when they enroll
in the defaults. A manual selection remains fixed. Removing a folder stops
matching new notes without deleting historical records.

## Host integration

The hosted service has its own deployment. This repository includes an
Express and Bun SQLite implementation in `src/server/teambrain/TeamFolderHost.ts`.
Keep the editor disabled until the host implements the whole contract.

1. Create a `TeamFolderHost` with a durable database and the canonical TeamBrain
   origin used by the client, without a trailing slash. Mount behind the same
   authentication, JSON size limits and seat checks used for CLI membership.
   The seat resolver must look up the authenticated principal's current role
   in the requested team. Never trust identity or role fields in a request body.

   ```ts
   const folders = new TeamFolderHost(db, canonicalOrigin);
   folders.register(app, async (req, teamId) => {
     const user = await authenticateSyncRequest(req);
     return user ? lookupActiveSeat(user.id, teamId) : null;
   });
   ```

2. Add a boolean `follow_folders` to stored memberships, initially false.
   On each authorized membership save construct a candidate from the verified
   seat and the validated incoming selection. Set the flag only if the request
   explicitly supplies true and `folders.follows(candidate)` succeeds. Reject a
   stale subscription with 409 so the client can refresh. Clear the flag on
   manual selection or stop. Retain the usual overlapping-recipient checks.
3. Use `folders.effective(membership)` when calculating shared project keys
   for delivery, access checks and CLI status. Expose only the public status
   fields plus `folder_catalog` for the member's teams. Apply existing project,
   app, user and team restrictions on every delivery. A catalog is never an
   access grant. A host that omits the catalog keeps the editor hidden.
4. The registered POST at `/api/teambrain/cli/folders` checks the seat, validates
   the catalog and saves against the last revision inside a transaction. A
   concurrent edit produces 409. A successful response echoes the team ID in
   `X-CMEM-Team-Id` and returns the new revision. The server assigns new IDs.
   No member can supply a destination project path.

## Check the contract

Run `bun test tests/services/teambrain/folder-admin.test.ts`. The test exercises
the local worker and a loopback host, including denial for another team's ID,
stale revisions, custom phrases, renames and preservation of manual scopes.
