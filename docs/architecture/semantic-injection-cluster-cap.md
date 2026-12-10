# Semantic Injection Cluster Cap — Saturation Spec (Pre-Registered)

Status: frozen 2026-12-10, before any corpus measurement. Base commit: `8b63e01c0` (`origin/main` after fetch).
This spec was committed alone before `tests/fixtures/semantic-injection/corpus.json` existed; that commit
order is the proof that generation rules, metrics, stopwords and gate thresholds were not tuned to results.

## Problem and Owner Alignment

Injected semantic context blocks (`/api/context/semantic`, worker) can saturate with near-duplicate
observations (school case: memory self-audits during an unrelated work prompt) because they share the
prompt vocabulary. Verified upstream positions this spec must respect:

- #6629: structured type/concept filters are the owner's preferred path (delivered #6651); a keyword
  denylist was explicitly deferred ("for a separate PR if it turns out to be needed").
- #6630: the per-session cap pattern was delivered (#6699) — opt-in setting, default `0` = off,
  bounded over-fetch `limit × 3`, documented recall compromise. MMR was deferred because candidate
  embeddings are not hydrated.
- #7019/#7021: semantic injection must never block the worker — any mechanism is bounded
  post-processing over already-retrieved candidates (window `limit × 3` ≤ `SEMANTIC_CONTEXT_MAX_LIMIT`
  = 20), no extra search pass, no embedding load.
- #6539: ranking is an RRF fusion of two legs; demotion/diversity happens only at injection-selection
  level, never in explicit search ranking, never by reordering on `score` (optional,
  `src/services/sqlite/types.ts:75-81`).

Mechanism order evaluated here (a synthesis, presented as such): (1) cluster cap over hydrated keys —
generalization of the #6630 pattern; (2) existing structured allowlists, measured as a finding below
without new code; (3) text heuristics only as last resort, outside this spec.

## Mechanism Under Test (If the Gate Passes)

- Priority only, never exclusion: greedy first pass bounded per cluster, then refill of leftover
  slots with skipped items in input order. A candidate leaves the block only through the ordinary
  `slice(limit)`.
- Injection only (`handleSemanticContext`), after the existing per-session cap and before
  `slice(limit)`; over-fetch reuses the existing `min(limit × 3, 20)` window; no extra search.
- `decision` items consume their cluster quota but are never skipped by the cluster pass (the
  earlier session cap may still eject a `decision`; that behavior is unchanged).
- Setting `CLAUDE_MEM_SEMANTIC_INJECT_MAX_PER_CLUSTER`, default `'0'`; at default the rendered output
  is byte-identical (route harness identity test required).
- Worker only in v1; server divergence costed below.

## Frozen Corpus Generation

Deterministic generator, fixed seeds, no real prompt extraction: all prompts and observations are
synthetic and anonymized by construction (no local paths, secrets, real names, or production ids).
Author-unique bias is a stated limit: frozen rules plus a held-out half bound it without removing it.

- Deterministic rotation by per-split counter (topic, family and pattern offsets differ per split,
  so rotation is never confounded with the split); no sampling at generation or measurement time.
- Observations (72 total):
  - Audit/meta items: 30, in 6 families × 5 — `memory-config`, `memory-benchmark`,
    `memory-verification`, `memory-consolidation`, `memory-settings`, `memory-audit`.
    Types mostly `discovery`, some `change`. Concepts drawn from
    `{how-it-works, why-it-exists, gotcha, pattern}`: each item takes its family base set, with
    per-item variants that drop or add one concept, so same-family concept sets partially overlap
    without being identical.
    Titles: per family, exactly 2 of 5 items share an exact normalized 4-word prefix; the other 3
    diverge at or before word 4. Title-prefix therefore neither trivially wins nor trivially loses.
  - Business/work items: 42 across topics (auth, billing, parser, cache, queue, settings-loader,
    deploy, ui). Types mix `discovery|bugfix|feature|change|decision` (6 `decision`).
    Concepts often `[how-it-works]` or `[how-it-works, gotcha]` — deliberately sharing the audit
    vocabulary. Titles distinct per item.
- Prompts (72 total, every prompt ≥ 20 chars, `SEMANTIC_CONTEXT_MIN_QUERY_CHARS`):
  - Work prompts: 48 (24 dev / 24 holdout), about business topics, phrased with vocabulary audits
    also use (settings, config, cache, worker, memory of the domain object).
  - Maintenance prompts: 24 (12 dev / 12 holdout), explicitly about the memory system itself.
  - Dev/holdout split is stratified by category (work/maintenance) with distinct seeds.
  - Holdout floors: ≥ 20 work and ≥ 10 maintenance prompts; below that, one prompt is ≈ 0.10 of a
    macro recall mean and the 0.05 tolerance is unreceivable.
- Gold by intent tags, defined at generation time before ranked lists are written, never derived
  from cluster membership: each prompt carries intent tags; its gold set is the seeded items bearing
  the pertinent tags (business-topic tags for work prompts, audit-family tags for maintenance
  prompts). Frozen constraint: every gold id is inside the first 20 of its ranked list, so recall@k
  has no structural ceiling below 1.
- Ranked lists (authored simulation of fusion output; the gate measures selection, not retrieval):
  per prompt, 20 distinct seeded ids. Frozen construction, rotated by prompt index over 3 patterns:
  a work list interleaves the prime audit family (5 items) and a secondary audit family (3 items)
  through the top positions, places the prompt's gold business items across the window, and fills
  the rest with non-gold business items. A maintenance list places relevant-family audits and gold
  audits high, interleaved with business fillers. Exact positions are emitted by the generator from
  the pattern tables frozen in the corpus script; no per-prompt hand tuning after seeing metrics.

## Frozen Cluster Keys

Candidates measured on dev; the gate retains exactly one:

- `type-concepts`: `type + '|' + sorted concept set` (set equality).
- `type-primary-concept`: `type + '|' + first concept in stored order`.
- `title-prefix`: normalized title, first 4 words joined by `-`.

Title normalization (frozen): lowercase; `[^a-z0-9 ]` replaced by space; words of length ≥ 4 kept;
stopwords removed from the frozen list `SEMANTIC_CLUSTER_STOPWORDS = [that, this, what, when, where,
which, with, from, have, were, been, will, would, into, over, under, about, after, before, during]`
(4 kept words max); first 4 surviving words joined by `-`.

Concept decoding (`parseObservationConcepts`, frozen; deliberate divergence from
`src/services/sync/string-list-field.ts:39-45`, which maps every malformed value to `[raw]`):
JSON array ⇒ trimmed non-empty strings, deduplicated, order preserved; raw starting with `[` or `{`
but invalid JSON ⇒ `[]`; valid JSON scalar or non-empty plain text ⇒ `[raw.trim()]` (legacy bare
string); empty scalar/`null` ⇒ `[]`.

Empty component (no concepts for keys a/b, empty normalized title for c) ⇒ unique key
`__single_<id>` per item: never clustered with anything.

## Frozen Metrics (Per Prompt, Then Macro Means)

Window consumed is always the first `min(limit × 3, 20)` ids of the 20-id ranked list; saturation
denominator at `limit=20` is 20.

- `saturation@k`: a prompt is saturated at top-k when the largest cluster (candidate key under
  measurement) occupies ≥ 60% of the top-k (≥ 3/5 at k=5). Rate = fraction of saturated prompts in
  the stated population.
- `recall@k`: `|topk ∩ gold| / |gold|` per prompt, macro mean; reported separately for business
  recall (work prompts) and maintenance recall (maintenance prompts).
- `meta composition@k` (maintenance prompts): share of the top-k labeled audit-family at generation
  time (independent of every candidate key), macro mean.
- Dispersion: min/median/max of per-prompt recall reported alongside every macro mean.

Selection semantics replayed by the measurement script: session cap off for baseline unless stated;
cluster pass = greedy bounded pass in input order + refill of leftover slots in input order.

## Pre-Registered Gate (`limit=5`, cumulative)

Development half selects exactly one configuration: among 3 keys × caps `{1, 2}`, the one with the
largest dev saturation reduction subject to dev floors (iii)–(v) below; tie-breaks in order:
higher business recall@5, key order `title-prefix` > `type-primary-concept` > `type-concepts`,
then lower cap. The holdout confirms only that single configuration:

1. Baseline saturation rate ≥ 25% among work prompts (frozen population) for the retained key.
2. The cap reduces that rate by ≥ 50% relative.
3. Business recall@5 drops by at most 0.05.
4. Maintenance recall@5 drops by at most 0.05.
5. Meta composition@5 on maintenance prompts drops by at most 0.10 absolute.

`limit` 10 and 20 results are reported; a business recall@10 drop > 0.05 must be flagged in the
decision even if the `@5` gate passes. If (i) fails on the holdout for the dev-retained key, the
gate is dead: no re-selection on the holdout, the abandonment is recorded here and the plan stops
with spec + corpus as the deliverable.

## Server Parity Cost (Named, Not a Mention)

`/v1/context/semantic` (`src/server/routes/v1/ServerV1PostgresRoutes.ts:1246-1310`) calls
`PostgresObservationRepository.search` (`src/storage/postgres/observations.ts:442`), which already
honors an arbitrary `limit` (hybrid legs fetch `max(HYBRID_LEG_CANDIDATES, limit)` candidates,
`observations.ts:462`; final truncation uses the passed limit). Parity therefore needs no SQL change:
the route would pass `searchLimit = min(limit × 3, 20)` when the cap is active and post-process with
the shared pure helper, mapping `metadata.title` / type / concepts onto the structural type (the
server observation `id` is a string, so the `__single_` fallback needs an adapter key). Frozen
estimate: 1 file, ~20 lines in the route handler + ~10 lines of field mapping; repository unchanged.
The v1 divergence follows the accepted worker-only precedent of the per-session cap (#6699).

## Admitted Limits

- Single corpus author; frozen generation + holdout bound, not eliminate, bias.
- Ranked lists are authored: the gate measures the selection mechanism, not real retrieval quality.
  A real-Chroma functional sanity check is separate and non-gating.
- At `limit=20` the over-fetch window vanishes (`min(20 × 3, 20)`); at `limit=10` surplus is 10.
  The cap can only prioritize inside the fetched window — measured and reported, never hidden.

## Results

Baseline measured 2026-12-10 with `tests/fixtures/semantic-injection/measure-corpus.ts` on the frozen
corpus (72 observations, 72 prompts: 48 work + 24 maintenance, dev/holdout 24+12 each; session cap off).
Anonymization grep found no local paths, secrets, or production ids (only the word "token" in authored
auth-topic titles).

| split | key | sat@5 | sat@10 | sat@20 | business recall@5 (min/med/max) | maintenance recall@5 | meta comp.@5 (maintenance) |
|---|---|---|---|---|---|---|---|
| dev | type-concepts | 0.000 | 0.000 | 0.000 | 0.222 (0.167/0.167/0.333) | 0.600 | 0.800 |
| dev | type-primary-concept | 0.500 | 0.042 | 0.000 | 0.222 (0.167/0.167/0.333) | 0.600 | 0.800 |
| dev | title-prefix | 0.000 | 0.000 | 0.000 | 0.222 (0.167/0.167/0.333) | 0.600 | 0.800 |
| holdout | type-concepts | 0.000 | 0.000 | 0.000 | 0.222 (0.167/0.167/0.333) | 0.600 | 0.800 |
| holdout | type-primary-concept | 0.583 | 0.042 | 0.000 | 0.222 (0.167/0.167/0.333) | 0.600 | 0.800 |
| holdout | title-prefix | 0.000 | 0.000 | 0.000 | 0.222 (0.167/0.167/0.333) | 0.600 | 0.800 |

At `limit=10`: business recall 0.500, maintenance recall 1.000, meta composition 0.733 on both splits.
At `limit=20`: recall 1.000 everywhere (gold is in-window by construction), meta composition 0.400.

Structural ceilings of this corpus, disclosed rather than hidden: `title-prefix` saturation is 0
because the frozen freeze shares a 4-word prefix in only 2 of 5 same-family items (largest possible
title cluster in a top-5 is 2 < 3), and `type-concepts` saturation is 0 because under the frozen
variant rules the largest same-family concept-set cluster is 2 items (the base set and its reversal
share a sorted set; the other variants are distinct). Criterion (i) can therefore only be met by
`type-primary-concept`; key selection is partly structural. Maintenance
recall@5 dispersion is zero because every frozen maintenance pattern places exactly 3 gold items in
the top-5 — an artifact of the pattern tables, disclosed here.

Gate decision is recorded below, recomputed in exact rational arithmetic.

## Structured Allowlist Finding (No Code)

Measured 2026-12-10 on the same corpus: plausible `CLAUDE_MEM_SEMANTIC_INJECT_OBSERVATION_TYPES` /
`_CONCEPTS` allowlists applied as a post-filter over the frozen 20-id windows of the 48 work prompts.

Approximation stated plainly: in production the allowlist acts inside retrieval, widening the
candidate reservoir up to `requiredResults` (`src/services/worker/search/strategies/ChromaSearchStrategy.ts:123,186-188`,
via `hybridSemanticHydrate` in `src/services/worker/SearchManager.ts`). This simulation therefore
bounds only audit survival inside the window at a shared setting — never the full retrieval effect.

| setting | audit survival (of 384) | gold business survival (of 288) |
|---|---|---|
| none (baseline) | 1.000 | 1.000 |
| types = [discovery] | 0.797 | 0.354 |
| types excluding change/decision | 0.797 | 0.688 |
| concepts = [how-it-works] | 0.432 | 0.667 |
| concepts = [how-it-works, gotcha] | 0.698 | 0.667 |
| types=[discovery] + concepts=[how-it-works] | 0.299 | 0.188 |

Baseline audit share is 0.733 of work top-5 blocks and 0.400 of the 20-id windows. Audits and
business items share `discovery|how-it-works` by corpus construction (and in the observed real
vocabulary), so no allowlist separates the cluster without also removing a substantial share of
gold: the most separating tested setting (`concepts = [how-it-works]`) removes 218 audits but
still removes 96 of 288 gold business items (33%), and the setting that removes the most audits
(types+concepts combined, 70.1% of audits) removes 81.2% of gold. Conclusion: mechanism (2) is an
operator mitigation already delivered (#6651) with this measured trade-off, insufficient as a
standalone demotion for this saturation mode; no code is delivered for it.

## Gate Decision (2026-12-10, Exact Arithmetic): Gate Dead, No Code Shipped

An implementation audit found that the first float-based evaluation of this gate mis-selected the
retained cap by one floating-point ulp: on dev, cap 1's meta-composition drop is exactly 1/10
("at most 0.10"), but binary summation produced 0.10000000000000009 > 0.10 and spuriously failed
floor (v). Under exact rational arithmetic (integer counts and BigInt fractions in
`measure-corpus.ts`), both `type-primary-concept` caps satisfy floors (iii)–(v) on dev — cap 1
exactly at the bounds (maintenance drop 1/20, meta drop 1/10) — and both reduce dev saturation
0.500 → 0.000. The frozen tie-break (higher business recall@5) retains **cap 1**
(11/36 ≈ 0.306 vs cap 2's 1/4 = 0.250). That first writing of this section, which retained cap 2
on the float artifact, is superseded by this corrected decision; the artifact and its correction
are recorded here rather than hidden.

Holdout confirmation of the single dev-retained configuration (cap 1) at `limit=5`, exact:

| criterion | holdout result | verdict |
|---|---|---|
| (i) baseline saturation ≥ 25% (work) | 7/12 ≈ 0.583 | pass |
| (ii) relative reduction ≥ 50% | 1.000 (0.583 → 0.000) | pass |
| (iii) business recall@5 drop ≤ 0.05 | 2/9 → 25/72 (no drop) | pass |
| (iv) maintenance recall@5 drop ≤ 0.05 | 3/5 → 8/15 (drop 1/15 ≈ 0.067) | **fail** |
| (v) meta composition@5 drop ≤ 0.10 | 4/5 → 41/60 (drop 7/60 ≈ 0.117) | **fail** |

Capped metrics for the retained configuration at `limit=10` (exact): dev business recall
1/2 → 23/36, maintenance recall 1 → 11/15, meta composition 11/15 → 61/120; holdout business
1/2 → 101/144, maintenance 1 → 7/10, meta 11/15 → 1/2. At `limit=20` the capped set is identical
to baseline on both splits (refill returns the whole window): recall 1.000, meta 0.400.

Decision: **gate dead under the pre-registered rules** — no re-selection on the holdout. The
cluster-cap helper, its setting, its wiring and its route tests were implemented but are removed
in the same branch history that records this decision; the deliverable of this item is this spec,
the frozen corpus, and the exact measurement script as evidence. For the record only: cap 2
passes the holdout cleanly under exact arithmetic (business 2/9 → 11/36, maintenance 3/5 → 19/30,
meta drop 1/60), but retaining it would be a post-hoc selection the holdout design exists to
forbid. Reviving a cluster cap requires a new item with fresh pre-registration, not an amendment
to this gate.
