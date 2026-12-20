# Longitudinal benchmark · 100 Claude Code sessions

**Finding.** On 50 paired code-navigation questions, the indexed arm used 28.3% fewer total tokens. Its final file and symbol score was 49/50 versus 50/50 for control. File ranking improved as evidence accumulated. Token savings did not increase steadily.

## Results

| Measurement | Control | With learned context |
|---|---:|---:|
| Sessions | 50 | 50 |
| Named expected file | 50 | 50 |
| Named expected file and function | 50 | 49 |
| Read the target with Read | 30 | 37 |
| Tool calls | 139 | 95 |
| Total provider tokens | 1,453,503 | 1,042,822 |
| Median tokens per session | 28,110.5 | 20,332.5 |
| Cache reads | 1,161,108 | 835,794 |
| Cache creation | 260,692 | 181,933 |
| Uncached input | 334 | 268 |
| Output | 31,369 | 24,827 |
| Tokens excluding cache reads | 292,395 | 207,028 |
| CLI estimated USD | 0.07947 | 0.05718 |

The context arm used fewer tokens in 39 of 50 pairs and made 31.7% fewer tool calls. Excluding cache reads, the reduction was 29.2%. Cache reads count repeated context, and usage categories are priced differently. The CLI estimate is not an invoice.

## What changed over time

Each row has ten new questions, each asked in two fresh sessions. Ranking scores refer to the first file suggested by the retriever, before Claude used any tools.

| Sessions | Prior sessions with evidence | Frozen top 1 | Learned top 1 | Control tokens | Indexed tokens | Reduction |
|---|---:|---:|---:|---:|---:|---:|
| 1–20 | 0 | 8/10 | 8/10 | 291,955 | 183,566 | 37.1% |
| 21–40 | 7 | 6/10 | 7/10 | 263,416 | 192,189 | 27.0% |
| 41–60 | 14 | 7/10 | 9/10 | 346,201 | 232,048 | 33.0% |
| 61–80 | 21 | 7/10 | 10/10 | 273,124 | 228,640 | 16.3% |
| 81–100 | 29 | 5/10 | 9/10 | 278,807 | 206,379 | 26.0% |
| Overall | | 33/50 | 43/50 | 1,453,503 | 1,042,822 | 28.3% |

The learned retriever placed the target in its first three results on 47/50 queries versus 43/50 for the frozen replay. A total of 37 indexed sessions produced read-and-cited evidence. Only the first 29 could help subsequent rounds. A round-two miss illustrates a limitation. The indexed answer identified the correct JSON file but named the caller, parseJsonc, instead of the requested helper stripJsonComments.

## Method and limits

The test used Claude Haiku 5.5, a fixed snapshot of the public Claude-Mem source at 96c43262f, and the [question set](questions.json). Ten components each received five distinct questions. The questions are hand-written, repeat module terminology and often closely describe symbol names. A correct score requires the expected path and exact symbol to appear in the answer. The short explanations were not independently graded.

The pilot sampled fresh session IDs until the salted assignment gave one of each arm per prompt. The harness shuffled the twenty sessions within each round and allowed four concurrent clients. Both arms had Grep, Glob and Read. No private project, previous personal memory, installed plugin or MCP server was supplied. Control withheld repository hints. The indexed arm received up to three relative file and declaration hints via UserPromptSubmit. All 100 assignments, actual hook deliveries and provider usage totals were checked against persisted transcripts. No tools were denied.

Only after the entire round finished did the index learn associations from the question and files actually read and cited by the indexed assistant. The answer key was reserved for scoring. A read and citation are evidence of use, not proof of correctness. The learning step excluded the common instruction suffix. The separate frozen comparison reranked every query without learned associations. It did not run a third model arm. Therefore the ranking difference isolates the added evidence, while the observed token difference covers the whole context intervention. The very first round already saved tokens. Nothing in this test establishes increasing savings with tenure.

This workload measures code navigation on a stable repository. It does not measure design reasoning, repair success, changing dependencies or the economics of an entire developer workload. Earlier results from other task mixes should be evaluated separately. The checkpoint is every 20 sessions, with 50 treated sessions total.

## Reproduction

Run from the checkout root with the lab Python environment, Bun, a signed-in Claude Code CLI supporting restricted mode and normal transcript persistence. The final run command launches 100 live model sessions and consumes account usage. The per-session CLI cap is USD 0.18. Keep model answers and identifiers private. The report needs the same trial configuration and local transcripts, so run it before disabling. The fixture must be separate from the pilot and must contain only the public source.

```sh
base="$(mktemp -d)"
base="$(cd "$base" && pwd -P)"
export CMEM_REPO_HOME="$base/ri"
mkdir "$base/code"
git archive 96c43262febd84b5379f1b6761e6010d39b58cdd src | tar -x -C "$base/code"
git init -q "$base/code"
git -C "$base/code" add src
lab/repo/run deepwiki enable "$base/code" --recall --trial --learn --no-watch
lab/repo/run deepwiki status
# Wait for ready. Use your local workload coordinator if present.
.venv/bin/python lab/repo/longitudinal.py --run-100
.venv/bin/python lab/repo/long_report.py
lab/repo/run deepwiki disable
```

The run is resumable from completed local jobs. Use a fresh directory for independent replications.
