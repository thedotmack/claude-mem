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

## Local command

The installed test also runs the npm executable with `2026 --no-open` and checks the same private result, invalid arguments and database integrity. This uses the packed build, independent of what the public npm registry currently serves.

The mixed-tool browser fixture has 144 Codex and 96 Grok Build sessions. The private film and end screen can use those labels. The PNGs and the Cloud Sync destination must stay free of them.

## Optional browser checks

Use an existing Playwright installation with its matching Chromium. Set `PW` to the absolute path of the Playwright package if the module is outside the checkout. Then run the following command in the same shell.

```sh
node tests/year-review-2026/e2e/cards.cjs "$run/reports"
```

Headless Chromium opens only the synthetic local HTML and blocks network requests. It plays the film to the end and checks reduced motion, reload, desktop and narrow layouts. Share My Card opens the picker. Sharing must send only the selected PNG to the test share sheet. The test compares it byte for byte with the displayed card and the download, checks cancellation, denial, copying and saving, then verifies that reloading preserves the same PNG.

Saved titles and counting controls must stay out of the interface, including the empty state. The film labels and all six PNGs must match across Free, trial, registered and connected profiles with the same records. Only the Cloud Sync action changes. Find the images in `reports/screens` and their export hashes in `reports/card-hashes.json`.

No live model, install hooks, Cloud Sync account, browser handoff, OS share sheet or payment service participates in these checks.
