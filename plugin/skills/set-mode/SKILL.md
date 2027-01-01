---
name: set-mode
description: Set the claude-mem observation mode for one project only, by writing its .claude-mem.json. Use when asked to "set mode", "change mode for this project", "use gstack mode", "Gary mode", or "switch this repo to code mode". Other projects keep the global CLAUDE_MEM_MODE.
---

# Set Mode

Pick the observation mode for the current project only. The project's `.claude-mem.json` holds it:

```json
{
  "mode": "code--gstack"
}
```

Every other project keeps the global mode (`CLAUDE_MEM_MODE` in `~/.claude-mem/settings.json`, `code` by default). Two projects open at the same time each use their own mode.

## Workflow

1. **List the modes.** GET `http://localhost:<port>/api/modes` on the local worker. The port is `port` in `~/.claude-mem/worker.pid`, which the running worker writes; each user has their own default, so do not guess it. The answer is `{ "active": "<global mode>", "modes": [{ "id", "name", "description", "source" }] }`.
2. **If the user named no mode**, show the list in plain words and ask which one.
3. **Check the mode exists** in that list. If it does not, say so and offer `/mode-creator` with "this project only" to make one.
4. **Find the project root**: the folder holding `.git`, or an existing `.claude-mem.json`. Never write the file in the home folder; there it would be ignored.
5. **Write `.claude-mem.json`.** If the file exists, keep every other field and change only `mode`. An empty file is fine to fill. If the file is not valid JSON, show it to the user and ask before replacing it.
6. **Confirm** in one line: the mode, the project, and that it applies from the next prompt.

To go back to the global mode, remove the `mode` field (or the file, if it holds nothing else).

## Modes worth knowing

| Mode | What it records |
|------|-----------------|
| `code` | Software work (the default) |
| `code--chill` | Software work, only what would be painful to rediscover |
| `code--gstack` | Software work plus GStack's strategic layer: scope decisions, demand signals, design choices, quality gates, eureka moments, shipping |
| `gstack` | Only the strategic layer, no code detail |
| `gstack--chill` | The strategic layer, only pivotal moments |

Language variants follow `code--<lang>` (for example `code--es`, `code--ko`, `code--ja`). Any mode the list shows works, including ones you made with `/mode-creator`.

## Good to know

- The new mode applies from the **next prompt** in that project, including in a session that is already running. Nothing recorded so far changes.
- A session that runs GStack skills switches to `code--gstack` by itself, unless its project picked a mode here. The project file always wins.
- Session-start memory for the project follows its mode, so GStack's own kinds of notes come back next session.
- A worker on another computer reads the mode the hook sends, so the file only has to exist where Claude Code runs.

## Example

User: "use gstack mode for this repo"

1. GET `/api/modes` and find `code--gstack`.
2. Read the repo's `.claude-mem.json` if present, keep its other fields.
3. Write `{ "mode": "code--gstack" }` (plus those fields) at the repo root.
4. Reply: "This repo now records in `code--gstack` from your next prompt. Other projects stay on `code`."
