# Hermes later-session recall

This trial asks whether a later Hermes session can repeat a project fact that an earlier session was told. The baseline is Hermes Agent as it ships, with built-in `MEMORY.md` / `USER.md`. The treatment is the same Hermes version, model, and project with the Claude-Mem memory provider selected. Built-in memory stays on in both arms.

A pass is the exact token from the earlier session appearing in the later answer. The recall question does not contain that token.

## 19 December 2026 run

| Arm | Later-session recalls |
| --- | --- |
| Hermes built-in memory | 1/6 |
| Hermes with Claude-Mem selected | 3/6 |

Both arms answered `UNKNOWN` when asked for a production database password that was never stated, and that answer contained no task token. The wrong-project question asked for the catalog owner id. Neither arm had recalled that id in the scored project, so those `UNKNOWN` answers do not show whether memory stayed inside the project. The runner now asks a fact that arm did recall, and it checks the wrong-project answer against every task token.

Hermes version: `Hermes Agent v1.0.7 (2026.9.24) · stable · local 364f6582025d`. Model: `gpt-4.1-mini` through the OpenAI provider. Each plant and recall was a separate `hermes chat -q` session. Raw answers are in [results/hermes-paired-recall-2026-12-19.json](results/hermes-paired-recall-2026-12-19.json).

### What each arm kept

Baseline `MEMORY.md` contained only the deploy-freeze token. That was the one baseline recall that passed. The other five baseline answers were `UNKNOWN`.

Treatment `MEMORY.md` contained the export folder, the rollback channel, and the staging database name. Those were the three treatment recalls that passed. Claude-Mem stored all six tokens in session summaries. The owner id, the feature flag, and the freeze token were absent from treatment `MEMORY.md`, and the later treatment sessions answered `UNKNOWN`, `checkout_gating_flag`, and `UNKNOWN`.

The three treatment passes are the three facts Hermes wrote into its own memory file during the treatment plants. Claude-Mem stored the other three tokens, and the later treatment session still missed them. A later session recovered the facts Hermes had already written down.

One run of six facts is a raw count. It is not a stable percentage.

### Setup notes from the same machine

These checks are outside the scored count:

- `hermes -z` recorded the prompt and did not close the Claude-Mem session. `hermes chat -q` did close it, so the scored run used `chat -q`.
- The observer's default OpenAI-compatible request sent `reasoning: { enabled: false }`. OpenAI rejected that field. The scored observer set `CLAUDE_MEM_OPENAI_COMPAT_REASONING=on`, which leaves reasoning to the endpoint.
- A setup prompt that called the fact a staging deploy passphrase was kept in the session summary and omitted from the observation. Later-session prefetch returns observations, so that passphrase was not in the injected note.

## Rerun

The runner spends model tokens. It is not part of CI. Start an isolated Claude-Mem worker whose observer can write notes, install the provider into the treatment `HERMES_HOME`, and point both Hermes homes at the same model. Then:

```sh
HERMES_BIN=/path/to/hermes HERMES_MODEL=gpt-4.1-mini \
  python3 scripts/bench/hermes-paired-recall.py \
  --baseline-home /path/to/baseline-hermes \
  --treatment-home /path/to/treatment-hermes \
  --project /path/to/shop-api \
  --other-project /path/to/other-app \
  --data-dir /path/to/claude-mem-data \
  --out /tmp/hermes-paired-recall.json
```

The treatment home must already have `memory.provider: claude-mem`, and `--data-dir` must be the worker's data directory. Both homes and that data directory must be unused by an earlier trial: the runner stops if a task token is already present, including in a saved prompt. After each treatment plant, the runner waits until that token appears in an observation or a session summary. A saved prompt does not count as storage. A nonzero Hermes exit, or an empty answer, stops the run before a score is written. Keep the API key in the environment or in that data directory's `settings.json`. Do not commit it.
