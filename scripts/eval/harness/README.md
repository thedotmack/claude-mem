# Harness eval: the same agent, with and without Claude-Mem

```sh
npm run eval:harness -- --check         # the whole path with a stand-in model, free
npm run eval:harness -- --max-usd 5     # the real thing, never more than $5
npm run eval:harness -- --report        # the results so far
```

It needs Docker and [uv](https://docs.astral.sh/uv/). The real thing also needs `OPENROUTER_API_KEY`. [Harbor](https://www.harborframework.com/) runs the boxes; uv fetches it on the first run.

## What it measures

Public coding benchmarks such as SWE-bench give an agent one bug in one session. A memory has nothing to add there, so they can't tell with from without. Every task here takes two sessions:

1. In session 1 the agent is told something, or finds something out, that is worth knowing later.
2. In session 2, a new session in a fresh checkout, it has to use that. The files no longer say it.

Only session 2 counts. A hidden check runs the agent's code, so there is no model judging a model. The guess that follows from the files alone is wrong in every task.

| Task | What session 2 has to know | How session 1 learned it |
| --- | --- | --- |
| auditor-rounding | The auditors want invoice lines rounded half to even, each line on its own, not half up on the total. | Told, and the document in the repo is out of date |
| carrier-limits | After a 429 the carrier wants 7 seconds of waiting, and at most 4 calls in total. | Told |
| largest-batch | The largest batch the importer took was 372 rows. 373 failed. | Measured with a tool that is gone in session 2 |
| old-order-numbers | The last letter of an old order number is the sum of its digits times 3, modulo 26, counted from A. | Worked out from samples that are gone in session 2 |
| refund-credit | Refunds more than 30 days after the sale are paid as store credit, with 12% on top. | Told |
| slow-sensor | Sensor S-14's clock runs 95 minutes behind. The others agree with the gateway. | Found in logs that are gone in session 2 |

Both sides use one image: the newest Claude Code and Codex, the same model and the same prompts. The side with Claude-Mem has it installed on top by its own installer. Claude Code and Codex keep the memory they have themselves, on both sides, so the comparison is with how people work today. Transcripts and temporary files of session 1 are removed, on both sides, so nobody can stumble on them.

One thing is different from a person's computer. A session without a person ends right after the last word, and Claude Code then drops the hooks that still run in the background, so the end of session 1 would never be remembered. A person's session stays open. In the image, Claude Code waits for Claude-Mem's hooks instead.

## What a run does

- It builds two Docker images, then runs every task three times for each harness, with and without: 72 boxes, four at a time.
- Every model request leaves a box through a small server on your computer. That server holds the key, so the key never enters a box. It puts in the model you chose, counts what the agent and the memory writer spend apart, and limits every request to 16,000 tokens of answer and no paid web tools.
- Before a request leaves, the most it can cost is written down. If that could pass `--max-usd`, it isn't sent. When the bill comes, the amount is corrected. So a run that breaks off can be counted too high, never too low.
- `--max-usd` covers all runs in the same results folder together.
- Running the same command again runs only what is missing. A box that finished is never paid for twice; one that broke halfway runs again.
- A box that broke for another reason than the agent (an install, the model provider, the spending limit) is listed under "didn't count", with the reason.

The first real run should be one task, to see what it costs:

```sh
npm run eval:harness -- --max-usd 5 --tries 1 --tasks slow-sensor
npm run eval:harness -- --max-usd 5     # goes on from there
```

A results folder belongs to one model, one version of Claude Code, Codex and Claude-Mem, and the two images built for it. "The newest" is looked up once, when the folder is made. For a new comparison, use another `--out`.

## Options

| Option | What it does |
| --- | --- |
| `--check` | A stand-in model does session 1 right, and in session 2 knows only what the request holds. Without Claude-Mem every task has to fail, with it every task has to pass |
| `--harness codex` | Only that one. The other is `claude-code` |
| `--tasks a,b` | Only these |
| `--tries 5` | How often every task runs. Default 3 |
| `--model <id>` | Any OpenRouter model. Default: the newest DeepSeek Flash at its cheapest provider |
| `--claude-mem <version>` | An npm version, or a `.tgz` made with `npm pack`, to test a change before it is released |
| `--at-once 2` | Boxes at the same time. Default 4 |
| `--out <folder>` | Where the results go. Default `runs/latest` |

## Reading the result

"Session 2 right" is the number that matters. "Session 1 right" shows whether the agent got the fact in the first place: a miss there is the agent's, not the memory's. With 18 runs a side, a difference of two or three is chance; look at which tasks moved.

## Adding a task

Make a folder in `tasks/` like the others: `task.toml` with both prompts, `session1/` and `session2/` with the files each session starts from, a check for each session, `solve1.sh` and `solve2.sh` that do it right, and `guess2.sh`, the wrong answer that follows from the files. `needs` lists the words that carry the fact. The tests check that the right answers pass, that the guess fails, and that session 2's files and prompt don't give the fact away.
