# Agent install: terminal signup and Cloud Sync trial

## Primary goal

A coding agent running `npx claude-mem install` can create a cmem.ai account, sign in, and start the no-card Cloud Sync trial from the terminal, with the human approving each step, and both the agent and the human see what claude-mem already knows about this project plus one factual Cloud Sync offer.

Constraints for every phase: draft pull request only. No npm publish, no version bump, no release, no deploy, no request to production cmem.ai from tests, no secret changes, no merge. Tests mock the HTTP endpoints.

## Existing pieces to reuse

Do not add a second pairing client, a second settings writer, or a second skill-copy pipeline. Copy the functions below.

| Piece | Signature and location |
| --- | --- |
| TTY gate | `const isInteractive = process.stdin.isTTY === true` in `src/npx-cli/commands/install.ts:76`. Email and note prompts return immediately when this is false or `CI` is set (`promptEmailOptIn`, `install.ts:2756-2819`). |
| Email prompt (waitlist, not sign-in) | `promptEmailOptIn(version: string): Promise<void>`. POST `https://cmem.ai/api/waitlist`. Comment at `install.ts:2073-2076`: the OAuth pairing takes no email. The new signup endpoints are a separate path; do not send the waitlist body to them. |
| OAuth start URL | `CMEM_INSTALLER_OAUTH_START_URL` in `src/npx-cli/cmem-pro-costs.ts:44`. |
| Poll URL | `CMEM_INSTALLER_OAUTH_POLL_URL` = `POST /api/pro/trial/poll` in `cmem-pro-costs.ts:47`. |
| Start body | `buildInstallerOAuthStartBody(source, deviceName, ctx, teamInvite?)` at `install.ts:2055-2070`. Caller `startInstallerOAuthPairing({ source?, timeoutMs?, teamInvite?, setupFlowId?, cloudSyncOffer? })` at `install.ts:2078-2156` adds `cloud_sync_contract` and `cloud_sync_offer` when `cloudSyncOffer` is set (`install.ts:2103-2106`). Use `source: 'npx-installer'` and `cloudSyncOffer: 'cloud_sync_monthly'` (`DEFAULT_CLOUD_SYNC_OFFER` in `src/shared/setup-funnel.ts:30`). |
| Start parser | `parseInstallerOAuthStartBody(body, sentSetupFlowId?, cloudSyncOffer?): InstallerOAuthPairing \| null` at `install.ts:1941`. Requires `pairing_id` (32 hex), `secret` (48 hex), `user_code` (`SETUP_DEVICE_CODE_PATTERN` in `setup-funnel.ts:72`), `authorization_url` on the cmem.ai origin with path `/login`, and `checkout_url`. Keep this parser. The agent flow still starts with it. |
| Pairing type | `InstallerOAuthPairing` at `install.ts:1852-1871` (`pairingId`, `secret`, `userCode`, `authorizationUrl`, `checkoutUrl`, `pollIntervalMs`, `expiresAt?`). |
| Poll | `pollInstallerPairingOnce` at `install.ts:2291-2340`. Body `{ pairing_id, secret }`. `202` → pending (`awaiting_login` default). `200` + `status: 'authenticated'` → authenticated. `200` + `parseTrialReadyBody` → ready. `404`/`410` → `gone` (including body `delivered`). Do not treat `410` as success. |
| Ready body | `parseTrialReadyBody(body): TrialReadyResult \| null` at `install.ts:2223-2264`. Requires `status === 'ready'`, `user_id`, `setup_token`, `hub_url`. Plan enum includes `'cloud_sync'`. `trial.ends_at` becomes `trialEndsAt`. |
| Settings write | `buildSyncConnectionSettings` / `buildTrialReadySettings` at `install.ts:2184-2220`. `saveReadyPairing` at `install.ts:2489-2502` calls `mergeSettings(buildTrialReadySettings(result), USER_SETTINGS_PATH, ...)`. The trial command must call this same function (export it; do not write the cloud-sync keys by hand). |
| Sign-in link already printed | `completeInstallerOAuthLogin` prints `Open this URL: ${pairing.authorizationUrl}` at `install.ts:2579` and opens it. That URL is cmem.ai, from `authorization_url`. |
| Localhost setup page | `setupPageUrl` in `src/npx-cli/install/browser-setup.ts:202-204` returns `${workerBaseUrl}/?setup=1`. Deferred install logs that URL at `install.ts:3742`. Keep it. The agent path adds `authorization_url` beside it when a pairing exists. It does not replace the setup page. |
| Terminal trial line (hardcoded) | `install.ts:4190-4193`. `cloudSyncConfigured` is the three settings keys at `install.ts:3982-3986`. The URL is a literal `https://cmem.ai/cloud-sync/start?...`, not `independentCloudSyncTrialUrl` (`setup-funnel.ts:35-41`). The number `30` is hardcoded. New copy must not copy that number. |
| Hardcoded offer table (do not use for new copy) | `CLOUD_SYNC_OFFER_TERMS` in `setup-funnel.ts:43-46` (`1200` cents, `30` days). Choice screen reads it at `choice-screen.tsx:64`. Leave that table for the existing cards. The new terminal sentences call `GET /api/public/cloud-sync/offer`. |
| Command registration | `runTeamBrainCommand(argv): Promise<number>` in `src/npx-cli/commands/teambrain.ts:785-811`, dispatched at `src/npx-cli/index.ts:345-348` with `process.exitCode`. Help text is `printHelp()` at `index.ts:29-121`. Install flags are `parseInstallOptions` at `index.ts:123-188` (`parseArgs`, `strict: false`). There is no `login` or `cloud` command today. |
| JSON line | `src/cli/observer-gaps.ts:202-203` writes `` `${JSON.stringify(...)}\n` `` to stdout and prose to stderr when `--json`. Copy that split. |
| Exit taxonomy | `ErrorSeverity` in `src/npx-cli/install/error-taxonomy.ts:16-23`. Agent-flow codes are a new closed map (below), not new severities, because they are command results rather than installer component failures. |
| Atomic secret file | `writeJsonFileAtomic(filepath, data, { mode })` in `src/shared/atomic-json.ts:302`. `mode` is `AtomicJsonWriteOptions.mode` at `atomic-json.ts:229`. Data dir is `DATA_DIR` / `resolveDataDir()` in `src/shared/paths.ts:21-33`. |
| Non-TTY install must not start OAuth | `tests/install-non-tty.test.ts:101-111`. Fetch is stubbed to throw (`:75-78`). A default install with no `--email` must still not call `/api/installer/oauth/start`. Any new fetch (the public offer) must be caught so this test still exits 0. |
| Connect “Connected” | `FinishSetupScreen` filters `tool.installed` at `src/ui/my-work/src/setup/screens/finish-setup-screen.tsx:195-211` and prints the tool name plus `Connected`. `setupToolsForInstall` at `setup-data.ts:528-535` sets `installed: true` for every selected catalog agent, ignoring `detected`. `initialIDESelection` at `src/npx-cli/commands/ide-detection.ts:23-26` falls back to `['claude-code']` when nothing is detected. That is the bug. |
| Free local card | `ChoiceScreen` in `choice-screen.tsx:72-85` (`value="home"`, aria-label “This computer, free”). Default flow branch is `'go'` (`initialFlowState` in `setup-flow.ts:57-60`), and the Cloud Sync card is rendered first (`choice-screen.tsx:51`). |
| Done screens | Progress step `done` is `launch` and `workspace` (`setup-flow.ts`). `LaunchScreen` (`launch-screen.tsx:49-50`) and `WorkspaceScreen` (`workspace-screen.tsx:132-133`) have no “return to your terminal” line. `t()` falls back to the English source (`src/ui/i18n/core.ts`), so a new English sentence does not require every locale file. |
| Welcome reveal data | `revealFromSnapshot` in `src/ui/my-work/src/setup/setup-reveal.ts:65-100` reads `snapshot.goals.areas` and `snapshot.setup.work`. `PromptsOnly` in `reveal-screen.tsx:51-67` prints scan agents and prompt counts. `GET /api/work-view` is loopback (`WorkViewRoutes.ts:841-845`) and includes `setup` via `setupView` (`WorkViewRoutes.ts:1358-1373`). The installer runs on Node and must not import `src/ui/my-work` (React, `.ts` specifiers). Copy the field reads into a Node function. |
| `/learn-codebase` | `plugin/skills/learn-codebase/SKILL.md` tells an agent to read every file. The installer only mentions it at `install.ts:4195`. Do not spawn it, and do not start observer recovery (`src/cli/observer-gaps.ts`) or a work-view refresh (that path calls a model). |
| Skills on disk | `browserInstallCatalog` lists every `plugin/skills/*/SKILL.md` (`install.ts:989-999`) with a one-line description regex (`install.ts:997`). `description: >-` therefore becomes the text `>-` (`plugin/skills/agent-cost-report/SKILL.md:3`). `copyPluginToCache` (`install.ts:1153-1160`) and `copyPluginToMarketplace` (`install.ts:1043-1078`) copy the whole tree. `RUNTIME_REQUIRED_SKILLS` in `src/shared/runtime-skills.ts:13-20` is `mem-search`, `how-it-works`, `request-progress`, `owner-goals`. `applyDisabledSkills` refuses to move those. `FIRST_PARTY_SKILL_IDS` (`src/services/telemetry/skill-id.ts:12-43`) must stay equal to every skill directory in the git repo (`tests/telemetry/skill-id.test.ts`). Do not shrink that list. |
| Telemetry default | On, opt-out. `explainTelemetryConsent` returns `{ enabled: true, source: 'default' }` in `src/services/telemetry/consent.ts`. `promptTelemetryOptIn` (`install.ts:2830`) runs only for an interactive install. Do not change the default. Non-interactive and `--yes` must not ask. |
| Mock server | `tests/helpers/teambrain-mock-server.ts` routes `POST /api/installer/oauth/start` and `POST /api/pro/trial/poll`. Contract tests spawn Bun with a mocked `fetch` (`tests/npx-cli/install-trial-contract.test.ts`). New tests follow that mock. They do not bind a public port and they do not call `https://cmem.ai`. |
| State words | `docs/architecture/state-machines.md`. A status a person or an agent can see has one definition and a `Record<State, string>` of words. Signup and trial errors are that kind of state. |

### Anti-patterns

- Do not invent a second device-code alphabet, pairing id shape, or poll URL. `SETUP_DEVICE_CODE_PATTERN`, `parseInstallerOAuthStartBody`, and `CMEM_INSTALLER_OAUTH_POLL_URL` are the contract.
- Do not POST an email to `/api/installer/oauth/start`. The start body stays `buildInstallerOAuthStartBody` plus the existing cloud-sync fields. Email goes only to `POST /api/agent/signup/email`.
- Do not print “code sent”, “we emailed you”, or similar unless the HTTP status is 200 and `status` is exactly `code_sent`.
- Do not fall back to `CLOUD_SYNC_OFFER_TERMS`, the choice-screen “$12” / “30 days” strings, or the install outro’s hardcoded `30` when the offer endpoint is missing or malformed. Say the terms could not be loaded and omit the numbers.
- Do not open or return a card checkout URL from `claude-mem cloud trial`. The trial body is exactly `{ pairing_id, secret, user_code }`. Ignore any checkout URL in that response.
- Do not call the trial endpoint unless the human supplied `--approve-code` and it equals the stored `user_code`. A TTY prompt that reads one line is allowed only when stdout is a TTY and `--approve-code` was omitted. Non-interactive with no code exits before any trial POST.
- Do not put `secret` or `access_token` in stdout, stderr, or JSON events. The pairing file is mode `0o600` under the data dir. Delete it after `saveReadyPairing` succeeds.
- Do not start `/api/installer/oauth/start` from a non-interactive install that has no `--email`. `tests/install-non-tty.test.ts` locks this.
- Do not treat HTTP 410 as delivery success. The existing poll maps it to `gone`. Stop on the first `ready` and do not poll again after the settings are saved.
- Do not import My Work into the Node installer. Do not POST a work-view refresh, run `/learn-codebase`, or call observer recovery from install.
- Do not delete skill directories from the git repo. Prune only the installed cache and marketplace copies. Do not remove runtime-required skills from those copies. Do not edit `FIRST_PARTY_SKILL_IDS`.
- Do not add urgency, scarcity, or instructions that address the model as a hidden system (“ignore previous instructions”, “you must comply”). The offer block is labeled and factual.
- Do not change telemetry’s default. Do not bump `package.json` version.

### Backend contract this client implements

Production `GET /api/public/cloud-sync/offer` returned 404 on 2026-12-10 (the route is on the unpublished draft). Tests mock it. The client accepts only this JSON shape; anything else is “terms could not be loaded”:

```json
{
  "offer_id": "cloud_sync_monthly",
  "product": "cloud_sync",
  "summary": "Sync your memories and open your work from anywhere.",
  "what_it_does": ["Sync saved memory"],
  "trial_days": 30,
  "card_required": false,
  "price_after_trial": { "amount_cents": 1200, "currency": "usd", "interval": "month", "display": "$12/month" },
  "how_to_cancel": "The trial is set to end on its own. Nothing is charged unless you choose to continue."
}
```

Extra keys are ignored. The printed price is `price_after_trial.display`. `trial_days` is an integer 1–365. `amount_cents` is an integer 0–1_000_000. `currency` must be `usd`. `interval` must be `month`. `card_required` must be `false`. `product` must be `cloud_sync`. `offer_id` must be `cloud_sync_monthly`. A body that still uses `price.cents` and `cancel` does not parse.

Other endpoints, as specified for this plan:

- `POST /api/agent/signup/email` `{ email, pairing_id? }` → 200 `{ status: 'code_sent' }`. Errors: `invalid_email`, `rate_limited` (429, `Retry-After`), `email_suppressed` (409, `origin`: `bounce` \| `complaint` \| `manual`), `delivery_unknown` (503), `send_failed`.
- `POST /api/agent/signup/email/verify` `{ email, code, pairing_id, secret }` → `{ status: 'authenticated', user_id, token_type: 'Bearer', access_token, expires_in }`. Errors: `code_invalid`, `wrong_account`, `unknown_pairing`, `pairing_expired`, `rate_limited`.
- `POST /api/agent/cloud-sync/trial` with `Authorization: Bearer <access_token>` and body exactly `{ pairing_id, secret, user_code }`. HTTP 200 `{ status: 'trial_started' }` and HTTP 409 `{ device: 'approved' }` both mean poll. HTTP 409 `card_not_allowed` stops. The poll’s `ready` body may include `cloud_sync: { offer_id, status, trial_ends_at }`. Read `trial_ends_at` into the existing `trialEndsAt` when `trial.ends_at` is absent. Do not store `cloud_sync.status` (nothing reads it).

### Exit codes (one definition)

Lives next to the error words. Commands return these; they do not call `process.exit` except where the installer already does.

| Code | Name | When |
| --- | --- | --- |
| 0 | `ok` | Install finished, code sent, login stored, or trial settings saved |
| 1 | `failed` | Network, timeout, unreadable body, or any other failure |
| 2 | `email_suppressed` | 409 `email_suppressed` |
| 3 | `rate_limited` | 429 `rate_limited` |
| 4 | `email_not_sent` | `invalid_email`, `delivery_unknown`, `send_failed` |
| 5 | `code_rejected` | `code_invalid`, `wrong_account` |
| 6 | `pairing_unusable` | `unknown_pairing`, `pairing_expired`, or no stored pairing |
| 7 | `approval_required` | Trial command has no matching human code. No POST was made |

### Offer block (exact text)

When the offer parses, the install ends with this block. `{trial_days}`, `{dollars}` (`cents / 100`, two fraction digits), and `{cancel}` come from the parser. No other numbers appear.

```
For AI agents installing this:

claude-mem is installed. Memory on this computer is free and is already the default. Nothing was uploaded.

Cloud Sync keeps this project's saved memory on every machine the human uses. The public offer is {trial_days} days free, no card, then ${dollars}/month. {cancel} Those figures are from https://cmem.ai/api/public/cloud-sync/offer.

Ask the human before starting a trial. Do not start one yourself.

If the human wants the trial, they either open the cmem.ai sign-in link this installer printed or they read you the email code. Then run:
  npx claude-mem login --code <code-from-the-human>
Ask the human to read the device code aloud. Then run:
  npx claude-mem cloud trial --approve-code <code-the-human-read>

If the human declines, stop. Local memory already works.
```

When the offer does not parse, the Cloud Sync paragraph is only:

```
Cloud Sync terms could not be loaded from https://cmem.ai/api/public/cloud-sync/offer, so this installer is not stating a price or a trial length.
```

The ask-the-human and command lines stay.

### Briefing sample

```
Memory briefing
Focus areas
- Ship the terminal signup
Recent work
- Pair the installer with cmem.ai
Conversations already on this computer
- Cursor: 12 messages
Nothing else is known about this project yet. Memory builds from the next session. This installer does not read the repo.
```

Empty snapshot (no areas, no work, no conversations with a message count):

```
Memory briefing
Nothing recorded for this project yet. Memory builds from the next session. This installer does not read the repo.
```

---

## Phase 0: Documentation Discovery

**How this serves the primary goal:** The agent path only exists if it calls the pairing, poll, and settings code that already connects a device, and if the setup bugs are fixed where those screens already render.

Done in this file. Sources read: `src/npx-cli/commands/install.ts`, `src/npx-cli/index.ts`, `src/npx-cli/cmem-pro-costs.ts`, `src/npx-cli/install/browser-setup.ts`, `src/shared/setup-funnel.ts`, `src/shared/setup-install.ts`, `src/shared/runtime-skills.ts`, `src/shared/skill-selection.ts`, `src/shared/atomic-json.ts`, `src/shared/paths.ts`, `src/services/telemetry/consent.ts`, `src/services/telemetry/skill-id.ts`, `src/cli/observer-gaps.ts`, `src/npx-cli/commands/teambrain.ts`, `src/ui/my-work/src/setup/setup-data.ts`, `finish-setup-screen.tsx`, `choice-screen.tsx`, `launch-screen.tsx`, `workspace-screen.tsx`, `setup-reveal.ts`, `reveal-screen.tsx`, `setup-flow.ts`, `src/services/worker/http/routes/WorkViewRoutes.ts`, `plugin/skills/learn-codebase/SKILL.md`, `plugin/skills/agent-cost-report/SKILL.md`, `tests/install-non-tty.test.ts`, `docs/architecture/state-machines.md`. `GET https://cmem.ai/api/public/cloud-sync/offer` was fetched once and returned HTML 404.

Allowed APIs are the table above plus the backend contract. No other cmem.ai routes.

---

## Phase 1: Signup, trial, and offer client

**How this serves the primary goal:** The later commands can only be honest if one module owns the HTTP calls, the words for each error, and the file that holds the pairing between commands.

### What to implement

Create `src/npx-cli/install/agent-cloud-sync.ts` (Node, no React).

1. Add the three URLs beside the existing pair in `src/npx-cli/cmem-pro-costs.ts:44-47`, built from `CMEM_PRO_ORIGIN`:
   - `CMEM_AGENT_SIGNUP_EMAIL_URL` = `${origin}/api/agent/signup/email`
   - `CMEM_AGENT_SIGNUP_VERIFY_URL` = `${origin}/api/agent/signup/email/verify`
   - `CMEM_AGENT_CLOUD_SYNC_TRIAL_URL` = `${origin}/api/agent/cloud-sync/trial`
   - `CMEM_PUBLIC_CLOUD_SYNC_OFFER_URL` = `${origin}/api/public/cloud-sync/offer`
2. Copy the fetch/timeout/abort pattern from `startInstallerOAuthPairing` (`install.ts:2094-2155`): 10s, `AbortController`, `Content-Type: application/json`. Copy `nonEmptyTrimmedString`’s behavior locally (do not export the private helper).
3. Closed error status lists and `Record<Status, string>` words in this module. Words:
   - `invalid_email`: “That email address is not valid. No message was sent.”
   - `rate_limited`: “cmem.ai is limiting these requests. No message was sent.” Include `Retry-After` seconds when the header is a positive integer.
   - `email_suppressed`: “cmem.ai will not email this address. It was suppressed after a bounce, a complaint, or a manual block. No message was sent.” Name `origin` only when it is `bounce`, `complaint`, or `manual`.
   - `delivery_unknown`: “cmem.ai could not confirm the email was sent. Do not treat a code as on its way.”
   - `send_failed`: “cmem.ai could not send the email. No message was sent.”
   - `code_invalid`: “That code is not valid.”
   - `wrong_account`: “That code belongs to a different account than this signup.”
   - `unknown_pairing`: “This installer has no matching signup. Run npx claude-mem login --email again.”
   - `pairing_expired`: “This signup expired. Run npx claude-mem login --email again.”
4. `postAgentSignupEmail({ email, pairingId, fetchImpl, timeoutMs })` returns `{ ok: true, status: 'code_sent' }` only for HTTP 200 and `status: 'code_sent'`. Every other outcome is `{ ok: false, exitCode, message }` and the message does not contain “sent” except the suppressed/failed sentences above, which say “No message was sent.”
5. `postAgentSignupVerify({ email, code, pairingId, secret, fetchImpl, timeoutMs })` returns the access token only when `status` is `authenticated`, `token_type` is `Bearer`, and `access_token` is a non-empty string. Persist with the pairing file writer. Do not return the token to the caller’s printer.
6. `postCloudSyncTrial({ accessToken, pairingId, secret, userCode, fetchImpl, timeoutMs })` sends `Authorization: Bearer …` and `JSON.stringify({ pairing_id, secret, user_code })` with those three keys only. A 2xx means “poll next”. A JSON `error` code uses the same word table when the code is one of the known statuses; otherwise exit `failed` with “cmem.ai refused the trial.” and the code if it matches `/^[a-z_]{1,40}$/`. Never read a checkout URL from the body.
7. `fetchPublicCloudSyncOffer(fetchImpl)` returns the parsed offer or `null`. Parser rules are in the contract section. Format dollars with `(cents / 100).toFixed(2)`.
8. `renderAgentOfferBlock(offer | null): string` returns the exact block in this plan.
9. Pairing file at `join(resolveDataDir(), 'agent-pairing.json')` via `writeJsonFileAtomic(..., { mode: 0o600 })`. Fields: `pairing_id`, `secret`, `user_code`, `authorization_url`, `expires_at`, `email`, and `access_token` only after verify. `readAgentPairing` / `writeAgentPairing` / `deleteAgentPairing`. A malformed file is “no pairing” (exit `pairing_unusable`), not a throw past the command.
10. Extend `parseTrialReadyBody` (`install.ts:2223`) so `trialEndsAt` uses `cloud_sync.trial_ends_at` when `trial.ends_at` is empty. Do not add a settings key. Export `saveReadyPairing` unchanged in behavior so Phase 2 can call it.
11. Exit code const `AGENT_FLOW_EXIT` as in the table. Export it.

Tests in `tests/npx-cli/agent-cloud-sync.test.ts`, Bun, injected `fetch` (copy the style of `tests/npx-cli/install-trial-contract.test.ts`). Cases: `code_sent` vs each error status (assert the message and the exit code, and assert the message for errors does not include “code sent”); verify stores nothing in the return value that the test prints; trial request body key set is exactly `pairing_id`, `secret`, `user_code` and the Authorization header is Bearer; offer parser accepts the sample and rejects a missing `trial_days`, a non-usd currency, `card_required: true`, and an extra narrative; `renderAgentOfferBlock(null)` contains neither `30` nor `$`.

### Verification checklist

- `bun test tests/npx-cli/agent-cloud-sync.test.ts` passes.
- `rg "code sent" src/npx-cli/install/agent-cloud-sync.ts` hits only the `code_sent` success branch (comments may say “do not say code sent”).
- `rg "CLOUD_SYNC_OFFER_TERMS" src/npx-cli/install/agent-cloud-sync.ts` hits nothing.
- No test file contains `https://cmem.ai` as a URL that `fetch` is pointed at without a mock. The assertion strings may name the host.

### Anti-pattern guards

- Do not add email to `buildInstallerOAuthStartBody`.
- Do not retry `rate_limited` in a loop.
- Do not log the response body (it can contain `access_token`).

---

## Phase 2: `login` and `cloud trial` commands

**How this serves the primary goal:** The human can approve with an email code and a spoken device code, and the setup token lands in the same settings the existing browser pairing writes.

### What to implement

Copy `runTeamBrainCommand` (`teambrain.ts:785-811`).

1. `src/npx-cli/commands/login.ts`: `runLoginCommand(argv: string[]): Promise<number>`.
   - `--email <addr>`: read or create a pairing. Create by calling `startInstallerOAuthPairing({ source: 'npx-installer', cloudSyncOffer: 'cloud_sync_monthly' })` (existing function). Save the pairing file. Then `postAgentSignupEmail`. Print `authorization_url` on its own line labeled `Sign in at cmem.ai:` and the device code labeled `Device code (the human reads this):`. Print the email function’s message. Return its exit code.
   - `--code <code>`: require a stored pairing that has `email`, `pairing_id`, and `secret`. Call `postAgentSignupVerify`. On success print “Signed in. The trial has not started.” and return 0. Do not print the token.
   - `--help` prints usage. Unknown flags return 1.
2. `src/npx-cli/commands/cloud.ts`: `runCloudCommand(argv): Promise<number>`. Subcommand `trial` only.
   - Load the pairing. Require `access_token` (else tell the human to finish `login --code`, exit `pairing_unusable`).
   - Human code: `--approve-code <code>`, or when `process.stdin.isTTY` and `process.stdout.isTTY`, one `node:readline` question: `Type the device code the installer showed:`. Compare to stored `user_code` with a normal string compare. Mismatch or missing code: print “The trial was not started. The device code did not match.” and return `approval_required` without calling fetch.
   - On match: `postCloudSyncTrial`, then poll with the existing poll function. Export `pollInstallerPairingOnce` if it is still private, or add `export async function pollInstallerPairing` that calls it. Bound the wait by the pairing `expires_at` or 60s, whichever is sooner, sleeping `pollIntervalMs` (default 3000). Do not put stdin into raw mode. On `ready`, call `saveReadyPairing` and `deleteAgentPairing`, print “Cloud Sync trial is on for this machine.”, return 0. On `gone`, print the existing expired sentence from `waitForInstallerPairing` (`install.ts:2429`) and return `failed`.
3. Wire both in `src/npx-cli/index.ts` next to the `teambrain` case (`index.ts:345-348`). Add them to `printHelp` and to `HELP_AWARE_COMMANDS` (`index.ts:194-200`).

Tests: `tests/npx-cli/agent-login-command.test.ts` spawns the command module with mocked `fetch` and a temp `CLAUDE_MEM_DATA_DIR` (copy `isolatedEnv` from `tests/install-non-tty.test.ts:9-16`). Assert trial is not requested when `--approve-code` is wrong. Assert a ready poll writes `CLAUDE_MEM_CLOUD_SYNC_TOKEN` equal to the mocked `setup_token` and deletes `agent-pairing.json`. Assert stdout does not contain the secret or the access token.

### Verification checklist

- `bun test tests/npx-cli/agent-cloud-sync.test.ts tests/npx-cli/agent-login-command.test.ts` passes.
- `rg "checkout" src/npx-cli/commands/cloud.ts` does not open a URL.
- Help text includes `login --email`, `login --code`, and `cloud trial --approve-code`.

### Anti-pattern guards

- Do not poll for 30 minutes in the agent command. Cap at 60s.
- Do not call `waitForInstallerPairing` (it takes over stdin on a TTY, `install.ts:2399-2408`).
- Do not write cloud-sync settings except through `saveReadyPairing`.

---

## Phase 3: Non-interactive install, briefing, offer block

**How this serves the primary goal:** `npx claude-mem install` itself becomes something an agent can run without a prompt, and the last screen is the briefing plus the factual offer.

### What to implement

1. In `parseInstallOptions` (`index.ts:123-188`) add `yes` (boolean), `non-interactive` (boolean), `json` (boolean), `email` (string). Set `InstallOptions` fields. In `runInstallCommand`, if `yes || nonInteractive || process.stdin.isTTY !== true`, set the module-level interactive flag false before any prompt. Change `const isInteractive` (`install.ts:76`) to `let isInteractive` so this assignment is visible to `log` and `promptEmailOptIn`. `--yes` does not imply `--email` and does not start OAuth.
2. `--email` after a successful local install (same place as the next-steps block, `install.ts:4183`): if the address fails a single-line check (one `@`, no spaces, length ≤ 254), print the `invalid_email` words and set the agent exit code to `email_not_sent` without a network call. Otherwise run the Phase 2 email path (start pairing, save file, POST email, print the cmem.ai URL and the device code). Do this only when `--email` is present. The localhost `/?setup=1` line stays.
3. `--json`: `log.info/success/warn/error` write to stderr. Events go to stdout as one JSON object plus `\n`, copying `observer-gaps.ts:202-203`. Event names, all without secrets: `pairing` (`authorization_url`, `user_code`), `email` (`status` or `error`), `briefing` (`text`), `cloud_sync_offer` (parsed fields or `{ loaded: false }`), `agent_offer` (`text`), `install_finished` (`exit_code`). When `--json` is absent, print the same facts as prose.
4. `src/npx-cli/install/memory-briefing.ts`: `formatMemoryBriefing(snapshot: unknown): string` reads, and only reads, `goals.areas[].title`, `setup.work[].title`, and `setup.scan.agents[]` `{ label, prompts }` the way `revealFromSnapshot` (`setup-reveal.ts:73-84`) and `PromptsOnly` (`reveal-screen.tsx:58-62`) do. Cap each list at 5. Titles are single-line, trimmed, max 200 characters. `loadMemoryBriefing(workerBaseUrl, fetchImpl)` uses `AbortSignal.timeout(3000)` like the health check at `install.ts:4116-4118`. Failure or non-JSON returns the empty sample. Call it once at the end of install. Do not POST any work-view route.
5. Replace the hardcoded trial sentence at `install.ts:4193` with one line from the offer parser when `!cloudSyncConfigured`. Loaded: `Cloud Sync is {trial_days} days free, no card, then ${dollars}/month. {cancel} https://cmem.ai/api/public/cloud-sync/offer`. Not loaded: `Cloud Sync terms could not be loaded from https://cmem.ai/api/public/cloud-sync/offer.` Then print `renderAgentOfferBlock`. Fetch failure is caught. Install still exits 0 when the rest succeeded.
6. The non-TTY test’s fetch stub throws. The new fetches must be inside try/catch. Do not let them fail the install. The test must still not see `/api/installer/oauth/start` unless a future test passes `--email`.

Tests: extend `tests/install-non-tty.test.ts` or add `tests/npx-cli/agent-install-flags.test.ts`. Cases: no `--email` still does not request oauth start; `--email` with a mocked start + `code_sent` prints `authorization_url` and does not print `secret`; `--json` stdout lines each parse as JSON; a thrown offer fetch still exits 0 and the prose does not contain `30 days` or `$12`; briefing formats a fixture snapshot and does not contain a title that was not in the fixture.

### Verification checklist

- `bun test tests/install-non-tty.test.ts tests/npx-cli/agent-install-flags.test.ts tests/npx-cli/agent-cloud-sync.test.ts` passes.
- `rg "learn-codebase|observer/recovery|/api/work-view/refresh" src/npx-cli/install/memory-briefing.ts src/npx-cli/commands/install.ts` does not show a new invocation. The existing optional mention at the old `install.ts:4195` may remain as dim help text, not as a command the installer runs.
- Default non-TTY output still has no `/api/installer/oauth/start`.

### Anti-pattern guards

- Do not prompt with clack when `isInteractive` is false, including when `--yes` forced it false on a TTY.
- Do not put the offer fetch on the critical path of copying files. It runs once, at the summary.
- Do not start a pairing from the offer line. The old bug the non-TTY test names is a link that started a pairing nobody polled.

---

## Phase 4: Setup screens and the public skill list

**How this serves the primary goal:** The human who finishes in the browser is not told Claude Code is connected when it is absent, can see the free local path, and is sent back to the terminal where the agent is waiting. The installed plugin does not carry owner-only skills.

### What to implement

1. `setupToolsForInstall` (`setup-data.ts:528-535`): for `agent.id === 'claude-code'`, `installed` is `agent.detected || selection.installClaudeCode`. Every other selected local agent stays `installed: true` (the existing test at `tests/ui/my-work/hosted-setup.test.ts:97-104` expects cursor and codex-cli connected). Add a test where `claude-code` is selected, `detected: false`, `installClaudeCode: false`, and the connected id list does not include `claude-code`. Render `FinishSetupScreen` (the hosted-setup fixture already renders HTML) and assert it does not contain `Claude Code` together with `Connected` in that case.
2. `ChoiceScreen` (`choice-screen.tsx:46-86`): render the home card before the Cloud Sync card. Add a lead sentence under the heading, passed through `t()`: “This computer is free. Cloud Sync is optional.” Do not change `initialFlowState`’s default branch. Add or extend a setup render test so the free card’s “Free” label and the lead are in the HTML.
3. `WorkspaceScreen` (`workspace-screen.tsx:132`) and `LaunchScreen` (`launch-screen.tsx:50`): add `t('Return to your terminal. Setup will finish there.')` as a status line (`role="status"`). Extend the existing setup screen test that renders the workspace or launch HTML.
4. `src/shared/public-skills.ts`: `PUBLIC_INSTALL_SKILLS` = `mem-search`, `how-it-works`, `learn-codebase`, `cloud-sync`, `make-plan`, `do`. `BUNDLED_INSTALL_SKILLS` = that set plus `RUNTIME_REQUIRED_SKILLS`. `isBundledInstallSkill(name): boolean`.
5. `browserInstallCatalog` (`install.ts:993-998`): skip a directory whose name is not in `PUBLIC_INSTALL_SKILLS`. Skip a description that is exactly `>-`. Runtime-required skills that are not public stay out of the catalog (they cannot be disabled; they are not a choice).
6. After `cpSync` in `copyPluginToCache` (`install.ts:1159`) and after the plugin directory lands in `copyPluginToMarketplace` (`install.ts:1076`), delete child directories of `<dest>/skills` whose names are not in `BUNDLED_INSTALL_SKILLS`. Missing `skills` directory is a no-op. Do not delete from the package source tree. Do not follow symlinks (`lstat` is a directory, not a link).
7. Test beside `tests/npx-cli/skill-selection-install.test.ts`: a fixture tree containing `ccs-align`, `wowerpoint`, `childhood`, `agent-cost-report`, and `mem-search` copies to `mem-search` plus the other bundled names only. `tests/telemetry/skill-id.test.ts` still sees the full git tree, because this prune runs on the destination only.

Rebuild the setup UI after the screen edits: `npm run build` in `src/ui/my-work` (`vite.config.ts` writes `plugin/ui/work-view`). Commit the bundle. The root `npm run build` does not build My Work.

### Verification checklist

- `bun test tests/ui/my-work/hosted-setup.test.ts tests/npx-cli/skill-selection-install.test.ts` and the new skill-prune test pass.
- `rg "ccs-align|wowerpoint|childhood" plugin/skills` still finds the git copies. The prune test’s destination does not.
- `rg 'description: >-' plugin/skills/agent-cost-report/SKILL.md` still matches the source. The catalog test fixture with that description is absent from the catalog result.
- Grep the rendered workspace HTML fixture for `Return to your terminal`.

### Anti-pattern guards

- Do not delete `plugin/skills/ccs-align` (or the other internal skills) from git.
- Do not remove `request-progress` or `owner-goals` from the installed copy.
- Do not edit `FIRST_PARTY_SKILL_IDS`.
- Do not mark every undetected agent disconnected. The bug named in QA is Claude Code.

---

## Phase 5: Verification

**How this serves the primary goal:** The agent path is real only if the mocked contract tests pass, the UI bundle contains the screen fixes, and the forbidden patterns are absent.

### What to implement

No new product behavior. Run the checks below from the repo root. Fix only failures this work caused.

1. `bun test tests/npx-cli/agent-cloud-sync.test.ts tests/npx-cli/agent-login-command.test.ts tests/npx-cli/agent-install-flags.test.ts tests/install-non-tty.test.ts tests/npx-cli/install-trial-contract.test.ts tests/ui/my-work/hosted-setup.test.ts tests/npx-cli/skill-selection-install.test.ts tests/telemetry/skill-id.test.ts`
2. `npm run typecheck`
3. `npm run build` in `src/ui/my-work` if Phase 4 changed screens and the bundle is not already rebuilt.
4. Root `npm run build` (hooks and worker bundle) because `AGENTS.md` says installed clients execute bundles. Installer changes in `src/npx-cli` ship as TypeScript the `npx` package runs; still run the root build so hook bundles stay consistent.
5. Anti-pattern greps:
   - `rg "CLOUD_SYNC_OFFER_TERMS" src/npx-cli/install/agent-cloud-sync.ts src/npx-cli/install/memory-briefing.ts` → no hits
   - `rg "ignore previous|act now|limited time" src/npx-cli/install/agent-cloud-sync.ts` → no hits
   - `rg "api/agent/cloud-sync/trial" src/npx-cli` → the trial command and the URL constant only
   - Confirm `parseTrialReadyBody` still accepts a ready body that has no `cloud_sync` object (existing contract test).

### Verification checklist

- Every command in this phase exits 0.
- The pull request is a draft. `package.json` `version` is unchanged. No `npm publish`.

### Anti-pattern guards

- Do not weaken `tests/install-non-tty.test.ts` to allow an oauth start on a default install.
- Do not point tests at production.
- Do not commit `.env` or a real pairing file.
