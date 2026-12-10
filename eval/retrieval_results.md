# Retrieval evaluation

Sections indexed: 67. Questions: 40 (30 answer, 10 refuse). No language model is used.

## Ranking (answer questions, direct search)

| Metric | Result |
|---|---|
| hit@1 | 30/30 (100.0%) |
| hit@5 | 30/30 (100.0%) |
| MRR | 1.000 |

## Access leak check

Every question was searched with every team's access, using both the original and the rewritten wording: 320 searches.

Hits from tags the team may not read: **0**

## Refusal gate (current GKA_MIN_SCORE = 0.4)

| min score | answer questions that pass the gate | retrieval refusals blocked | model-level refusals let through |
|---|---|---|---|
| 0.3 | 30/30 | 7/9 | 1 |
| 0.4 (current) | 30/30 | 9/9 | 1 |
| 0.5 | 26/30 | 9/9 | 1 |
| 0.6 | 22/30 | 9/9 | 1 |

Model-level refusals (marked `"by": "model"`) match the planted injection text on purpose, so the language model and the citation verifier must decline them. See `npm run eval:answers`.
