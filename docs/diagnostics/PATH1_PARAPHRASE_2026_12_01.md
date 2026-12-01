# Path 1 paraphrase correction — December 1, 2026

Status: IMPLEMENTED / LOCALLY VALIDATED / NOT DEPLOYED.

## Problem and resulting behavior

The retained BBC and FT reports about Huang's congressional response to alleged
disclosure of sensitive information share NVDA and are 1 hour 43 minutes 45 seconds
apart. Their headline overlap is only 4/17 (0.2353), below Path 1's 0.45 threshold.
Different categories prevent fallback recovery. The resulting production feed
split FT from the existing BBC/Nikkei cluster.

The correction adds a conservative alternative within Path 1. The original
lexical threshold and all previously accepted pair decisions are preserved.
The extra route requires:

- The existing shared-company and six-hour gates, plus known publication times
  and equal sets of specific entities for the new route.
- A shared contiguous headline phrase comprising an action and two content words.
  Only inflections of `give`, `recall`, and `file` are normalized. No general
  synonyms, geography aliases, stemming, embedding model, or dependency is added.
- A shared substantive detail following that phrase. A speaker name preceding
  the action cannot supply that detail.
- Additional shared context beyond the already shared headline words, supplied
  by at least one RSS excerpt (bounded to the existing 500-character feed limit).
  Company names, generic market language, broad entities, reporting boilerplate,
  and weekday words cannot establish this context.
- No differing explicit numeric sets when both headlines supply numbers.

For the captured pair, `gave/give sensitive information` supplies the phrase,
`spy` supplies the following detail, and `Congress` connects the BBC headline to
the FT excerpt. The actual source text, including negation and attribution,
remains unchanged. Event association does not assert factual agreement.

## Scope

Application change: `app/clustering.py` only. Added focused development regressions
in `tests/test_clustering_path1_paraphrase.py` and this report.

No changes to TM1b1, ontology, company resolution, thresholds, Paths 2/3,
greedy primary-only cluster assignment, event identity, source qualification,
count definitions, scoring, frontend, RC2, OP1.2, persistence, or historical data.
Existing unrelated working-tree edits were preserved and excluded from this change.

## Validation

- Before implementation, the new captured-pair regression failed; the original
  20 Path 1 regressions passed. The reproduction now passes.
- **58 focused tests passed:** original Path 1, new paraphrase, and Path 3 suites.
- **1,577 backend tests passed** in an isolated environment installed from the
  hash-pinned `requirements/test.txt`, with `ARGUS_ENV=development`.
- Isolated environment `pip check`: **No broken requirements found**.
- Existing test warnings: two intentionally short JWT fixture-key warnings;
  pytest-asyncio also reports the unset default fixture-loop scope at startup.
- The original development environment has an unrelated transformers /
  huggingface-hub version conflict. It was not modified; the pinned isolated
  environment was used to complete the dependency and final test gates.
- No frontend change; frontend build/type/lint checks are not claimed for this slice.

The regressions cover captured BBC/FT and Nvidia/Cerebras inputs, synthetic recall
and patent-litigation paraphrases, both pair directions, input permutations,
same-publisher deduplication of counts, API evidence membership, preserved input
objects, different actions/objects/incidents, shared-company bridges, numeric
conflicts, missing times, six-hour boundary, generic excerpts, snippet-only
similarity, generated-summary exclusion, excerpt bounds, and negated/opposing
accounts that must not be rewritten as agreement. Existing Microsoft/JPMorgan
contamination controls still pass in all their tested orders.

## Full captured-feed replay

Read-only replay of authenticated cycle-3067, generated
`2026-12-01T20:09:54.300273+00:00`, using baseline
`bdf932b9f82598998428a4b10337175b0695d4c9`:

- Baseline reproduces all published memberships: 73 articles / 72 clusters.
- New code: 73 articles / 71 clusters, all article identities preserved.
- Exactly one newly accepted pair among all 2,628 unordered article pairs: BBC/FT.
- No previously accepted pair becomes rejected.
- In captured order, FT joins the BBC/Nikkei cluster; all other memberships remain
  unchanged. A regression verifies three evidence records and three qualified
  source labels for this group through event construction. A separate API test
  verifies three reports from two labels remain counted as two labels.

Private replay inputs/results remain under
`outputs/production-controls-2026-12-01/`; raw authenticated payloads are not
included in the commit. The replay script compares abbreviated article IDs,
not URL uniqueness, because distinct Treasury occurrences share a landing URL.

## Limits and deployment stop

This is a narrow recall improvement, not general semantic equivalence. Excerpt-free
or unsupported paraphrases can still remain separate. Existing primary-only greedy
assignment is unchanged; this work does not claim universal order independence
or merge through arbitrary related members. The existing BBC/Nikkei match remains
a Path 3 match and does not by itself validate Path 1 in production.

Nothing was pushed or deployed. After separate deployment authorization, validation
must use a fresh successful authenticated production cycle and confirm a positive
merge actually passing Path 1, a same-company/different-event negative, and correct
evidence/source memberships and counts. No historical cleanup is authorized.
