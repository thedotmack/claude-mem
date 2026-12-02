# claude-mem Docker harness

A minimal container for exercising claude-mem end-to-end without polluting your
host. Not a dev environment — just enough to boot `claude` with the locally-built
plugin and inspect the files it writes to the mounted data directory.

## Files

| File | Purpose |
|------|---------|
| `Dockerfile` | Image definition (node:20-trixie + Bun + uv + Claude Code CLI + local `plugin/`) |
| `build.sh` | Runs `npm run build` then `docker build`. Tag defaults to `claude-mem:basic`. |
| `entrypoint.sh` | Runs inside the container. Copies mounted OAuth credentials, then starts the server, worker, or shell. |
| `run.sh` | Host-side launcher. Uses an API key or extracts OAuth credentials, mounts a persistent data directory, and uses the image's default server mode. |

## Quick start

Build the image from the repository root:

```bash
docker/claude-mem/build.sh
```

The image starts the server by default, including when launched with `run.sh`.
For a local shell with an existing `ANTHROPIC_API_KEY` in your environment,
select shell mode explicitly:

```bash
mkdir -p .docker-claude-mem-data
docker run --rm -it \
  -e CLAUDE_MEM_CONTAINER_MODE=shell \
  -e ANTHROPIC_API_KEY \
  -v "$PWD/.docker-claude-mem-data:/home/node/.claude-mem" \
  claude-mem:basic
```

Inside the shell, launch Claude Code with the staged plugin:

```bash
claude --plugin-dir /opt/claude-mem
```

Files written under `/home/node/.claude-mem` remain in
`./.docker-claude-mem-data` on the host after the shell exits.

## What's in the image

Mirrors the layout of [anthropics/claude-code's devcontainer](https://github.com/anthropics/claude-code/blob/main/.devcontainer/Dockerfile):
`FROM node:20` (the trixie variant here, for tree-sitter's glibc 2.39), non-root `node` user, global `npm install -g @anthropic-ai/claude-code`.
Skips the firewall/zsh/fzf/delta/git-hist tooling since this image is about
running claude-mem, not editing code.

On top of that:

- **Bun** (`/usr/local/bun`) — claude-mem's worker service runtime
- **uv** (`/usr/local/bin/uv`) — provides Python for Chroma per `CLAUDE.md`
- **`plugin/`** copied to `/opt/claude-mem` — the locally-built plugin tree
- **`/home/node/.claude`** and **`/home/node/.claude-mem`** — pre-created mount points

Layer ordering is deliberate: plugin files are copied **after** the `npm install`
layer so iterating on the plugin doesn't bust the CLI install cache.

## Pinning versions

Everything that matters is a `--build-arg` — pin for reproducibility, omit for
latest:

```bash
# From the repository root: the Dockerfile copies plugin/, so the build context
# has to be the repository, not docker/claude-mem/.
docker build \
  -f docker/claude-mem/Dockerfile \
  --build-arg BUN_VERSION=1.3.12 \
  --build-arg UV_VERSION=0.11.7 \
  --build-arg CLAUDE_CODE_VERSION=1.2.3 \
  -t claude-mem:basic .
```

| Arg | Default | Notes |
|-----|---------|-------|
| `BUN_VERSION` | `1.3.12` | Installed via the official `bun.sh/install` script, tag `bun-v${BUN_VERSION}`. |
| `UV_VERSION` | `0.11.7` | Installed via the versioned `astral.sh/uv/${UV_VERSION}/install.sh`. |
| `CLAUDE_CODE_VERSION` | `latest` | npm tag or exact version. Pin in CI, let it float locally. |

## Authentication

`run.sh` picks the first auth source that works, in this order:

1. **`ANTHROPIC_API_KEY`** env var — mounted straight into the container.
2. **macOS Keychain** — `security find-generic-password -s 'Claude Code-credentials'`.
3. **`~/.claude/.credentials.json`** — legacy on-disk form, still present on some
   older CLI installs and migrated machines.

If a credentials file is used, it's written to a `mktemp` file with `chmod 600`,
mounted read-only at `/auth/.credentials.json`, and the container's entrypoint
copies it to `$HOME/.claude/.credentials.json` before exec. An `EXIT` trap
deletes the temp file when `run.sh` returns — `docker run` is deliberately **not**
`exec`'d so the trap gets a chance to fire.

If no auth source is found, `run.sh` exits with an error pointing you at
`claude login` or `ANTHROPIC_API_KEY`.

## Shell mode with an OAuth credentials file

```bash
docker run --rm -it \
  -v "$(mktemp -d):/home/node/.claude-mem" \
  -e CLAUDE_MEM_CONTAINER_MODE=shell \
  -e CLAUDE_MEM_CREDENTIALS_FILE=/auth/.credentials.json \
  -v /path/to/creds.json:/auth/.credentials.json:ro \
  claude-mem:basic
```

## Environment variables

| Var | Where | Purpose |
|-----|-------|---------|
| `TAG` | `build.sh`, `run.sh` | Override image tag (default `claude-mem:basic`). |
| `HOST_MEM_DIR` | `run.sh` | Override host path for the persistent `.claude-mem` volume (default `$REPO_ROOT/.docker-claude-mem-data`). |
| `ANTHROPIC_API_KEY` | `run.sh`, entrypoint | API-key auth. Skips the OAuth creds extraction. |
| `CLAUDE_MEM_CONTAINER_MODE` | entrypoint | Select `server` (default), `worker`, or `shell`. Pass `-e CLAUDE_MEM_CONTAINER_MODE=shell` to `docker run` for a shell or a custom command. |
| `CLAUDE_MEM_CREDENTIALS_FILE` | entrypoint | Path (inside the container) to a mounted OAuth creds JSON. Copied to `$HOME/.claude/.credentials.json` at startup. |

## Passing args through

The entrypoint runs a custom command only in shell mode. Appending arguments to
`run.sh` leaves the entrypoint in server mode, so it does not run that command.
To check that Claude Code is installed without starting it:

```bash
docker run --rm -e CLAUDE_MEM_CONTAINER_MODE=shell claude-mem:basic bash -c 'command -v claude'
```

## Cleanup

```bash
rm -rf .docker-claude-mem-data   # wipes the persistent DB + Chroma store
docker rmi claude-mem:basic       # removes the image
```
