# Endless Mode for vanilla Claude Code

This opt-in preview runs the local Wire Gateway for one Claude Code process. After a tool call has a saved observation, the next model request can carry the timeline row in place of the original output. Your transcript keeps the original result. Tool work without observations stays available.

## See it happen with no account or inference bill

Install Bun 1.3.6 or newer and Claude Code with `--restricted` support (tested on 2.1.316). In this checkout run

```sh
bun install --ignore-scripts
bun scripts/endless-claude.mjs --demo
```

The demo uses an isolated temporary home, a real Claude Code CLI, a real loopback Wire Gateway, a scripted local model and a fixture observation. It reads a sample file, resumes the session and checks the actual next request. It exits unsuccessfully if the original output disappears from the local transcript, the observation is missing, raw output is still sent after the fold, or the latest question changes. This proves the request transformation. It cannot measure inference cost or model quality.

## Try a new direct API session

Use a dedicated test checkout and a clean, private data directory for this branch. **Do not point this older worker at an existing installation or database.** The preview requires the matching Wire worker. A regular release without its observation route will fail the preflight. Direct Anthropic API usage and observer inference cost money. Set your own API key in the shell using your usual secret manager. Use non-sensitive test work. The worker receives session activity and stores local memories. Raw gateway recording is disabled. The live process inherits your shell environment. Use a test machine without managed provider overrides. Subscription credentials, custom request headers, custom upstreams and hosted team routing are outside this preview.

With the matching worker running and configured for your chosen observer, launch from your test project with the full path to the checkout.

```sh
bun /path/to/claude-mem/scripts/endless-claude.mjs --live
```

The launcher checks the local observation endpoint before opening a loopback-only gateway. Claude Code runs with `--bare --restricted --strict-mcp-config`. It ignores user, project and local Claude settings so they cannot redirect the gateway. Managed policy still applies. The preview confines file tools to the working directories and omits shell execution, WebFetch and configured MCP servers. Use it for a focused file review. It retains normal local transcript storage. The launcher does not install a service, edit agent configuration or switch existing sessions. The only accepted live option is `--version` for checking startup. Explicit plugin flags are rejected and inherited Claude Code plugin paths are removed. Start a fresh conversation. If observations are delayed or unavailable, history may remain uncompressed. Exit Claude Code to stop this gateway.

For terminal continuity, run the same command inside `tmux new -s endless`. Detach with Ctrl-B then D. Rejoin with `tmux attach -t endless`. The terminal can survive a disconnect while the host stays up. Wire performs the context reduction.

## Verification

The offline demo exercised Claude Code 2.1.316 on Linux. The live preflight and CLI startup were exercised with a separate empty worker and `--live --version`. A paid model session and the observer's real summaries require separate evaluation. Use the existing Wire tests to check protocol behavior, including restarts, missing observations and active tool pairs.

```sh
bun test tests/wire-gateway/endless-mode.test.ts
```
