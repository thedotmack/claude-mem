Two kinds of evals live here. The retrieval eval below asks whether Claude-Mem finds the right memories, and is free. [The harness eval](harness/README.md) asks whether Claude Code and Codex do better work with Claude-Mem than without it.

# Retrieval eval: did the right memories come back?

```sh
npm run eval:retrieval -- --quick   # keywords only, no downloads, a few seconds. CI runs this
npm run eval:retrieval              # search by meaning and keywords, as people have it
```

It scores search, timeline and top of mind on an invented ferry-booking project: 138 memories, session summaries and prompts over five weeks, with corrected decisions and near-duplicates, and a second project in similar words. Both commands are free and need no setup. The second downloads the local search model and its runtime once (about 210 MB, into `scripts/eval/.cache/`). Neither reads or writes your own memories or settings, and nothing is reported.

## What the lines mean

- **Search**: the right memory came first, and every right memory was in the top 5. Then the time of a typical call, and the tokens an agent has to read for the answer.
- **After a correction**: an old and a corrected version both exist. The corrected one should rank above.
- **Nothing to find**: no memory answers the search, so every row shown is noise. Not part of the other counts.
- **Timeline**: it is centred on the right memory, shows what led up to it and what followed (3 records each way, as the mem-search skill asks), and is in time order.
- **Search, then timeline**: after a search and the timeline around its first hit, the agent has been shown every labelled memory.
- **Top of mind, the list**: after marks, repeats, opens, corrections and switching off, each rule or tool is on the list or gone from it, and in the right place. A correction or age only moves an item down; only switching it off takes it off the list.
- **Top of mind, asking**: the question on every prompt. It needs a model, so it runs only with `--ask`. *Right rule shown*, *silent when nothing fits*, *wrong rule shown* (neither the labelled one nor one that is fine too) and *no usable answer* (late, refused or not JSON).
- **Other project**: rows of the second project in an answer about the first. Any is a failure.

The table below them adds MRR@10 and nDCG@10. "Not right" names every case that missed.

## Options

| Option | What it does |
| --- | --- |
| `--quick` | Keywords only |
| `--ask <model>` | Asks an OpenRouter model the top-of-mind question for 30 prompts. Repeat it to compare models. Needs `OPENROUTER_API_KEY`. No model is asked without it |
| `--max-usd 0.50` | The most a run may cost. The price is looked up and the maximum printed before the first question, and nothing is asked when it is above this |
| `--replay <file>` | Scores saved answers again, with no model call. With `--ask`, asks only prompts a model has never answered. A paid answer to an earlier version of the question (a changed rule, system text or answer cap) is replayed and named in the report, never asked again; to ask one again, drop it from the file |
| `--public` | Also runs the product arm below on memsearch en-en |
| `--json <file>` | Where the full result goes. Default `scripts/eval/results/`. A run with `--ask` gets a file of its own, with every raw answer in it: keep it, so the same test is never paid for twice |
| `--update-baseline` | Saves this run as the baseline of its mode |

## The baseline

`retrieval-baseline.json` holds the counts, and what each case got right, for each mode. A run names the cases that changed, both ways. It exits 1 when a count drops below the baseline or a row of the other project appears, and 2 when it could not run. Speed is shown and never fails a run, because machines differ. A mode that is `null` has not been saved yet.

When a change moves cases on purpose, run with `--update-baseline` and commit the file with it.

## Adding a case

1. Add memories to `fixtures/retrieval/memories.json`. `at` is days before the run and the time in UTC (`"-24 09:15"`), so ages never drift. Keep everything invented.
2. Add the case to `cases.json` (`right` lists the keys that answer it, `old` the versions it replaced) or `top-of-mind.json` (`fits` lists what applies, `also` what is fine to show too).
3. Write the label from what the memories say, before you run it. A case that Claude-Mem gets wrong stays in.
4. Run `--quick --update-baseline`, and the same without `--quick`.

# Search ranking eval

`search-fusion-eval.ts` measures the worker's observation search on public datasets. The baseline and reference arms use in-memory SQLite. The product arm uses the worker schema in a temporary SQLite file.

## Replay a fusion regression without a model

A net gain can hide lost matches (#7538). To isolate the effect of keyword votes,
save one project's observations and the **ordered document keys** from each semantic
search. Use the candidates before fusion, including any below the displayed page.
The replay runs in-memory SQLite keyword search and the worker's current relevance
fusion. It also scores full-weight reciprocal rank fusion against the same two
lists, without installing or running an encoder.

Save this example as `fixture.json`:

```json
{
  "docs": [
    {"key":"queue","title":"Bounded retries","narrative":"Use a timer","createdAt":1800000000000},
    {"key":"log","title":"Audit","narrative":"Log a receipt","createdAt":1800000000001}
  ],
  "queries": [
    {"key":"q1","group":"literal","text":"receipt missing entry","target":"log","semantic":["queue","log"]},
    {"key":"q2","group":"paraphrase","text":"receipt backoff policy","target":"queue","semantic":["queue","log"]}
  ]
}
```

```sh
CLAUDE_MEM_DATA_DIR=$(mktemp -d) bun scripts/eval/replay-fusion.ts fixture.json > report.json
```

Each query has one judged target. Use unique keys, a timestamp in milliseconds for
each document, and at most 100 distinct keys in each semantic list. An empty list
simulates no semantic hits. Preserve document order for ties. Documents may also
have a `subtitle` and a `facts` array.

`groups` counts hits at 1 and 3 by query group for each input leg, full-weight fusion
and current fusion. `gained` and `lost` list the query keys that crossed each cutoff
relative to full weight. Here the first hit changes from log to queue for both
queries, losing q1 and gaining q2. The overall hit count stays at one.

`cases` shows whether SQLite widened the match to any word, the target's rank in
each top-100 list (null if absent), and each policy's winner. Output contains keys
and group names, so use opaque IDs for sensitive data. This evaluates voting on a
fixed shortlist. Use the product arm to test embedding and candidate selection.

## Run the baseline

Run the baseline from the repository root.

```sh
for pair in en-en ja-en zh-en zh-zh ja-ja; do
  CLAUDE_MEM_DATA_DIR=$(mktemp -d) bun scripts/eval/search-fusion-eval.ts --dataset memsearch --pair "$pair" --arm baseline
done
CLAUDE_MEM_DATA_DIR=$(mktemp -d) bun scripts/eval/search-fusion-eval.ts --dataset locomo --pair en-en --arm baseline
```

- [Memsearch](https://huggingface.co/datasets/zc277584121/memsearch-memory-retrieval) (MIT) has 955 developer-memory chunks and 2,172 queries per language. The runner downloads the pinned English and Chinese data to `scripts/eval/.cache/` as needed. All chunks share one search scope. The five pairs start with the same seeded 600 English query IDs. The Japanese corpus contains 200 translated chunks, so `ja-ja` scores the 115 sampled queries whose entire evidence set is in that corpus. See the [Japanese fixtures](fixtures/README.md) for the sampling and translation details.
- [LOCOMO](https://github.com/snap-research/locomo) uses one project per conversation, one observation per turn, and questions from categories 1–4. A supplied folder must contain `locomo10.json`. Without a folder, the runner downloads the [pinned upstream JSON](https://raw.githubusercontent.com/snap-research/locomo/3eb6f2c585f5e1699204e3c3bdf7adc5c28cb376/data/locomo10.json) to a revision-specific cache and verifies its SHA-256. The output includes the input digest and, for the built-in dataset, its revision.
- `--dataset prs --arm baseline <folder>` uses the merged-PR identifier benchmark described below. `prs` and `locomo` support `en-en` only.

The baseline uses the real `SessionSearch.searchObservations` keyword ranking (FTS5 unicode61 AND, with the current CJK substring fallback). `LocalEmbedder` with all-MiniLM-L6-v2 scores the narrative, raw text, and individual facts as separate fragments. An observation with none of those fields uses its title and subtitle. Normalized dot-product scores give the same ordering as L2 distance. Like the old project-filtered Chroma query, the runner reads up to 2,000 matching fragments and keeps the first hit for each observation until it has 100 distinct rows. It fuses those rows with the top 100 keyword results using the product's `fuseByReciprocalRank` with `RRF_K = 60` and no recency window.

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

The reference arms share the baseline's SQLite keyword leg, candidate counts, and RRF. Per-document inputs join the title, subtitle, narrative, and facts in that order with newlines. The model tokenizer splits the resulting text into consecutive chunks, counting the passage prefix and special tokens toward the model's 512-token cap. Per-field inputs follow ChromaSync's narrative, raw text, and individual fact fragments. The joined title and subtitle are the fallback when those fragments are absent. The current fixtures supply titles and narratives. Each observation ranks by its highest chunk or fragment score before applying the vector candidate limit.

Both stored-vector precisions use the same `LocalEmbedder` float32 output. The int8 arm rounds each document vector using its own symmetric `max(abs(v)) / 127` scale. It multiplies the dot product with the fp32 query by that scale. E5 uses `query: ` and `passage: `. Granite uses unprefixed text. Weights default to fp32. Use `--dtype q8` to load quantized weights, and `--arm vector-only --model <model> --unit document|field --precision fp32|int8` to score the vector ranking on its own.

## Baseline results (2026-12-06)

The baseline and comparison scores reproduced after restoring Chroma's project-filtered candidate window. Each observation in the Memsearch and LOCOMO fixtures supplies one fragment, so deduplication leaves these ranks unchanged.

| Dataset | Pair | Arm | Documents | Queries | nDCG@10 | Recall@10 | MRR@10 |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| memsearch | en-en | baseline | 955 | 600 | 0.655 | 0.813 | 0.622 |
| memsearch | ja-en | baseline | 955 | 600 | 0.151 | 0.256 | 0.127 |
| memsearch | zh-en | baseline | 955 | 600 | 0.150 | 0.251 | 0.127 |
| memsearch | zh-zh | baseline | 955 | 600 | 0.149 | 0.241 | 0.126 |
| memsearch | ja-ja | baseline | 200 | 115 | 0.216 | 0.348 | 0.176 |
| locomo | en-en | baseline | 5,882 | 1,535 | 0.399 | 0.557 | 0.373 |

## Multilingual results (2026-12-06)

The initial comparison with fp32 weights favored `granite-embedding-97m-multilingual-r2` with per-document fp32 vectors and keyword fusion. All eight fused arms met the acceptance rule on each required pair. Memsearch and LOCOMO en-en each had to score at least the baseline minus 0.01 nDCG@10. Memsearch ja-en and zh-en each had to gain at least 0.15, with a strictly positive 95% CI lower bound. The ja-ja and zh-zh results had no acceptance threshold.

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

## Quantized weights and runtime memory (2026-12-06)

**Granite with q8 weights, per-document int8 vectors, keyword fusion, and one intra-op thread had the lowest median startup RSS among the passing arms.** The CPU arena and memory pattern use their defaults. This configuration added **590.2 MB** at load across three fresh processes, using the median. It exceeds the 371 MB budget by **219.2 MB**. Starting the measurement after importing Transformers.js gives 543.4 MB added, still 172.4 MB over budget. The lowest E5 median was 606.9 MB. Both Granite vector precisions passed and share the same model-load footprint. The recommendation uses int8 for smaller stored vectors.

One thread saved 3.2 MB versus the median for default Granite q8 and brought warm embedding throughput from 40.50 to 11.34 documents/s. Embedding a single query took 6.07 ms at p50 and 10.54 ms at p95 with one thread.

The runs used an Apple M1 Max with 32 GiB of RAM, macOS 27.2.1, Bun 1.4.5, Transformers.js 4.3.2, and ONNX Runtime Node 1.23.2 with the CPU execution provider. Transformers.js selects `model.onnx` for `fp32` and `model_quantized.onnx` for `q8`. The runs used the cached files from the [Granite](https://huggingface.co/onnx-community/granite-embedding-97m-multilingual-r2-ONNX/tree/main/onnx) and [E5](https://huggingface.co/Xenova/multilingual-e5-small/tree/main/onnx) repositories. [Transformers.js dtype guide](https://huggingface.co/docs/transformers.js/en/guides/dtypes).

| Model | Weights | ONNX file (MB) | SHA-256 |
| --- | --- | ---: | --- |
| Granite | fp32 | 390.0 | `68e592b160673d30250824c1116bc6ab33f70efb22b97c9e1d7ce1e69c1c9d70` |
| Granite | q8 | 97.9 | `704c1ebca5fbb7cd83ced41827658ac4c9990c64f7f2874d22b78044e5022e22` |
| E5 | fp32 | 470.3 | `4aa845c27760e06e9a686b9d8b5d440eae4b6612cd09e5b522b716d3941f77ff` |
| E5 | q8 | 118.3 | `f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193` |

### Resident memory

[`measure-embedding-runtime.ts`](measure-embedding-runtime.ts) runs standalone with the same seeded sample of 100 English Memsearch documents in every process. It embeds in batches of four and disposes each output tensor. It samples immediately before and after importing Transformers.js, immediately after loading the tokenizer and model, after the first 100 documents, and after awaiting `Pipeline.dispose()`. That method calls the model's `dispose()` and in turn ONNX Runtime's `InferenceSession.release()`. The probe uses the runtime's normal garbage collection. The last reading includes any memory the process and its allocators still retain after release.

On this version of Bun, `process.memoryUsage().rss` on macOS reports `phys_footprint`. The probe also reads `/bin/ps -o rss= -p <pid>` for its own PID, in KiB, to measure the resident set. The 1,291.8 MiB in the earlier comparison was the absolute Bun reading inside the ranking eval. The budget here is **371 MB (371,000,000 bytes)**. Added RSS includes importing Transformers.js and loading the tokenizer and model. The load-only column starts after the import. [Bun memory usage documentation](https://bun.sh/reference/bun/jsc/memoryUsage).

In the matrix, **off** passes `false` through `session_options` for `enableCpuMemArena` or `enableMemPattern`. A thread count of **1** passes `intraOpNumThreads: 1`. **Default** leaves that property unset. Each row uses a fresh process. [ONNX Runtime session options](https://onnxruntime.ai/docs/api/js/interfaces/InferenceSession.SessionOptions.html).

All memory values are in decimal MB. Bun Δ is the added physical footprint from before import to after load.

| Model | Weights | Arena | Pattern | Threads | Before import | After import | After load | After 100 docs | After dispose | Added RSS | Load-only RSS | Bun Δ |
| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Granite | fp32 | default | default | default | 36.6 | 82.9 | 1,422.8 | 1,237.0 | 1,236.8 | 1,386.2 | 1,339.9 | 1,344.7 |
| Granite | fp32 | default | default | 1 | 37.4 | 83.2 | 1,421.4 | 1,247.5 | 1,247.6 | 1,384.1 | 1,338.2 | 1,344.1 |
| Granite | fp32 | default | off | default | 37.2 | 83.0 | 1,421.9 | 1,037.2 | 1,036.9 | 1,384.8 | 1,338.9 | 1,344.4 |
| Granite | fp32 | default | off | 1 | 36.5 | 83.5 | 1,423.5 | 723.9 | 725.0 | 1,387.1 | 1,340.0 | 1,346.0 |
| Granite | fp32 | off | default | default | 37.3 | 83.5 | 1,426.0 | 1,100.0 | 1,099.7 | 1,388.8 | 1,342.5 | 1,346.0 |
| Granite | fp32 | off | default | 1 | 37.2 | 83.1 | 1,448.1 | 1,050.7 | 1,050.7 | 1,410.9 | 1,365.0 | 1,371.1 |
| Granite | fp32 | off | off | default | 37.0 | 84.1 | 1,423.5 | 1,057.1 | 1,056.8 | 1,386.4 | 1,339.3 | 1,346.6 |
| Granite | fp32 | off | off | 1 | 36.6 | 81.9 | 1,425.9 | 974.3 | 974.4 | 1,389.3 | 1,343.9 | 1,346.7 |
| Granite | q8 | default | default | default | 36.8 | 83.1 | 630.2 | 737.0 | 736.8 | 593.3 | 547.0 | 550.7 |
| Granite | q8 | default | default | 1 | 36.6 | 83.1 | 626.3 | 733.8 | 733.8 | 589.7 | 543.2 | 550.1 |
| Granite | q8 | default | off | default | 36.9 | 82.2 | 630.3 | 711.6 | 711.3 | 593.3 | 548.1 | 550.5 |
| Granite | q8 | default | off | 1 | 37.1 | 83.3 | 629.0 | 715.8 | 715.9 | 591.9 | 545.7 | 550.5 |
| Granite | q8 | off | default | default | 36.5 | 83.3 | 627.2 | 793.3 | 793.1 | 590.7 | 543.9 | 551.1 |
| Granite | q8 | off | default | 1 | 36.5 | 83.1 | 628.2 | 760.8 | 760.9 | 591.8 | 545.2 | 552.0 |
| Granite | q8 | off | off | default | 36.4 | 82.2 | 630.0 | 739.2 | 739.0 | 593.6 | 547.8 | 551.6 |
| Granite | q8 | off | off | 1 | 36.5 | 83.0 | 625.0 | 709.0 | 709.0 | 588.5 | 542.0 | 550.3 |
| E5 | fp32 | default | default | default | 37.2 | 84.1 | 1,594.8 | 1,821.7 | 1,437.4 | 1,557.6 | 1,510.7 | 1,509.3 |
| E5 | fp32 | default | default | 1 | 36.9 | 83.7 | 1,578.6 | 1,813.4 | 1,429.4 | 1,541.8 | 1,494.9 | 1,502.7 |
| E5 | fp32 | default | off | default | 36.7 | 83.6 | 1,587.2 | 1,441.7 | 1,441.4 | 1,550.5 | 1,503.6 | 1,503.4 |
| E5 | fp32 | default | off | 1 | 36.5 | 83.3 | 1,590.8 | 1,206.2 | 1,206.3 | 1,554.3 | 1,507.5 | 1,502.5 |
| E5 | fp32 | off | default | default | 37.1 | 83.6 | 1,577.3 | 1,157.2 | 1,157.0 | 1,540.2 | 1,493.7 | 1,502.9 |
| E5 | fp32 | off | default | 1 | 36.6 | 83.2 | 1,586.8 | 1,174.1 | 1,174.2 | 1,550.2 | 1,503.5 | 1,502.1 |
| E5 | fp32 | off | off | default | 36.5 | 82.3 | 1,576.0 | 1,356.6 | 1,356.3 | 1,539.5 | 1,493.7 | 1,493.8 |
| E5 | fp32 | off | off | 1 | 36.7 | 83.3 | 1,605.4 | 1,271.9 | 1,272.0 | 1,568.7 | 1,522.1 | 1,528.8 |
| E5 | q8 | default | default | default | 36.3 | 83.4 | 651.4 | 927.1 | 926.9 | 615.1 | 568.0 | 569.5 |
| E5 | q8 | default | default | 1 | 37.1 | 84.2 | 655.1 | 911.8 | 911.8 | 618.0 | 570.9 | 567.5 |
| E5 | q8 | default | off | default | 36.6 | 81.5 | 645.2 | 865.9 | 865.6 | 608.6 | 563.8 | 567.2 |
| E5 | q8 | default | off | 1 | 37.2 | 82.4 | 644.1 | 870.0 | 870.1 | 606.9 | 561.7 | 564.5 |
| E5 | q8 | off | default | default | 36.4 | 83.5 | 656.3 | 890.3 | 890.5 | 619.9 | 572.8 | 572.5 |
| E5 | q8 | off | default | 1 | 36.5 | 82.6 | 652.5 | 830.3 | 830.4 | 616.0 | 569.9 | 570.0 |
| E5 | q8 | off | off | default | 37.1 | 83.3 | 655.1 | 860.9 | 860.7 | 618.0 | 571.8 | 567.0 |
| E5 | q8 | off | off | 1 | 36.5 | 82.7 | 642.7 | 806.9 | 807.0 | 606.2 | 560.1 | 568.9 |

Changing the weights from fp32 to q8 with default session options saved 792.8 MB on Granite and 942.6 MB on E5 at load. It was the largest change by a wide margin. Starting from Granite q8 defaults, the biggest individual ONNX change at load was one intra-op thread (3.6 MB saved). Turning off the arena saved 2.6 MB, and turning off the memory pattern yielded the same load delta to the reported precision. After 100 documents, turning off the memory pattern saved 25.5 MB and turning off the arena added 56.6 MB with the other options at defaults. E5 q8 saved 6.5 MB at load and 61.6 MB after 100 documents when the memory pattern alone was off.

An exploratory q8 run also passed `graphOptimizationLevel: 'disabled'` through `--no-graph-opt` with the other options at defaults. These two processes ran during the accuracy evaluation. [ONNX Runtime graph optimizations](https://onnxruntime.ai/docs/performance/model-optimizations/graph-optimizations.html).

| Model | Before import | After import | After load | After 100 docs | After dispose | Added RSS | Load-only RSS | Bun Δ |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Granite | 36.9 | 86.5 | 662.2 | 751.7 | 751.4 | 625.2 | 575.6 | 542.2 |
| E5 | 37.0 | 84.3 | 666.1 | 927.6 | 927.3 | 629.1 | 581.8 | 583.9 |

To rank the q8 settings, we used three independent startup readings in MB for each combination. Run 1 is the dedicated RSS pass. Run 2 is startup from the document timing pass. Run 3 is another dedicated RSS pass for Granite and startup from the field timing pass for E5. All startup readings precede inference. Ranking by the median accounts for the spread across fresh processes.

| Model | Arena | Pattern | Threads | RSS run 1 | RSS run 2 | RSS run 3 | Median added RSS |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: |
| Granite | default | default | default | 593.3 | 598.2 | 592.1 | 593.3 |
| Granite | default | default | 1 | 589.7 | 590.2 | 592.7 | 590.2 |
| Granite | default | off | default | 593.3 | 592.3 | 592.1 | 592.3 |
| Granite | default | off | 1 | 591.9 | 592.4 | 585.6 | 591.9 |
| Granite | off | default | default | 590.7 | 594.3 | 605.4 | 594.3 |
| Granite | off | default | 1 | 591.8 | 594.5 | 591.7 | 591.8 |
| Granite | off | off | default | 593.6 | 590.1 | 594.7 | 593.6 |
| Granite | off | off | 1 | 588.5 | 591.7 | 608.4 | 591.7 |
| E5 | default | default | default | 615.1 | 618.5 | 619.0 | 618.5 |
| E5 | default | default | 1 | 618.0 | 613.4 | 619.3 | 618.0 |
| E5 | default | off | default | 608.6 | 621.7 | 619.1 | 619.1 |
| E5 | default | off | 1 | 606.9 | 606.6 | 615.2 | 606.9 |
| E5 | off | default | default | 619.9 | 607.7 | 615.9 | 615.9 |
| E5 | off | default | 1 | 616.0 | 619.8 | 606.1 | 616.0 |
| E5 | off | off | default | 618.0 | 607.4 | 621.3 | 618.0 |
| E5 | off | off | 1 | 606.2 | 623.6 | 619.7 | 619.7 |

### Ranking accuracy

All arms use keyword fusion, the existing batched corpus and query embedding path, and the same query IDs and evidence as the earlier fp32-weight runs. The two model scores use the stored-vector precision named in the row. The q8 query embeddings stay fp32. The intervals are 95% paired bootstrap intervals for the nDCG@10 change versus baseline, with 2,000 resamples and seed 1.

All six q8 arms passed. Both English pairs cleared baseline minus 0.01. Every ja-en and zh-en gain exceeded 0.15, and every interval for those pairs was above zero. The ja-ja and zh-zh results had no threshold. The largest Granite drop versus matching fp32 weights was 0.0540 on ja-en with fp32 storage. For E5 the largest drop was 0.0130 on zh-en with fp32 field storage.

| Dataset and pair | Arm | Stored vectors | Baseline nDCG | fp32-weight nDCG | q8 nDCG@10 | q8 Recall@10 | q8 MRR@10 | q8 Δ nDCG vs baseline [95% CI] |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| memsearch en-en | Granite document | fp32 | 0.6553 | 0.6930 | 0.6814 | 0.8471 | 0.6409 | +0.0262 [+0.0074, +0.0453] |
| memsearch en-en | Granite document | int8 | 0.6553 | 0.6913 | 0.6851 | 0.8471 | 0.6465 | +0.0298 [+0.0112, +0.0487] |
| memsearch en-en | E5 document | fp32 | 0.6553 | 0.6850 | 0.6849 | 0.8479 | 0.6473 | +0.0296 [+0.0119, +0.0495] |
| memsearch en-en | E5 document | int8 | 0.6553 | 0.6874 | 0.6838 | 0.8479 | 0.6458 | +0.0285 [+0.0106, +0.0482] |
| memsearch en-en | E5 field | fp32 | 0.6553 | 0.6870 | 0.6931 | 0.8560 | 0.6549 | +0.0378 [+0.0193, +0.0577] |
| memsearch en-en | E5 field | int8 | 0.6553 | 0.6862 | 0.6928 | 0.8560 | 0.6546 | +0.0375 [+0.0191, +0.0569] |
| memsearch ja-en | Granite document | fp32 | 0.1512 | 0.4760 | 0.4219 | 0.5963 | 0.3806 | +0.2708 [+0.2417, +0.3029] |
| memsearch ja-en | Granite document | int8 | 0.1512 | 0.4727 | 0.4213 | 0.5932 | 0.3815 | +0.2702 [+0.2420, +0.3029] |
| memsearch ja-en | E5 document | fp32 | 0.1512 | 0.4798 | 0.4821 | 0.6797 | 0.4345 | +0.3309 [+0.3013, +0.3620] |
| memsearch ja-en | E5 document | int8 | 0.1512 | 0.4799 | 0.4769 | 0.6697 | 0.4308 | +0.3258 [+0.2960, +0.3584] |
| memsearch ja-en | E5 field | fp32 | 0.1512 | 0.4909 | 0.4913 | 0.6935 | 0.4451 | +0.3402 [+0.3108, +0.3712] |
| memsearch ja-en | E5 field | int8 | 0.1512 | 0.4933 | 0.4900 | 0.6896 | 0.4438 | +0.3389 [+0.3095, +0.3698] |
| memsearch zh-en | Granite document | fp32 | 0.1501 | 0.5412 | 0.5012 | 0.6844 | 0.4563 | +0.3511 [+0.3209, +0.3813] |
| memsearch zh-en | Granite document | int8 | 0.1501 | 0.5392 | 0.5024 | 0.6816 | 0.4591 | +0.3522 [+0.3212, +0.3831] |
| memsearch zh-en | E5 document | fp32 | 0.1501 | 0.3617 | 0.3589 | 0.5848 | 0.2995 | +0.2087 [+0.1820, +0.2355] |
| memsearch zh-en | E5 document | int8 | 0.1501 | 0.3622 | 0.3613 | 0.5836 | 0.3034 | +0.2111 [+0.1847, +0.2384] |
| memsearch zh-en | E5 field | fp32 | 0.1501 | 0.4038 | 0.3908 | 0.5973 | 0.3380 | +0.2406 [+0.2130, +0.2684] |
| memsearch zh-en | E5 field | int8 | 0.1501 | 0.4053 | 0.3923 | 0.5943 | 0.3418 | +0.2422 [+0.2149, +0.2696] |
| memsearch zh-zh | Granite document | fp32 | 0.1488 | 0.6229 | 0.5963 | 0.7513 | 0.5639 | +0.4475 [+0.4173, +0.4793] |
| memsearch zh-zh | Granite document | int8 | 0.1488 | 0.6229 | 0.5941 | 0.7530 | 0.5601 | +0.4453 [+0.4147, +0.4771] |
| memsearch zh-zh | E5 document | fp32 | 0.1488 | 0.5513 | 0.5591 | 0.7183 | 0.5272 | +0.4103 [+0.3797, +0.4410] |
| memsearch zh-zh | E5 document | int8 | 0.1488 | 0.5524 | 0.5595 | 0.7167 | 0.5277 | +0.4107 [+0.3795, +0.4415] |
| memsearch zh-zh | E5 field | fp32 | 0.1488 | 0.5543 | 0.5545 | 0.7111 | 0.5246 | +0.4057 [+0.3738, +0.4367] |
| memsearch zh-zh | E5 field | int8 | 0.1488 | 0.5563 | 0.5536 | 0.7119 | 0.5225 | +0.4048 [+0.3731, +0.4360] |
| memsearch ja-ja | Granite document | fp32 | 0.2157 | 0.7200 | 0.6839 | 0.8609 | 0.6285 | +0.4682 [+0.3838, +0.5511] |
| memsearch ja-ja | Granite document | int8 | 0.2157 | 0.7079 | 0.6752 | 0.8435 | 0.6221 | +0.4595 [+0.3789, +0.5404] |
| memsearch ja-ja | E5 document | fp32 | 0.2157 | 0.6890 | 0.7248 | 0.9130 | 0.6657 | +0.5091 [+0.4350, +0.5840] |
| memsearch ja-ja | E5 document | int8 | 0.2157 | 0.6958 | 0.7223 | 0.9130 | 0.6627 | +0.5066 [+0.4328, +0.5819] |
| memsearch ja-ja | E5 field | fp32 | 0.2157 | 0.7153 | 0.7245 | 0.9043 | 0.6682 | +0.5088 [+0.4326, +0.5839] |
| memsearch ja-ja | E5 field | int8 | 0.2157 | 0.7127 | 0.7258 | 0.9043 | 0.6698 | +0.5101 [+0.4343, +0.5856] |
| locomo en-en | Granite document | fp32 | 0.3989 | 0.4530 | 0.4287 | 0.5717 | 0.4057 | +0.0298 [+0.0164, +0.0431] |
| locomo en-en | Granite document | int8 | 0.3989 | 0.4528 | 0.4281 | 0.5708 | 0.4053 | +0.0292 [+0.0162, +0.0426] |
| locomo en-en | E5 document | fp32 | 0.3989 | 0.4908 | 0.4842 | 0.6177 | 0.4668 | +0.0853 [+0.0719, +0.0984] |
| locomo en-en | E5 document | int8 | 0.3989 | 0.4900 | 0.4856 | 0.6199 | 0.4678 | +0.0867 [+0.0730, +0.0998] |
| locomo en-en | E5 field | fp32 | 0.3989 | 0.4740 | 0.4706 | 0.6211 | 0.4464 | +0.0717 [+0.0586, +0.0852] |
| locomo en-en | E5 field | int8 | 0.3989 | 0.4730 | 0.4708 | 0.6197 | 0.4474 | +0.0719 [+0.0585, +0.0857] |

### Product arm

The local worker uses Granite q8 with int8 vectors, full-document chunking, and ONNX Runtime's default thread settings. The weights use revision `536a9f241cb3f02a9c5995a1e708c784bd274859` and the Granite q8 SHA-256 above. The product arm indexes the corpus with the background indexer and embedding host. It then calls `SearchManager.search` with a project filter, exercising `searchByMeaning` and the worker's keyword fusion. The run fails if a query has to use keyword search alone. The same query IDs, relevance labels, and bootstrap settings apply to all three columns.

| Dataset and pair | Documents | Queries | Baseline nDCG@10 | Granite q8/int8 reference nDCG@10 | Product nDCG@10 | Product Recall@10 | Product MRR@10 | Product Δ nDCG [95% CI] |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| Memsearch en-en | 955 | 600 | 0.6553 | 0.6851 | 0.6911 | 0.8485 | 0.6538 | +0.0358 [+0.0170, +0.0542] |
| Memsearch ja-en | 955 | 600 | 0.1512 | 0.4213 | 0.4305 | 0.6219 | 0.3824 | +0.2793 [+0.2495, +0.3125] |
| Memsearch zh-en | 955 | 600 | 0.1501 | 0.5024 | 0.5055 | 0.6887 | 0.4632 | +0.3554 [+0.3249, +0.3869] |
| Memsearch zh-zh | 955 | 600 | 0.1488 | 0.5941 | 0.6001 | 0.7678 | 0.5639 | +0.4513 [+0.4206, +0.4832] |
| Memsearch ja-ja | 200 | 115 | 0.2031 | 0.6752 | 0.6709 | 0.8739 | 0.6084 | +0.4679 [+0.3911, +0.5436] |
| LOCOMO en-en | 5,882 | 1,535 | 0.3989 | 0.4281 | 0.4292 | 0.5781 | 0.4042 | +0.0303 [+0.0167, +0.0437] |

The baseline and product columns were rerun on the final branch on 2026-12-07; the reference column comes from the earlier run. In the rerun the ja-ja baseline moved from 0.2157 to 0.2031. The evaluation now embeds every chunk of a long document instead of the first four, and ja-ja has the longest documents.

In a keyword-only follow-up on the same labeled zh-zh and ja-ja queries, scored substring search returned no relevant hits in the top 10. A temporary FTS5 trigram table reached nDCG@10 of 0.6274 for zh-zh and 0.6997 for ja-ja. The probe ORed the distinct three-character windows of each run of letters or digits and ranked title, subtitle, narrative, and facts with BM25 weights of 3, 2, 1, and 1. This warrants testing trigram search with fusion and measuring its index size before adding it to the worker.

Run the product arm from the repository root. The runs can share a temporary data directory to reuse the runtime and model files. Each run creates and removes its own database.

```sh
eval_data=$(mktemp -d)
for pair in en-en ja-en zh-en zh-zh ja-ja; do
  CLAUDE_MEM_DATA_DIR="$eval_data" bun scripts/eval/search-fusion-eval.ts --dataset memsearch --pair "$pair" --arm product
done
CLAUDE_MEM_DATA_DIR="$eval_data" bun scripts/eval/search-fusion-eval.ts --dataset locomo --arm product
```

### Warm throughput and query latency

`--timing` runs in a separate process from the RSS matrix. After embedding the sample once, the probe times a second pass over the 100 documents in batches of four. Throughput includes tokenizing, inference, and pooling with normalization. Text preparation and vector-store work are outside the timer. After a single-query warm-up it times 200 serial English Memsearch query embeddings and reports nearest-rank p50 and p95. The two stored-vector precisions share these embedding timings.

| Model | Unit | Arena | Pattern | Threads | Documents/s | Query p50 (ms) | Query p95 (ms) |
| --- | --- | --- | --- | --- | ---: | ---: | ---: |
| Granite | document | default | default | default | 40.50 | 4.21 | 5.91 |
| Granite | document | default | default | 1 | 11.34 | 6.07 | 10.54 |
| Granite | document | default | off | default | 40.76 | 4.01 | 5.74 |
| Granite | document | default | off | 1 | 11.43 | 6.08 | 10.59 |
| Granite | document | off | default | default | 40.06 | 4.03 | 5.63 |
| Granite | document | off | default | 1 | 11.32 | 6.04 | 10.56 |
| Granite | document | off | off | default | 37.87 | 3.83 | 5.70 |
| Granite | document | off | off | 1 | 11.39 | 6.00 | 10.52 |
| E5 | document | default | default | default | 39.42 | 3.62 | 5.30 |
| E5 | document | default | default | 1 | 10.36 | 6.45 | 11.23 |
| E5 | document | default | off | default | 36.86 | 3.73 | 5.42 |
| E5 | document | default | off | 1 | 10.35 | 6.09 | 10.69 |
| E5 | document | off | default | default | 39.29 | 3.57 | 5.28 |
| E5 | document | off | default | 1 | 10.09 | 6.20 | 10.64 |
| E5 | document | off | off | default | 35.59 | 3.62 | 5.34 |
| E5 | document | off | off | 1 | 10.12 | 6.00 | 10.67 |
| E5 | field | default | default | default | 40.01 | 3.52 | 5.17 |
| E5 | field | default | default | 1 | 10.48 | 6.28 | 10.69 |
| E5 | field | default | off | default | 39.99 | 3.83 | 5.34 |
| E5 | field | default | off | 1 | 10.46 | 6.26 | 10.64 |
| E5 | field | off | default | default | 39.23 | 3.51 | 5.17 |
| E5 | field | off | default | 1 | 10.42 | 6.36 | 10.77 |
| E5 | field | off | off | default | 39.00 | 3.77 | 5.40 |
| E5 | field | off | off | 1 | 10.34 | 6.28 | 10.71 |

For each model, the 200 single-query vectors had the same SHA-256 across all tested ONNX settings. The accuracy runs used default ONNX settings.

`--time-queries` in the ranking eval measures a fresh `LocalEmbedder` query embedding plus vector scoring, SQLite FTS5, and fused ranking for each of the first 200 labeled Memsearch en-en queries. The corpus vectors and SQLite data are already indexed in the process, and each arm gets a warm-up query before timing. This is in-process latency with the default ONNX session options.

| Model | Unit | Stored vectors | Fused p50 (ms) | Fused p95 (ms) |
| --- | --- | --- | ---: | ---: |
| Granite | document | fp32 | 8.80 | 12.38 |
| Granite | document | int8 | 8.78 | 12.54 |
| E5 | document | fp32 | 7.86 | 11.55 |
| E5 | document | int8 | 8.01 | 11.13 |
| E5 | field | fp32 | 7.77 | 10.86 |
| E5 | field | int8 | 7.68 | 10.72 |

### Reproduce the runs

From the repository root on the evaluation Mac, use a separate product data directory for each invocation. Repeat the memory command for both models and weights, with all combinations of `--no-arena`, `--no-pattern` and `--one-thread`. For the timing matrix, use `--dtype q8 --timing` with the same flags and add `--unit field` for the E5 field runs. Repeat the dedicated RSS pass for Granite q8 to get the third startup sample. JSON from the probe reports both memory measurements in bytes.

```sh
CLAUDE_MEM_DATA_DIR=$(mktemp -d) bun scripts/eval/measure-embedding-runtime.ts \
  --model granite-embedding-97m-multilingual-r2 --dtype q8
```

The following runs both stored-vector precisions. The cache keys include weight dtype, and q8 result files end in `-q8.json`. For the fused query latency table, add `--time-queries` to the two Memsearch en-en commands. These runs append `-timed` to the result names.

```sh
for dataset_pair in memsearch:en-en memsearch:ja-en memsearch:zh-en memsearch:zh-zh memsearch:ja-ja locomo:en-en; do
  dataset=${dataset_pair%:*}
  pair=${dataset_pair#*:}
  CLAUDE_MEM_DATA_DIR=$(mktemp -d) bun scripts/eval/search-fusion-eval.ts \
    --dataset "$dataset" --pair "$pair" --arm fused --model granite-embedding-97m-multilingual-r2 \
    --unit document --dtype q8
  CLAUDE_MEM_DATA_DIR=$(mktemp -d) bun scripts/eval/search-fusion-eval.ts \
    --dataset "$dataset" --pair "$pair" --arm fused --model multilingual-e5-small --dtype q8
done
```

## Worker resource benchmark

Run the benchmark from the repository root after building the plugin. It starts the bundled worker on loopback and creates a temporary data directory below the one supplied. Use a free port. Each document is a short synthetic maintenance observation with a unique record number and one of twelve topics.

```sh
CLAUDE_MEM_DATA_DIR=$(mktemp -d) CLAUDE_MEM_WORKER_PORT=38998 bun scripts/eval/search-resource-bench.ts
```

The benchmark installs the runtime and downloads the model before timing. Backfill starts with a freshly seeded database and includes worker startup, model load from disk, and indexing. DB growth is the database file's increase after SQLite checkpoints the WAL.

For search timing, the benchmark starts a fresh worker over the indexed database and samples its RSS before the first embedding call. Cold latency includes starting the host and answering the first HTTP search. The benchmark then warms each topic once and times 100 more HTTP searches. Host RSS is the largest sample taken during backfill, cold load, and the warm queries. The original Chroma sidecar used 371 MB resident on this Mac at idle. On a long-running install it held between 726 and 812 MB in three samples taken between 18 and 20 hours of uptime. The embedding host releases its process memory when it exits.

Measured on an Apple M1 Max with 32 GiB of memory, macOS 27.2.1, and Bun 1.4.5. The runs used separate temporary databases. The table was rerun on the final branch on 2026-12-07.

| Documents | Idle worker RSS (MiB) | Active host RSS (MiB) | Warm p50 (ms) | Warm p95 (ms) | Cold first search (ms) | Backfill (docs/s) | DB growth (MiB) |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 10,000 | 136.3 | 727.7 | 17.7 | 23.0 | 874.5 (ready) | 267.6 | 5.59 |
| 100,000 | 143.7 | 717.8 | 126.3 | 131.4 | 1,263.8 (ready) | 268.8 | 55.88 |

The first full sort measured 235.9 ms at p95 for 100,000 documents. The released scoring loop still visits every in-scope vector and keeps a bounded set of candidates for sorting. The six product accuracy runs returned identical per-query scores after this change.

Runtime options did not lower the host's peak. ONNX Runtime's CPU arena and memory pattern switches, sequential execution, one to four intra-op threads, one inter-op thread, disabled prepacking, indexing batches of 16 or 64, and a 256-token chunk cap each left the 10,000-document peak between 685 and 722 MiB. Reruns of one configuration differed by up to 16 MiB. One intra-op thread cut backfill from 267 to about 190 documents per second, so the host keeps the defaults.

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

# Prompt search eval

`prompt-search-eval.ts` measures how prompt search ranks the prompts that match a keyword query in relevance order. It does not run in CI.

## What it compares

- **Corpus:** every LOCOMO dialogue turn is one user prompt, with its session date. Prompt search has no full-text index, so the keyword leg is the real `SessionSearch.searchUserPrompts`: a prompt must hold every query term as a substring.
- **Queries:** short keyword queries, built in two ways.
  - **question terms:** the two content words of a LOCOMO question (categories 1 to 4) that are rarest in its conversation. The relevant prompts are the question's evidence turns.
  - **known item:** a sampled prompt, and one or two of its content words, drawn with probability proportional to tf * idf (Azzopardi et al., 2007). The relevant prompt is the sampled one. 100 prompts per conversation are sampled with a fixed seed.
- **keyword, date:** newest match first. Relevance order returned this before the change.
- **keyword, bm25:** `searchUserPrompts` in relevance order.
- **fused, date / fused, bm25:** `fuseByReciprocalRank` of the vector leg (`LocalEmbedder`) and that keyword leg. The evaluator uses the worker's voting windows (100 rows per leg). A keyword hit outside the semantic window receives only its keyword vote. The encoder remains all-MiniLM-L6-v2 for comparison with earlier runs.

## Run

```
CLAUDE_MEM_DATA_DIR=$(mktemp -d) bun scripts/eval/prompt-search-eval.ts quality <folder>
CLAUDE_MEM_DATA_DIR=$(mktemp -d) bun scripts/eval/prompt-search-eval.ts pooled <folder>
CLAUDE_MEM_DATA_DIR=$(mktemp -d) bun scripts/eval/prompt-search-eval.ts perf <folder>
```

`quality` makes one project per conversation, about 600 prompts each. `pooled` puts all 5,882 prompts in one project, like the history of a heavy user. `perf` times both orders on 100,000 synthetic prompts. `<folder>` is the folder with `locomo10.json`. The vector leg reuses the `locomo-parts.f32` cache of the search eval.

## Results (2026-12-06)

R@10 / MRR@10, all 10 conversations in one project (`pooled`):

| Ranking | known item, 1 term (1,000) | known item, 2 terms (1,000) | question terms (1,507) |
| --- | --- | --- | --- |
| keyword, date | 0.336 / 0.147 | 0.853 / 0.633 | 0.264 / 0.230 |
| keyword, bm25 | 0.414 / 0.186 | 0.889 / 0.735 | 0.266 / 0.232 |
| fused, date | 0.332 / 0.147 | 0.850 / 0.626 | 0.394 / 0.285 |
| fused, bm25 | 0.363 / 0.158 | 0.881 / 0.649 | 0.393 / 0.286 |

One project per conversation (`quality`): known item with 1 term, keyword R@10 0.709 to 0.779 and MRR@10 0.379 to 0.449. With 2 terms, MRR@10 0.794 to 0.849.

- The order matters only when more than a few prompts match. A query matched 58 prompts at p50 for 1 term (`pooled`), and 2 for 2 terms. Question terms matched 1 prompt at p50, so their results barely change.
- Time per query, 100,000 prompts in 10 projects, limit 100 (`perf`): date order p50 20.5 ms, p99 25.4 ms. BM25 p50 26.1 ms, p99 43.5 ms.
