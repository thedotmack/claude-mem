# Prompt replay and token accounting

This pilot used recorded Claude-Mem prompts and later file edits. Its strongest result was **one additional top-five hit in 28 requests** with a pre-existing target. It did not establish lower total session token usage.

## Retrieval

The local run found 117 distinct 25–500 character prompts with a single matched checkout and recorded modified files. Of those, 94 had a reconstructable Git ancestor before the request. They came from 16 sessions across 17 checkouts. Only 28 requests from 11 sessions had at least one target in the earlier tracked snapshot.

| Cohort | Prompts | SessionSearch top 5 | Workspace top 5 | Either list, up to 10 |
|---|---:|---:|---:|---:|
| All reconstructed turns | 94 | 4 | 5 | 7 |
| At least one pre-existing target | 28 | 4 | 5 | 7 |
| Pre-existing target and correct routing | 11 | 3 | 5 | 6 |

On the 28 eligible turns, top-five file recall rose from 14.3% to 17.9%. Top-one recall was 2/28 in both arms. The union had more space and reached 7/28. The last row selects on successful routing and overstates performance across the full workload.

The replay used project-scoped SessionSearch with a pre-prompt cutoff and mapped returned observations to files in the target checkout. The baseline therefore benefits from knowing the target checkout. The new arm simulated memory ranking, the latest edit observation before each prompt and opt-in following from the recorded working directory. It ranked files only in the selected checkout. No target label was used to choose the workspace route. The later modification supplied the label and determined which checkout to reconstruct for scoring.

Of 94 prompts, the route matched the checkout on 44, chose a different checkout on 13 and abstained on 37. All 13 wrong selections lacked a reconstructable earlier revision there, so they count as misses with no simulated text. A live checkout could incur additional cost. Only one reconstructed request directly matched an indexed checkout by working directory without parent routing. Treat the result as an evaluation of optional following, not a forecast for the default mode.

## Tokens

| Measure | Tokens |
|---|---:|
| Detailed location records with repeated directory and symbol names | 4,280 |
| Grouped relative paths with line numbers | 2,917 |
| SessionSearch paths only, up to five | 710 |
| Workspace paths only, up to five | 1,792 |

Grouping locations reduced the replayed location payload by 31.8%. The hook preserves existing context and added 2,917 estimated tokens across 42 nonempty responses. That is 69.5 tokens per nonempty response or 31.0 per reconstructed turn. These are o200k_base estimates, excluding framing. The paths-only comparison favors SessionSearch.

Top-level Claude transcripts matched 78 prompt windows from seven sessions. The script reports uncached input, output, cache creation and cache reads separately. Cache reads count repeated context. These categories have different costs. The replay would add an estimated 2,893 location tokens in those windows. It cannot determine whether any tool calls would disappear. The historical totals are pre-treatment observations, **not a paired model run**.

The interval starts at the recorded prompt and ends at the next recorded prompt or 30 minutes. Missing prompts can include unrelated work. Recorded edits can omit changes or include incidental files. Current Git ancestry, renamed files, timestamps, missing checkouts, uncommitted files and project identity changes all limit reconstruction. The sample is small and clustered by session. This measures retrieval of file locations, not correctness of generated code.

## Reproduction

Use the [lab setup and measurement guide](README.md#measuring-recall-and-cost). The corpus stays on the user's machine. The prospective session holdout is separate and requires explicit enrollment. Keep it off for sensitive work. Measure comparable completed tasks before making a savings claim.
