# Search ranking eval

`search-fusion-eval.ts` measures how the worker's relevance search ranks observations. It does not run in CI. Run it again before a change to search ranking, such as a different `RRF_K` or a distance cutoff for Chroma.

## What it compares

- **Keyword leg:** the real `SessionSearch.searchObservations` over FTS5, read to `KEYWORD_LEG_CANDIDATES` rows.
- **Vector leg:** `LocalEmbedder` with all-MiniLM-L6-v2. Its vectors match Chroma's default embedding. The leg reads `CHROMA_BATCH_SIZE` rows, the rows of Chroma's first candidate window. Each observation is embedded the way `ChromaSync` indexes it, and ranks by its nearest document.
- **before:** Chroma's order, with keyword rows only when the vector leg is empty. This is the worker before #6539.
- **keyword:** the keyword leg alone.
- **after:** `fuseByReciprocalRank` with `RRF_K`. This is the worker after #6539, and the server's hybrid search.
- **rrf k=5:** the same fusion with a smaller k, for comparison.

## Data

Put both files in one folder:

- `locomo10.json` from https://github.com/snap-research/locomo (`data/locomo10.json`). Each dialogue turn becomes one observation, and each conversation is one project. The questions of categories 1 to 4 are the queries, and their evidence turns are the relevant rows.
- `prs.json`, the merged pull requests of this repository:

  ```
  gh pr list -R thedotmack/claude-mem --state merged --limit 3000 --json number,title,body,mergedAt > prs.json
  ```

  Each pull request becomes one observation. A query is a code identifier in backticks that at most five pull requests contain, and those pull requests are the relevant rows. 600 identifiers are sampled with a fixed seed.

## Run

```
CLAUDE_MEM_DATA_DIR=$(mktemp -d) bun scripts/eval/search-fusion-eval.ts prs <folder>
CLAUDE_MEM_DATA_DIR=$(mktemp -d) bun scripts/eval/search-fusion-eval.ts locomo <folder>
```

The first run downloads the model and embeds every document, which takes a few minutes. It caches the vectors in `<folder>/*.f32`.

## Results (2026-11-30)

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
