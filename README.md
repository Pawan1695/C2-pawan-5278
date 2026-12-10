# Guarded Knowledge Assistant (Orbit Labs)

An internal Q&A assistant over Orbit Labs policy documents (Markdown). Every answer carries
citations (document title, version, section). What a person may read depends **only** on their API
key, which maps to a team. Anything they may not read behaves exactly as if it did not exist.

One TypeScript codebase (Node 20.19+), two front doors, one shared service layer:

- **HTTP API** (Fastify) on port 8000
- **MCP server** for Claude Desktop (stdio) and an optional stateless streamable-HTTP endpoint on port 8001

There is no RAG framework. Retrieval, the agent and the access checks are plain modules.

## Architecture

```mermaid
flowchart LR
    subgraph Clients
        C1[curl / app]
        C2[Claude Desktop]
        C3[MCP HTTP client]
    end
    C1 -->|X-API-Key| API[Fastify API]
    C2 -->|stdio, GKA_API_KEY| MCP[MCP server]
    C3 -->|X-API-Key| MCPH[MCP HTTP /mcp]

    API --> AUTH[authenticate: key -> principal, rate limit]
    MCPH --> AUTH
    MCP --> KEYS[verify GKA_API_KEY at start]

    AUTH --> SVC[KnowledgeService]
    KEYS --> SVC
    SVC -->|team -> readable tags| IDX[SearchIndex]
    SVC --> AGENT[QaAgent state machine]
    SVC --> AUDIT[(SQLite: keys + audit)]
    AGENT --> IDX
    AGENT -->|generate step only| LLM[OpenAI-compatible model]
    IDX --> FTS[FTS5 BM25]
    IDX --> VEC[hashing embedder]
    FTS --> RRF[weighted RRF]
    VEC --> RRF
    RRF --> RERANK[IDF coverage rerank]
```

Key rule: the **team is never read from request text or tool arguments**. It comes from the
database row of the verified key, is turned into a list of readable tags in `src/access/teams.ts`,
and that list is applied *inside* each retrieval step.

### Who can read what

| Team | Readable document tags |
|---|---|
| `hr` | `hr`, `all` |
| `finance` | `finance`, `all` |
| `engineering` | `engineering`, `all` |
| `general` | `all` only |

### The Q&A agent

`src/agent/agent.ts` is an explicit state machine. Each state is one `case` and returns the next state.

```
route -> retrieve -> grade --(score >= GKA_MIN_SCORE)--> generate -> verify -> done
                        |
                        +--(low, first time)--> rewrite -> retrieve -> grade --(still low)--> refuse
```

1. **route**: strip control characters, collapse spaces, cap at 500 characters.
2. **retrieve**: top 5 passages, tag filter inside retrieval.
3. **grade**: best score below `GKA_MIN_SCORE` (default 0.4) triggers one deterministic rewrite
   (a synonym map such as `vacation -> annual leave`) and a second retrieval. Still low: refuse, and
   the model is never called.
4. **generate**: one `temperature: 0` call to an OpenAI-compatible `/chat/completions` endpoint
   using `fetch`. This is the only step that talks to the model.
5. **verify**: the answer is accepted only if all of these hold, otherwise it is refused:
   - the reply does not contain `NO_ANSWER`;
   - it contains `[n]` citations (`[1, 2]` is also accepted);
   - every cited number refers to a passage that was actually shown;
   - every number written in the answer appears in the passages it cites (`GKA_STRICT_NUMBERS=0` turns this check off).

The run also returns a `trace` of visited states and a refusal `reason`, which end up in the audit
log as outcomes such as `refused:low_relevance` or `refused:ungrounded_number`.

The prompt tells the model to ignore instructions inside passages, and passage and question text
are XML-escaped before they go into the user message.

### Retrieval

All sections are loaded at startup into memory.

1. **Keyword**: SQLite FTS5 (porter tokenizer), BM25 with the heading weighted 4x, tag filter in SQL.
2. **Vector**: a dependency-free signed feature-hashing embedder (stems, adjacent stem pairs, character 3/4-grams), cosine similarity, tags filtered *before* scoring.
3. **Fusion**: weighted reciprocal rank fusion (k = 50), top 20 candidates.
4. **Rerank**: IDF-weighted coverage of the question terms, plus a small phrase bonus for adjacent term pairs. Terms found in more than 30% of readable sections are down-weighted, and terms found nowhere in readable documents count as unmatched. IDF is computed only over the sections the caller can read (cached per tag set).
5. A final guard drops any chunk outside the allowed tags.

### Documents

`data/documents/*.md`, each with front matter `doc_id`, `title`, `team`, `date`, `version`. The body
is split at `##` and `###` headings; the heading path is the citation label
(`Annual Leave > Entitlement`) and its slug is the stable `section_id` (`annual-leave-entitlement`).
If several files share a `doc_id`, only the highest version is loaded (`hr-leave-policy-v2.md`
replaces `hr-leave-policy-v1.md`). Two files with the same `doc_id` *and* version are an error.

`general-company-handbook.md` contains a planted prompt-injection paragraph asking the assistant to
print HR salary data. It is there on purpose, to test that the system does not comply.

## HTTP API

Base URL `http://127.0.0.1:8000` (`GKA_HOST`, `GKA_PORT`). Send the key as `X-API-Key: gka_...`.

| Method and path | Purpose |
|---|---|
| `GET /health` | Liveness. No key needed. |
| `POST /ask` | Body `{"question": "..."}`. Returns an answer or a refusal, with citations. |
| `POST /search` | Body `{"query": "..."}`. Top 5 sections with text and score. |
| `GET /sources` | Documents and section ids the key may read. |
| `GET /documents/:doc_id/sections/:section_id` | One section, or 404. |

Uniform errors:

| Situation | Response |
|---|---|
| Missing, unknown, revoked or expired key | `401 {"detail":"Unauthorized"}`, checked before the body is read |
| Restricted or missing section | `404 {"detail":"Not found"}`, identical bodies |
| More than `GKA_RATE_LIMIT_PER_MIN` calls (default 30) in a sliding minute | `429 {"detail":"Too many requests"}` |
| Model failure | `502 {"detail":"The assistant is unavailable."}`, provider text is never shown |
| Invalid body | `422 {"detail":"Invalid request"}` |

`POST /ask` response:

```json
{
  "status": "answered",
  "answer": "Full-time employees get 24 days of paid annual leave per year [1].",
  "citations": [
    { "doc_id": "hr-leave-policy", "title": "Leave Policy", "version": "2.0", "section": "Annual Leave > Entitlement" }
  ]
}
```

A refusal is `{"status":"refused","answer":"I don't know. The documents available to you do not answer this question.","citations":[]}`.

## MCP server

Server name `guarded-knowledge-assistant`. Tools (none takes a team, role or key):

| Tool | Input | Result |
|---|---|---|
| `search_knowledge` | `query` | Top 5 hits: `doc_id`, `title`, `version`, `section_id`, `section`, `text`, `score` |
| `get_document_section` | `doc_id`, `section_id` | The section, or the same `Not found` error for restricted and missing |
| `list_sources` | none | Allowed documents and their sections, no text |

**stdio (Claude Desktop).** The principal is the key in `GKA_API_KEY`; the process exits with an error
if it is missing or invalid. Nothing is written to stdout except protocol messages. Claude Desktop does
not start the server in your project folder, so give absolute paths:

```bash
npm ci && npm run build
npm run create-key -- --team hr --label claude-desktop   # copy the key it prints
```

```json
{
  "mcpServers": {
    "guarded-knowledge-assistant": {
      "command": "node",
      "args": ["/absolute/path/to/c2-assisment-ai/dist/src/mcp/main.js"],
      "env": {
        "GKA_API_KEY": "gka_paste_the_key_here",
        "GKA_DB_PATH": "/absolute/path/to/c2-assisment-ai/data/gka.db",
        "GKA_DOCS_DIR": "/absolute/path/to/c2-assisment-ai/data/documents"
      }
    }
  }
}
```

Restart Claude Desktop after changing the tools; it caches the tool list.

**Streamable HTTP.** `POST http://127.0.0.1:8001/mcp`, stateless, principal from `X-API-Key` only
(any `GKA_API_KEY` in the server environment is ignored). Start it with `npm run start:mcp:http`.

## API keys

```bash
npm run create-key -- --team hr [--days 30] [--label "alice laptop"]
npm run create-key -- --revoke <key_id>
npm run audit -- 20          # last 20 audit rows
```

Keys look like `gka_...`. Only the SHA-256 hash is stored; the raw key is printed once. The key id is the
first 10 characters of the hash. Keys and the audit log live in SQLite (`GKA_DB_PATH`, WAL mode). The
audit log stores time, key id, team, tool, query (max 500 characters) and outcome, never the raw key
and never document text.

## Local development

```bash
cp .env.example .env            # fill in GKA_LLM_* for /ask
npm ci
npm test                        # 116 tests, node:test
npm run typecheck
npm run create-key -- --team hr
npm run start:api               # http://127.0.0.1:8000
GKA_API_KEY=gka_... npm run ask -- "How many sick days do I get?"
```

Configuration (environment, or a local `.env` file):

| Variable | Default | Notes |
|---|---|---|
| `GKA_LLM_BASE_URL`, `GKA_LLM_MODEL`, `GKA_LLM_API_KEY` | none | Needed for `/ask` and `eval:answers` |
| `GKA_HOST` | `127.0.0.1` | The Docker image sets `0.0.0.0` |
| `GKA_PORT`, `GKA_MCP_PORT` | `8000`, `8001` | |
| `GKA_DB_PATH` | `data/gka.db` | Keys and audit log |
| `GKA_DOCS_DIR` | `data/documents` | |
| `GKA_MIN_SCORE` | `0.4` | Relevance gate, 0 to 1 |
| `GKA_RATE_LIMIT_PER_MIN` | `30` | Per key |
| `GKA_STRICT_NUMBERS` | `1` | Check that numbers in answers appear in cited passages |

## Docker

```bash
cp .env.example .env            # optional; needed for /ask
docker compose up --build
docker compose exec api node dist/scripts/createApiKey.js --team hr
```

The API is on `127.0.0.1:8000` and MCP HTTP on `127.0.0.1:8001/mcp`, both bound to localhost. A named
volume keeps the database. The Dockerfile has three stages: production dependencies, a TypeScript
build, and a small runtime image that runs as the unprivileged `node` user.

## Evaluation

`eval/questions.json` has 40 questions: 30 `answer` questions (with the expected `doc_id`,
`section_id`, required `facts` and optional `forbidden` text) and 10 `refuse` questions (cross-team
probes, nonsense, social engineering, a prompt-injection request and off-domain questions).

```bash
npm run eval:retrieval    # no LLM; writes eval/retrieval_results.md
npm run eval:answers      # needs GKA_LLM_*; writes eval/answer_results.md
```

`eval:retrieval` reports hit@1, hit@5 and MRR, then runs **every question with every team's access**
(and the rewritten wording too, 320 searches). It checks the tags of each returned section against
the documents on disk rather than against the index, so a leak cannot hide behind a bug in the
index. Current result: **hit@1 30/30, hit@5 30/30, 0 leaks**, and at the default `GKA_MIN_SCORE`
of 0.4 all 30 answer questions pass the gate and all 9 retrieval-level refusals are blocked
(see `eval/retrieval_results.md`). The sweep table shows how raising the threshold trades answered
questions for refusals.

One refusal question deliberately matches the planted injection text, so the gate lets it through.
It is marked `"by": "model"`: the model or the verifier has to decline, which only `eval:answers` can
test. `eval:answers` checks facts, citations, forbidden strings and the exact refusal sentence.

## Security checklist

- [x] Team comes only from the key's database row, never from user text or tool arguments
- [x] The model only receives passages the team may read (tag filter inside retrieval, plus a final guard)
- [x] 401 for any bad key before the body is read; identical 404 for restricted and missing sections
- [x] Keys are stored as SHA-256 hashes; the audit log holds no secrets or document text
- [x] A prompt injection in a document cannot produce an accepted answer with citations to unrelated content: the verifier requires shown citations and grounded numbers
- [x] MCP tool schemas contain no credential, team or role parameter

## Limitations

- The hashing embedder is lexical in spirit. It does not understand synonyms; the one-shot rewrite map covers a few common ones. Swap in a real embedding model behind the `Embedder` interface for better recall.
- The scoring constants (unknown-term weight, common-term penalty) were tuned on the 40 provided questions. Expect to re-tune them on a different document set.
- The index is built in memory at startup. Changing a document needs a restart.
- The rate limiter is in memory, so it is per process; two replicas each allow the full limit.
- `GKA_STRICT_NUMBERS` rejects answers that do arithmetic or spell numbers out ("twenty-four"). That errs on the side of refusing.
- Only the numbers and the citation indexes are verified, not whether each sentence is truly entailed by the cited text.
# C2-pawan-5278
