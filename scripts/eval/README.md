# Search ranking eval

`search-fusion-eval.ts` measures the worker's observation search on public datasets. It runs locally and uses an in-memory SQLite database.

## Run the baseline

Run the baseline from the repository root.

```sh
for pair in en-en ja-en zh-en zh-zh ja-ja; do
  CLAUDE_MEM_DATA_DIR=$(mktemp -d) bun scripts/eval/search-fusion-eval.ts --dataset memsearch --pair "$pair" --arm baseline
done
CLAUDE_MEM_DATA_DIR=$(mktemp -d) bun scripts/eval/search-fusion-eval.ts --dataset locomo --pair en-en --arm baseline
```

- [Memsearch](https://huggingface.co/datasets/zc277584121/memsearch-memory-retrieval) (MIT) has 955 developer-memory chunks and 2,172 queries per language. The runner downloads the pinned English and Chinese data to `scripts/eval/.cache/` as needed. All chunks share one search scope. The five pairs start with the same seeded 600 English query IDs. The Japanese corpus contains 200 translated chunks, so `ja-ja` scores the 115 sampled queries whose entire evidence set is in that corpus. See the [Japanese fixtures](fixtures/README.md) for the sampling and translation details.
- [LOCOMO](https://github.com/snap-research/locomo) uses one project per conversation, one observation per turn, and questions from categories 1–4. The runner can read `locomo10.json` from a folder argument or download it to `.cache/`. Its [download URL](https://raw.githubusercontent.com/snap-research/locomo/main/data/locomo10.json) points to the upstream JSON.
- `--dataset prs --arm baseline <folder>` uses the merged-PR identifier benchmark described below. `prs` and `locomo` support `en-en` only.

The baseline uses the real `SessionSearch.searchObservations` keyword ranking (FTS5 unicode61 AND, with the current CJK substring fallback). `LocalEmbedder` with all-MiniLM-L6-v2 scores the observation fragments the way Chroma indexes them. In these datasets the fragment is the narrative, or the title for a title-only observation. Normalized dot-product scores give the same ordering as L2 distance. The runner fuses the top 100 from each leg using the product's `fuseByReciprocalRank` with `RRF_K = 60` and no recency window.

The first run downloads the model and computes the embeddings. The runner reuses vectors from `.cache/` keyed by model, role, and input texts. It prints a Markdown table and writes the aggregates and per-query scores to `scripts/eval/results/<dataset>-<pair>-<arm>.json`. Both directories are git-ignored.

Each arm prepares against the same seeded `EvalContext` and returns a ranker that accepts a query and yields ordered SQLite observation IDs. Register a new arm in the runner's `arms` object. For a paired comparison, align the per-query scores by `queryId` within the same dataset and pair, then pass candidate and baseline scores to `pairedBootstrapCI` in that order for the 95% interval of the difference.

## Baseline results (2026-12-06)

| Dataset | Pair | Arm | Documents | Queries | nDCG@10 | Recall@10 | MRR@10 |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| memsearch | en-en | baseline | 955 | 600 | 0.655 | 0.813 | 0.622 |
| memsearch | ja-en | baseline | 955 | 600 | 0.151 | 0.256 | 0.127 |
| memsearch | zh-en | baseline | 955 | 600 | 0.150 | 0.251 | 0.127 |
| memsearch | zh-zh | baseline | 955 | 600 | 0.149 | 0.241 | 0.126 |
| memsearch | ja-ja | baseline | 200 | 115 | 0.216 | 0.348 | 0.176 |
| locomo | en-en | baseline | 5,882 | 1,535 | 0.399 | 0.557 | 0.373 |

## Recency comparison

- **Keyword leg:** the real `SessionSearch.searchObservations` over FTS5, read to `KEYWORD_LEG_CANDIDATES` rows, with no date window.
- **Vector leg:** `LocalEmbedder` with all-MiniLM-L6-v2. Its vectors match Chroma's default embedding. Each observation is embedded the way `ChromaSync` indexes it, and ranks by its nearest document.
- **Dates:** each observation keeps its real date: the LOCOMO session date, or the merge date of the pull request. "Now" is the newest observation of the query's project. Results are also grouped by the age of a question's evidence.
- **keyword:** the keyword leg alone.
- **vector 90d:** `fuseByReciprocalRank` with `RRF_K`. The vector leg drops rows older than the default 90-day window the way `ChromaSearchStrategy` does: it widens 100..1600 candidates until a page of 20 rows survives. This is a typed search after #6539.
- **no window:** the same fusion, with the vector leg's first 100 rows of any age. This reproduces the hybrid search baseline used in this evaluation.
- **decay:** "no window", with each fused score multiplied by age^-0.5 in days, the ACT-R decay of `src/services/reinforcement/rank.ts`.
- **recency list:** "no window", plus a third ranked list: the fused rows, newest first.
- **rrf k=5:** "no window" with a smaller k, for comparison.

### Input files

Put both files in one folder:

- `locomo10.json` from https://github.com/snap-research/locomo (`data/locomo10.json`). Each dialogue turn becomes one observation, and each conversation is one project. The questions of categories 1 to 4 are the queries, and their evidence turns are the relevant rows.
- `prs.json`, the merged pull requests of this repository:

  ```
  gh pr list -R thedotmack/claude-mem --state merged --limit 3000 --json number,title,body,mergedAt > prs.json
  ```

  Each pull request becomes one observation. A query is a code identifier in backticks that at most five pull requests contain, and those pull requests are the relevant rows. 600 identifiers are sampled with a fixed seed.

### Run the recency comparison

```
CLAUDE_MEM_DATA_DIR=$(mktemp -d) bun scripts/eval/search-fusion-eval.ts prs <folder>
CLAUDE_MEM_DATA_DIR=$(mktemp -d) bun scripts/eval/search-fusion-eval.ts locomo <folder>
```

These commands run all the historical recency policies on the supplied data. They share the embedding cache in `scripts/eval/.cache/`.

## Results (2026-12-04): recency window on the vector leg

R@10 / nDCG@10, real dates:

| Ranking | LOCOMO, all (1,535) | LOCOMO, evidence older than 90 days (674) | LOCOMO, evidence within 90 days (667) | LOCOMO, mixed (194) | Identifiers, all (600) | Identifiers, evidence older than 90 days (66) |
| --- | --- | --- | --- | --- | --- | --- |
| keyword | 0.569 / 0.444 | 0.583 / 0.432 | 0.654 / 0.530 | 0.230 / 0.191 | 0.987 / 0.971 | 1.000 / 0.971 |
| vector 90d | 0.326 / 0.246 | 0.024 / 0.008 | 0.678 / 0.514 | 0.170 / 0.151 | 0.986 / 0.873 | 0.985 / 0.608 |
| no window | 0.557 / 0.399 | 0.557 / 0.393 | 0.635 / 0.455 | 0.287 / 0.226 | 0.985 / 0.912 | 0.992 / 0.823 |
| decay | 0.143 / 0.074 | 0.001 / 0.000 | 0.304 / 0.156 | 0.079 / 0.049 | 0.596 / 0.342 | 0.023 / 0.008 |
| recency list | 0.518 / 0.318 | 0.464 / 0.233 | 0.650 / 0.445 | 0.254 / 0.177 | 0.818 / 0.732 | 0.485 / 0.468 |
| rrf k=5 | 0.615 / 0.441 | 0.623 / 0.436 | 0.701 / 0.510 | 0.289 / 0.222 | 0.985 / 0.906 | 0.992 / 0.819 |

- The window on the vector leg also hides old keyword matches. A recent row that both legs rank scores twice, so such rows fill the page. For the 674 LOCOMO questions with only old evidence, the keyword leg's top 10 held evidence for 422 of them. The "vector 90d" top 10 held it for 17.
- Questions whose evidence is all recent lose a little without the window (LOCOMO R@10 0.678 to 0.635), because old rows compete for the page.
- Both decay rankings are worse than "no window" in every group.

## Results (2026-11-30): fusion (#6539)

These numbers came from fake dates (every observation one second apart) and no window. Commit 72637708 reproduces them.

R@10 / nDCG@10:

| Ranking | Identifier lookups (600 queries, 2,543 documents) | LOCOMO questions (1,535 queries, 5,882 documents) |
| --- | --- | --- |
| before | 0.310 / 0.219 | 0.451 / 0.308 |
| keyword | 0.987 / 0.971 | 0.569 / 0.444 |
| after (k=60) | 0.985 / 0.912 | 0.557 / 0.399 |
| rrf k=5 | 0.985 / 0.906 | 0.615 / 0.441 |

The keyword leg took 0.17 ms (identifiers) and 5.9 ms (LOCOMO) per query at p50.

## Limits

- Identifier lookups favor the keyword leg by construction. LOCOMO questions are closer to what the vector leg is for.
- A LOCOMO observation's title holds the speaker and the session date, and FTS5 indexes the title. The vector leg embeds only the turn.
- Keyword-only ranking scores well here. It finds nothing for a question that shares no term with the note, or for a question in Chinese, Japanese or Korean (see rich-murphey/claude-mem-search-eval). The vector leg is for those queries.
