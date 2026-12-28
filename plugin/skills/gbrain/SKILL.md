---
name: gbrain
description: Bring the user's GBrain pages into Claude-Mem as observations, then search them with mem-search. Use when the user wants to import, feed or sync their GBrain (garrytan/gbrain) into Claude-Mem, asks "what does my GBrain say about X" through Claude-Mem, or wants to search their GBrain knowledge alongside their coding memory.
---

# GBrain

Claude-Mem can read the user's GBrain pages through the `gbrain` command and turn each page into an observation in the `gbrain` project. The observer reads them in the gbrain mode, so the notes are about people, companies, projects, meetings, decisions, ideas and facts, and each one cites its page slug. After that, mem-search finds them like any other memory.

## Requirements

- `gbrain` installed and a brain the user already uses (https://github.com/garrytan/gbrain). `gbrain list` must work from the same account.
- If `gbrain` is not on `PATH`, `CLAUDE_MEM_GBRAIN_BIN` in `~/.claude-mem/settings.json` holds the absolute path that `which gbrain` prints.
- The local Claude-Mem worker for `--apply` (`npx claude-mem start`).

## Import

1. **Preview first.** It lists pages and counts what is new, changed and unchanged. It sends nothing and makes no model calls.

```bash
npx claude-mem gbrain import
```

2. **Tell the user what it would cost before sending.** Each page sent is one observer call. Say how many pages the preview found and that `--apply` sends at most 50 per run unless they ask for more.

3. **Send** once the user agrees:

```bash
npx claude-mem gbrain import --apply              # up to 50 pages
npx claude-mem gbrain import --apply --limit 200  # up to 200 pages
npx claude-mem gbrain import --apply --all        # every new or changed page
```

Narrow it with `--type person` or `--slug-prefix companies/`. `--project NAME` files the observations under another project instead of `gbrain`.

4. **Rerun to continue.** Pages already sent are skipped unless they changed in GBrain. A page the worker skipped or that failed is sent again only when the user runs the import again; nothing retries on its own.

Pages under the export prefix (`CLAUDE_MEM_GBRAIN_SLUG_PREFIX`, default `claude-mem/`) are Claude-Mem's own observations written by the GBrain export. The import never reads them back.

If the command prints `Stopped:` (the worker is not reachable, turned the session away, or was still busy after waiting), report that and let the user rerun later. Do not loop the command yourself.

## Search

The observer writes the notes a little after `--apply` returns. Then use the mem-search skill with the project set to `gbrain`:

- `search` with `query` and `project="gbrain"`
- `timeline` around a result
- `get_observations` for the rows you need

Quote the page slug from the observation when the user wants to open the page in GBrain (`gbrain get <slug>`).
