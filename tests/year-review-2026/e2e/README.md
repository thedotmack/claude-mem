# Exercise the installed /2026 command

Run from the root of a built checkout with its dependencies available. Use a trusted package from the same checkout. The test compares every file in the packaged skill against the source and against the installed cache.

Use Python 3.12 or newer, a current Claude Code CLI, Node 22.12+ and Bun 1.2.16+. The tested environment is macOS with Claude Code 2.1.346. The macOS runner restricts the subprocesses to its loopback model server with `sandbox-exec`. On another platform use an isolated environment with loopback access and external traffic blocked.

```sh
run="$(mktemp -d)"
npm pack --offline --ignore-scripts --pack-destination "$run"
python3 -B tests/year-review-2026/e2e/installed.py "$run"/*.tgz --evidence "$run/reports"
```

The installer uses a temporary home, a new project, a local marketplace and disabled hooks and MCP servers. It installs a synthetic earlier version of the same package without the skill, then updates to the unmodified package. Claude Code receives both `/2026` and `/claude-mem:2026` as real commands. A loopback model fixture calls only the renderer command in the loaded skill, once, and relays its result. A conflicting personal command checks that the qualified name still works.

The fixture creates two local SQLite profiles. It checks a Free profile, a local trial marker, configured sync without a receipt, and a confirmed past sync. The real writer, downloader, apply logic and search use an in-memory test transport. Only the new synthetic decision and its prompt cross to the second store. Replay must leave one search hit. The receiving profile must not get credit for its imported record. Each render checks the unchanged database, private file modes, local link and excluded data. The optional title run calls the installed renderer with the literal `--with-titles` flag and checks that only selected moments contain the synthetic titles.

## Optional Cloud Sync command checks on macOS

Use the same local archive to test the exact executable that `npx claude-mem@latest sync connect --account …` would run after publication.

```sh
node tests/year-review-2026/e2e/connect.cjs "$run"/*.tgz
```

The runner unpacks the npm bin and manifest into a temporary directory. Each CLI process runs under `sandbox-exec` with networking and child processes disabled. A Node preload substitutes the worker, browser launcher and OAuth responses. The test checks the approval link, pending and expired codes, a bundled Pro account, wrong-account refusals, worker restart and verification, the local viewer URL, and an already-connected retry. A separate data directory tests that a worker URL override or an address change during approval stops the connection. Unexpected requests, provider changes and printed credentials fail the test. No account is enrolled and no local worker is contacted.

## Optional browser checks

Use an existing Playwright installation with its matching Chromium. Set `PW` to the absolute path of the Playwright package if the module is outside the checkout. Then run the following command in the same shell.

```sh
node tests/year-review-2026/e2e/cards.cjs "$run/reports"
```

Headless Chromium opens only the synthetic local HTML and blocks network requests. The test opens the private details to confirm the title opt-in, compares film labels and each downloaded portrait and story PNG with aggregate-only runs across account states, simulates image sharing and clipboard failure, checks phone and desktop layouts and plays the film through to the end. Find the PNGs and screenshots in `reports/screens` and their export hashes in `reports/card-hashes.json`.

No live model, install hooks, Cloud Sync account, browser handoff, OS share sheet or payment service participates in these checks.
