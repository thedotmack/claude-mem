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

The first run downloads model weights into `scripts/eval/.cache/models/` and computes the embeddings. The runner reuses vectors from `.cache/` keyed by model, role, and input texts. It prints a Markdown table and writes the aggregates and per-query scores to `scripts/eval/results/<dataset>-<pair>-<arm>.json`. Both directories are git-ignored.

## Run the multilingual comparison

Each `fused` run scores all four document unit and precision combinations for one model, against the baseline on the same labeled queries. The JSON includes per-query metrics, the paired nDCG@10 difference and its 95% percentile interval (2,000 query resamples, seed 1), and the model's RSS and corpus embedding time. A `null` embedding time means the passage vectors came from the cache.

```sh
for model in multilingual-e5-small granite-embedding-97m-multilingual-r2; do
  for pair in en-en ja-en zh-en zh-zh ja-ja; do
    CLAUDE_MEM_DATA_DIR=$(mktemp -d) bun scripts/eval/search-fusion-eval.ts --dataset memsearch --pair "$pair" --arm fused --model "$model"
  done
  CLAUDE_MEM_DATA_DIR=$(mktemp -d) bun scripts/eval/search-fusion-eval.ts --dataset locomo --pair en-en --arm fused --model "$model"
done
```

The reference arms share the baseline's SQLite keyword leg, candidate counts, and RRF. Per-document inputs join the title, subtitle, narrative, and facts in that order with newlines. The model tokenizer splits the resulting text into at most four consecutive chunks, counting the passage prefix and special tokens toward the model's 512-token cap. Per-field inputs follow ChromaSync's narrative, raw text, and individual fact fragments. The joined title and subtitle are the fallback when those fragments are absent. The current fixtures supply titles and narratives. Each observation ranks by its highest chunk or fragment score before applying the vector candidate limit.

Both precisions use the same `LocalEmbedder` fp32 model output. The int8 arm rounds each document vector using its own symmetric `max(abs(v)) / 127` scale. It multiplies the dot product with the fp32 query by that scale. E5 uses `query: ` and `passage: `. Granite uses unprefixed text. Use `--arm vector-only --model <model> --unit document|field --precision fp32|int8` to score the same vector ranking by itself.

## Baseline results (2026-12-06)

| Dataset | Pair | Arm | Documents | Queries | nDCG@10 | Recall@10 | MRR@10 |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| memsearch | en-en | baseline | 955 | 600 | 0.655 | 0.813 | 0.622 |
| memsearch | ja-en | baseline | 955 | 600 | 0.151 | 0.256 | 0.127 |
| memsearch | zh-en | baseline | 955 | 600 | 0.150 | 0.251 | 0.127 |
| memsearch | zh-zh | baseline | 955 | 600 | 0.149 | 0.241 | 0.126 |
| memsearch | ja-ja | baseline | 200 | 115 | 0.216 | 0.348 | 0.176 |
| locomo | en-en | baseline | 5,882 | 1,535 | 0.399 | 0.557 | 0.373 |

## Multilingual results (2026-12-06)

**Choose `granite-embedding-97m-multilingual-r2` with per-document fp32 vectors and keyword fusion.** All eight fused arms met the acceptance rule on each required pair. Memsearch and LOCOMO en-en each had to score at least the baseline minus 0.01 nDCG@10. Memsearch ja-en and zh-en each had to gain at least 0.15, with a strictly positive 95% CI lower bound. The ja-ja and zh-zh results had no acceptance threshold.

Among passing arms, the smaller of the ja-en and zh-en gains determined the ranking, with lower Memsearch en-en process RSS as the tiebreaker. Granite document fp32 gained 0.3248 on ja-en and 0.3911 on zh-en. Its smaller gain was 0.3248. The best E5 configuration by this rule was field int8, with a smaller gain of 0.2552. Granite document fp32 also improved both English pairs, by 0.0378 on Memsearch and 0.0541 on LOCOMO.

E5 is `multilingual-e5-small`. Granite is `granite-embedding-97m-multilingual-r2`. The 95% intervals are for each arm's paired nDCG@10 difference from the baseline on that pair. The ja-ja fixtures translate the queries and narratives and retain the original English headings.

For Granite document fp32, adding the keyword leg raised nDCG@10 from 0.6049 to 0.6930 on Memsearch en-en and from 0.4021 to 0.4530 on LOCOMO en-en. All per-query metrics were identical with and without the keyword leg on the four Memsearch pairs with Chinese or Japanese queries.

### Memsearch en-en (955 documents, 600 queries)

| Arm | nDCG@10 | Recall@10 | MRR@10 | Δ nDCG | 95% CI |
| --- | ---: | ---: | ---: | ---: | --- |
| Baseline | 0.6553 | 0.8130 | 0.6221 | — | — |
| E5 document fp32 | 0.6850 | 0.8467 | 0.6458 | +0.0297 | [+0.0124, +0.0487] |
| E5 document int8 | 0.6874 | 0.8506 | 0.6475 | +0.0321 | [+0.0146, +0.0513] |
| E5 field fp32 | 0.6870 | 0.8506 | 0.6475 | +0.0317 | [+0.0143, +0.0514] |
| E5 field int8 | 0.6862 | 0.8473 | 0.6475 | +0.0310 | [+0.0136, +0.0503] |
| Granite document fp32 | 0.6930 | 0.8647 | 0.6530 | +0.0378 | [+0.0194, +0.0555] |
| Granite document int8 | 0.6913 | 0.8619 | 0.6507 | +0.0360 | [+0.0180, +0.0539] |
| Granite field fp32 | 0.6923 | 0.8589 | 0.6530 | +0.0370 | [+0.0185, +0.0551] |
| Granite field int8 | 0.6899 | 0.8566 | 0.6508 | +0.0347 | [+0.0163, +0.0526] |
| Granite document fp32, vector only | 0.6049 | 0.7846 | 0.5612 | -0.0504 | [-0.0772, -0.0259] |

### Memsearch ja-en (955 documents, 600 queries)

| Arm | nDCG@10 | Recall@10 | MRR@10 | Δ nDCG | 95% CI |
| --- | ---: | ---: | ---: | ---: | --- |
| Baseline | 0.1512 | 0.2555 | 0.1269 | — | — |
| E5 document fp32 | 0.4798 | 0.6700 | 0.4357 | +0.3287 | [+0.2986, +0.3608] |
| E5 document int8 | 0.4799 | 0.6714 | 0.4355 | +0.3288 | [+0.2997, +0.3605] |
| E5 field fp32 | 0.4909 | 0.6865 | 0.4455 | +0.3398 | [+0.3102, +0.3710] |
| E5 field int8 | 0.4933 | 0.6874 | 0.4486 | +0.3421 | [+0.3123, +0.3731] |
| Granite document fp32 | 0.4760 | 0.6685 | 0.4247 | +0.3248 | [+0.2941, +0.3573] |
| Granite document int8 | 0.4727 | 0.6655 | 0.4219 | +0.3216 | [+0.2908, +0.3535] |
| Granite field fp32 | 0.4708 | 0.6616 | 0.4196 | +0.3196 | [+0.2894, +0.3513] |
| Granite field int8 | 0.4683 | 0.6621 | 0.4172 | +0.3172 | [+0.2874, +0.3483] |
| Granite document fp32, vector only | 0.4760 | 0.6685 | 0.4247 | +0.3248 | [+0.2941, +0.3573] |

### Memsearch zh-en (955 documents, 600 queries)

| Arm | nDCG@10 | Recall@10 | MRR@10 | Δ nDCG | 95% CI |
| --- | ---: | ---: | ---: | ---: | --- |
| Baseline | 0.1501 | 0.2510 | 0.1268 | — | — |
| E5 document fp32 | 0.3617 | 0.5777 | 0.3055 | +0.2115 | [+0.1853, +0.2391] |
| E5 document int8 | 0.3622 | 0.5777 | 0.3068 | +0.2120 | [+0.1857, +0.2395] |
| E5 field fp32 | 0.4038 | 0.6010 | 0.3534 | +0.2537 | [+0.2264, +0.2826] |
| E5 field int8 | 0.4053 | 0.6077 | 0.3537 | +0.2552 | [+0.2272, +0.2843] |
| Granite document fp32 | 0.5412 | 0.7265 | 0.4952 | +0.3911 | [+0.3599, +0.4233] |
| Granite document int8 | 0.5392 | 0.7254 | 0.4934 | +0.3891 | [+0.3580, +0.4208] |
| Granite field fp32 | 0.5405 | 0.7270 | 0.4952 | +0.3903 | [+0.3588, +0.4217] |
| Granite field int8 | 0.5342 | 0.7232 | 0.4869 | +0.3841 | [+0.3522, +0.4145] |
| Granite document fp32, vector only | 0.5412 | 0.7265 | 0.4952 | +0.3911 | [+0.3599, +0.4233] |

### Memsearch zh-zh (955 documents, 600 queries)

| Arm | nDCG@10 | Recall@10 | MRR@10 | Δ nDCG | 95% CI |
| --- | ---: | ---: | ---: | ---: | --- |
| Baseline | 0.1488 | 0.2406 | 0.1257 | — | — |
| E5 document fp32 | 0.5513 | 0.7030 | 0.5217 | +0.4025 | [+0.3710, +0.4347] |
| E5 document int8 | 0.5524 | 0.7047 | 0.5226 | +0.4036 | [+0.3713, +0.4361] |
| E5 field fp32 | 0.5543 | 0.7081 | 0.5246 | +0.4055 | [+0.3725, +0.4375] |
| E5 field int8 | 0.5563 | 0.7062 | 0.5277 | +0.4075 | [+0.3753, +0.4391] |
| Granite document fp32 | 0.6229 | 0.7936 | 0.5889 | +0.4741 | [+0.4439, +0.5058] |
| Granite document int8 | 0.6229 | 0.7920 | 0.5883 | +0.4741 | [+0.4433, +0.5062] |
| Granite field fp32 | 0.6216 | 0.7859 | 0.5891 | +0.4728 | [+0.4415, +0.5042] |
| Granite field int8 | 0.6192 | 0.7869 | 0.5862 | +0.4704 | [+0.4401, +0.5014] |
| Granite document fp32, vector only | 0.6229 | 0.7936 | 0.5889 | +0.4741 | [+0.4439, +0.5058] |

### Memsearch ja-ja (200 documents, 115 queries)

| Arm | nDCG@10 | Recall@10 | MRR@10 | Δ nDCG | 95% CI |
| --- | ---: | ---: | ---: | ---: | --- |
| Baseline | 0.2157 | 0.3478 | 0.1765 | — | — |
| E5 document fp32 | 0.6890 | 0.8609 | 0.6346 | +0.4733 | [+0.3948, +0.5504] |
| E5 document int8 | 0.6958 | 0.8696 | 0.6412 | +0.4801 | [+0.4029, +0.5584] |
| E5 field fp32 | 0.7153 | 0.8696 | 0.6666 | +0.4996 | [+0.4226, +0.5747] |
| E5 field int8 | 0.7127 | 0.8696 | 0.6635 | +0.4970 | [+0.4198, +0.5731] |
| Granite document fp32 | 0.7200 | 0.8870 | 0.6672 | +0.5043 | [+0.4201, +0.5824] |
| Granite document int8 | 0.7079 | 0.8870 | 0.6504 | +0.4922 | [+0.4093, +0.5695] |
| Granite field fp32 | 0.7183 | 0.8783 | 0.6673 | +0.5026 | [+0.4200, +0.5818] |
| Granite field int8 | 0.7121 | 0.8696 | 0.6616 | +0.4964 | [+0.4128, +0.5747] |
| Granite document fp32, vector only | 0.7200 | 0.8870 | 0.6672 | +0.5043 | [+0.4201, +0.5824] |

### LOCOMO en-en (5,882 documents, 1,535 queries)

| Arm | nDCG@10 | Recall@10 | MRR@10 | Δ nDCG | 95% CI |
| --- | ---: | ---: | ---: | ---: | --- |
| Baseline | 0.3989 | 0.5569 | 0.3730 | — | — |
| E5 document fp32 | 0.4908 | 0.6264 | 0.4747 | +0.0918 | [+0.0790, +0.1044] |
| E5 document int8 | 0.4900 | 0.6248 | 0.4738 | +0.0911 | [+0.0783, +0.1038] |
| E5 field fp32 | 0.4740 | 0.6156 | 0.4542 | +0.0750 | [+0.0616, +0.0884] |
| E5 field int8 | 0.4730 | 0.6150 | 0.4532 | +0.0741 | [+0.0608, +0.0875] |
| Granite document fp32 | 0.4530 | 0.5978 | 0.4300 | +0.0541 | [+0.0411, +0.0665] |
| Granite document int8 | 0.4528 | 0.5984 | 0.4297 | +0.0539 | [+0.0411, +0.0664] |
| Granite field fp32 | 0.4360 | 0.5811 | 0.4117 | +0.0370 | [+0.0243, +0.0494] |
| Granite field int8 | 0.4362 | 0.5799 | 0.4127 | +0.0372 | [+0.0248, +0.0500] |
| Granite document fp32, vector only | 0.4021 | 0.5514 | 0.3779 | +0.0032 | [-0.0131, +0.0196] |

### Embedding time and memory

The runs used an Apple M1 Max with 32 GiB of memory, Bun 1.4.5, and Transformers.js 4.3.2. Parentheses show the number of passage inputs. Corpus wall time covers passage embedding with weights already loaded and no cached vectors for that input set. It excludes document chunking, query embedding, int8 quantization, and vector cache I/O. The three Memsearch pairs with an English corpus share its embeddings, so the table counts that corpus once. Both precisions share the same passage inference.

RSS is `process.memoryUsage().rss` in a fresh process immediately after the model warmed, before embedding any documents or queries. The Memsearch en-en runs use the same data for the direct RSS comparison.

| Corpus | E5 document | E5 field | Granite document | Granite field |
| --- | ---: | ---: | ---: | ---: |
| Memsearch English | 42.8 s (957) | 42.4 s (955) | 47.2 s (955) | 44.6 s (955) |
| Memsearch Chinese | 39.6 s (956) | 40.8 s (955) | 47.5 s (955) | 47.7 s (955) |
| Memsearch Japanese | 9.4 s (201) | 8.8 s (200) | 12.1 s (201) | 11.8 s (200) |
| LOCOMO English | 57.4 s (5,882) | 48.5 s (5,882) | 72.8 s (5,882) | 55.9 s (5,882) |
| Total wall time | 149.3 s | 140.5 s | 179.6 s | 160.1 s |

| Model | Process RSS (Memsearch en-en) | RSS range across the six fresh processes |
| --- | ---: | ---: |
| multilingual-e5-small | 1471.7 MiB | 1463.6–1471.7 MiB |
| granite-embedding-97m-multilingual-r2 | 1291.8 MiB | 1291.8–1317.2 MiB |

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
