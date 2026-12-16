# Optional Per-User Google Drive Storage Architecture

This document records the architecture and implementation plan for optional,
per-user **"Bring Your Own Google Drive"** storage in `claude-mem`.

## 1. Core Requirements & Isolation Model

- **Optional opt-in per user**: Google Drive stays completely dormant
  (`CLAUDE_MEM_GDRIVE_ENABLED = 'false'`, no background timers, no Drive API
  calls, no `sync_outbox` / `synced_at` capture unless Cloud Sync or Drive Sync
  is enabled) until a user explicitly links their Google account.
- **Per-user storage isolation**: The application does not provision or share
  centralized Google Drive quota. User `abc` signs into `abc`'s own Google
  Drive, and user `bcf` signs into `bcf`'s own Google Drive.
- **Dual runtime support**:
  - **Local worker mode**: Stores credentials in `~/.claude-mem/settings.json`
    (redacted from API responses) and replicates/backs up SQLite state.
  - **Multi-user server mode**: Stores encrypted per-user credentials and sync
    cursors in PostgreSQL (`user_drive_connections`, keyed by `user_id`),
    supporting snapshot export/import and observation sync per authenticated user.
- **Dual storage modes**: Both multi-device op-log sync and verified snapshot
  backup/restore are supported under `GDRIVE_MODES` (`both`, `sync`, `backup`,
  `off`).
- **OAuth credentials**: Resolved via `resolveGDriveOAuthClientConfig()` with
  per-user/settings override (`CLAUDE_MEM_GDRIVE_CLIENT_ID` /
  `CLAUDE_MEM_GDRIVE_CLIENT_SECRET`) taking precedence over app/environment
  defaults (`CLAUDE_MEM_GDRIVE_CLIENT_ID` or `CLAUDE_MEM_GDRIVE_APP_CLIENT_ID`,
  or `__DEFAULT_GDRIVE_CLIENT_ID__`).

## 2. State Machine & Modes

Defined in one place in [`src/shared/gdrive.ts`](../../src/shared/gdrive.ts) per
[`docs/architecture/state-machines.md`](./state-machines.md):

- **States (`GDRIVE_STATES`)**:
  `unconfigured` -> `connected` -> `syncing` -> `connected`
  - `invalid_grant` / 401 -> `paused` (`Reconnect required`)
  - Network / 5xx error -> `error` (`Temporary error`)
- **Modes (`GDRIVE_MODES`)**:
  - `both`: Sync + Backups (multi-device sync and snapshots)
  - `sync`: Multi-device sync only
  - `backup`: Snapshot backups only
  - `off`: Paused (keep account linked, do not sync or back up)

## 3. OAuth 2.0, Scopes & Secret Handling

Implemented in [`src/services/gdrive/oauth.ts`](../../src/services/gdrive/oauth.ts)
and [`src/services/gdrive/client.ts`](../../src/services/gdrive/client.ts):

- **Narrow scope (`GDRIVE_OAUTH_SCOPES`)**:
  - `https://www.googleapis.com/auth/drive.file` (limits access strictly to
    folders/files created by `claude-mem` in the user's Drive)
  - `https://www.googleapis.com/auth/userinfo.email`
- **Account selection**: `buildGoogleAuthUrl()` passes
  `access_type=offline` and `prompt=consent select_account` so each user
  explicitly chooses their own Google account and receives a refresh token.
- **Local worker OAuth flow**: Uses PKCE (`S256`) and a temporary loopback
  callback server (`startLoopbackOAuthCallbackServer()`).
- **Server OAuth flow**: Uses PKCE (`S256`) plus HMAC-SHA256 signed state
  (`signServerOAuthState()` / `verifyServerOAuthState()`) bound to `userId` and
  `codeVerifier`.
- **Credential protection**:
  - Local worker: `CLAUDE_MEM_GDRIVE_REFRESH_TOKEN` and
    `CLAUDE_MEM_GDRIVE_CLIENT_SECRET` are listed in both `SECRET_SETTING_KEYS`
    and `FILE_ONLY_SETTING_KEYS` in
    [`src/services/worker/http/routes/SettingsRoutes.ts`](../../src/services/worker/http/routes/SettingsRoutes.ts),
    so settings HTTP routes never return or overwrite them.
  - Multi-user server: Refresh tokens are encrypted at rest with AES-256-GCM
    (`encryptDriveToken()` / `decryptDriveToken()`) using
    `CLAUDE_MEM_GDRIVE_TOKEN_ENCRYPTION_KEY`, `BETTER_AUTH_SECRET`, or
    `CLAUDE_MEM_SERVER_ENCRYPTION_KEY`.
- **Single-flight token refresh**: `GoogleDriveClient` deduplicates concurrent
  access-token refreshes and retries once on HTTP 401; `invalid_grant` transitions
  the connection to `paused` cleanly without clearing local data.

## 4. Google Drive Folder Layout

Every connected user gets an isolated `claude-mem/` root folder inside their own
Google Drive (cached as `CLAUDE_MEM_GDRIVE_FOLDER_ID` locally or
`drive_folder_id` in Postgres):

```text
claude-mem/
  devices/
    <deviceId>/
      ops/
        ops-<batchSeq>-<uuid>.json.gz   # Immutable canonical op-batch files
  backups/
    <deviceId>/
      claude-mem-<timestamp>.db.gz      # Local SQLite snapshot (via runSqliteFileJob)
      claude-mem-server-<timestamp>.json.gz  # Server mode team snapshot export
  media-v1/                             # Optional synced media variants (when enabled)
```

## 5. Multi-Device Sync & Verified Snapshots

- **Sync (`GoogleDriveSyncService` in `src/services/gdrive/sync.ts`)**:
  - Pushes pending local rows and mutations as immutable gzipped canonical
    `CanonicalWireOp` batches via `buildContentOperation()` /
    `buildMutationOperation()`.
  - Stamps `synced_at` / clears `sync_outbox` rows only after the Drive upload
    succeeds.
  - Lists peer `<deviceId>/ops/` folders, applies batches chronologically via
    `SyncApply` using `localPayload()` and per-remote cursor keys
    `gdrive_cursor:<remoteDeviceId>` in `sync_state`, and refreshes search
    documents when rows change.
- **Snapshot backup & restore (`GoogleDriveBackupService` in `src/services/gdrive/backup.ts`)**:
  - Creates offline snapshots via `runSqliteFileJob({ kind: 'snapshot' })`,
    gzips them, uploads to `backups/<deviceId>/`, and prunes older remote
    snapshots past retention count.
  - Restores download, decompress, verify SQLite schema and `quick_check` via
    `runSqliteFileJob({ kind: 'standalone' })`, and stage via
    `stagePendingRestore()` for atomic swap on next boot.
- **Observer lifecycle compliance**: Following
  [`docs/architecture/observer-lifecycle.md`](./observer-lifecycle.md), Google
  Drive sync only transports already-saved database records and never persists
  raw observer inputs or triggers LLM inference replay on reconnect/auth retry.

## 6. Interfaces & Endpoints

- **Local worker HTTP routes** ([`GoogleDriveRoutes.ts`](../../src/services/worker/http/routes/GoogleDriveRoutes.ts), loopback-guarded):
  - `GET /api/gdrive/status`
  - `POST /api/gdrive/connect`
  - `POST /api/gdrive/disconnect`
  - `POST /api/gdrive/sync/run`
  - `POST /api/gdrive/backup/run`
  - `GET /api/gdrive/backup/list`
  - `POST /api/gdrive/backup/restore`
- **Multi-user server HTTP routes** ([`GoogleDriveServerRoutes.ts`](../../src/server/routes/v1/GoogleDriveServerRoutes.ts), authenticated per `AuthContext.userId`):
  - `GET /api/gdrive/status`
  - `POST /api/gdrive/connect`
  - `GET /api/gdrive/oauth/callback`
  - `POST /api/gdrive/disconnect`
  - `POST /api/gdrive/mode`
  - `POST /api/gdrive/backup/run`
  - `GET /api/gdrive/backup/list`
  - `POST /api/gdrive/backup/restore`
  - `POST /api/gdrive/sync/run`
- **CLI (`npx claude-mem gdrive`)** ([`src/npx-cli/commands/gdrive.ts`](../../src/npx-cli/commands/gdrive.ts)):
  - `status`, `connect [--client-id <id>] [--mode both|sync|backup]`,
    `disconnect`, `sync`, `backup`, `list`, `restore <file-id> [--restart]`
- **Viewer UI**: `GoogleDrivePanel` inside the `Backups` tab of
  [`ContextSettingsModal.tsx`](../../src/ui/viewer/components/ContextSettingsModal.tsx)
  backed by [`useGoogleDriveStatus.ts`](../../src/ui/viewer/hooks/useGoogleDriveStatus.ts)
  and localized in `src/ui/i18n/settings-{zh,ko,fr,ja,pt-BR,ru}.ts`.

## 7. Verification Coverage

- OAuth, PKCE, token encryption, state signing, and Drive HTTP client:
  [`tests/services/gdrive/gdrive-oauth-client.test.ts`](../../tests/services/gdrive/gdrive-oauth-client.test.ts)
- Local multi-device Drive sync, `invalid_grant` -> `paused` handling, snapshot
  backup/retention, and corrupt-snapshot rejection + staged restore:
  [`tests/services/gdrive/gdrive-sync-backup.test.ts`](../../tests/services/gdrive/gdrive-sync-backup.test.ts)
- Multi-user server isolation (`abc` vs `bcf`), OAuth callback, sync, and
  snapshot backup/restore routes:
  [`tests/server/gdrive-server-routes.test.ts`](../../tests/server/gdrive-server-routes.test.ts)
