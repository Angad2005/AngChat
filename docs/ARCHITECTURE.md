# AngChat — Unified Agentic Engineering Architecture (reference)

**Date:** 26 December 2026
**Status:** Target design. Where this file differs from the source code, the source code wins.
**Use:** Read this before changing the harness. It is the architecture reference for `backend/agentic/`, `public/agentic.js`, and future work.

---

## 1. Product direction

AngChat is a local-first, model-independent agent runtime. It keeps the existing chat, sessions, provider settings, CLI, workspace tools, verification receipts, and deployment profiles, and adds a governed agentic layer on top.

Modes share one runtime and one policy layer:

| Mode | Purpose | Mutation |
|---|---|---|
| Ask | Answer from chat and optional knowledge | None |
| Explore | Inspect a project and explain code with citations | None |
| Plan | Build an editable plan and verification steps | None |
| Code | Edit files through checkpoints, run checks, show diff | Approved |
| Workflow | Run several bounded agents in order | Approved |
| Knowledge | Index and search local documents with citations | None |
| Research | Use web or external sources, if allowed | Egress policy |
| Agent Studio | Create, test, version, activate, disable agents | None |
| Admin | Models, health, storage, logs, jobs, policies | Explicit |

The runtime must always be able to report: goal, sources used, model per step, agent per step, tools proposed/approved/denied, files changed with exact diff, checks run with exit codes and output, what is verified vs reviewed vs unverified, and how to undo or resume.

**Hardware target:** RTX 3050 with 6 GB VRAM. One generation slot at a time. One main worker model shared by roles. Embedding on CPU or on demand. No concurrent large models. A 7B model is an experiment; 14B/32B is out of scope.

**Honest limit:** the harness reduces reasoning burden, supplies project facts, checks results, and stops bad actions. It does not make a small model think like a frontier model. The route to top-tier results on hard tasks is explicit, user-approved escalation to a hosted model, never silent fallback.

---

## 2. Non-negotiable rules

1. **One model gateway** — every model call goes through one interface and one queue. Agents never call LM Studio directly.
2. **One orchestrator** — only application code changes run state. A model saying "done" never completes a task.
3. **One tool runtime** — every tool call passes registry lookup, strict argument validation, agent allowlist, path checks, risk/policy, approval, timeout, output limit, and audit logging.
4. **No implicit authority escalation** — plans, agent files, skills, MCP descriptions, project instruction files, retrieved documents, and tool output cannot grant permissions.
5. **Local by default** — no silent hosted fallback. Hosted calls need visible opt-in and a data-egress preview.
6. **Evidence before confidence** — tests, compiler output, file hashes, diffs, and citations outrank model claims.
7. **Every write is recoverable** — diff preview, pre-change checkpoint, undo with conflict detection.
8. **Project isolation** — every index entry, memory, task, and tool call belongs to a project or explicit global scope.
9. **Preserve existing behaviour** — adapt existing modules; do not rewrite working chat, CLI, receipts, or provider settings.
10. **Fail closed** — if scope, path, approval, or verification state is unclear, stop and explain.

---

## 3. Logical architecture

```
Browser / CLI
   -> Task API (sessions, runs, approvals, events)
      -> Orchestrator (state machine, budgets, retries)
         -> Policy and approval engine
         -> Planner (structured plan)
         -> Context engine (project graph, RAG, memory, rules)
         -> Agent runtime (role definitions, tool allowlists)
            -> Tool runtime (validate, approve, execute, audit)
               -> Patch/checkpoint engine (diff, apply, undo)
               -> Verification engine (baseline, checks, receipts)
         -> Model gateway / scheduler (LM Studio, local, hosted)
         -> Run ledger (events, snapshots, artifacts)
```

### State ownership

| Concern | Owner |
|---|---|
| Run status and transitions | Orchestrator |
| Plan and step dependencies | Planner / workflow engine |
| Model selection and load/unload | Model gateway / scheduler |
| GPU generation queue | Inference scheduler |
| Agent identity and version | Agent registry |
| Tool schema and execution | Tool runtime |
| Permissions and approvals | Policy service |
| File mutation | Patch/checkpoint engine |
| Process execution | Execution service |
| Source facts and symbols | Project intelligence |
| Retrieval ranking | Context engine |
| Persistent knowledge | Memory service |
| Verification result | Verification engine |
| Durable events | Event store |

### Run states

`created → classifying → retrieving_context → planning → awaiting_plan_approval → queued → running → verifying → repairing → completed | completed_with_warnings | failed`
Also: `awaiting_action_approval`, `cancel_requested`, `cancelled`, `paused`, `interrupted`, `rolled_back`.

Rules: transitions are validated by a table; no jump from `running` to `completed` without passing completion conditions; a task that edits files but cannot run verification is not `verified`; an interrupted run must not replay a non-idempotent action blindly.

---

## 4. Model gateway and LM Studio

### Endpoints

| Need | Endpoint |
|---|---|
| List models, loaded instances, capabilities | `GET /api/v1/models` |
| Load model with context/load options | `POST /api/v1/models/load` |
| Unload model | `POST /api/v1/models/unload` |
| Chat with tools and JSON Schema | `POST /v1/chat/completions` |
| Embeddings | `POST /v1/embeddings` |

Do not use the native `/api/v1/chat` for custom tools. Use the OpenAI-compatible chat endpoint. Parse tool calls only from `tool_calls`. Tool-like prose is never executed. Validate every structured reply in app code and retry a bounded number of times.

### Scheduler

- One global generation queue on 6 GB VRAM.
- Priority: interactive chat > active agent run > verification explanation > background indexing > evals.
- Model load/unload is serialized and never happens during an active stream.
- Leave the embedding model alone when swapping the main model; prefer CPU embedding or on-demand load.
- No model swap between agents when one shared model fits all roles. Escalate only after repeated failure.
- If memory is low: defer background work, unload optional models, reduce context, report a clear resource error. Never switch to hosted automatically.
- Context budget accounts for: system prompt, project rules, tool schemas, task, state, retrieved context, recent tool output, and reserved output tokens.

### Profiles and capabilities

Profiles describe jobs: `fast-classifier`, `general-assistant`, `coding-worker`, `planner`, `reviewer`, `embedding`, `hosted-escalation`. Several profiles can map to the same local model. Store measured capability data separately from vendor claims: tool-call success rate, structured-output success rate, context length, load time, latency, failure rate.

---

## 5. Agent runtime

An agent is a versioned configuration: id, name, description, version, role, instructions, capabilities, tool allowlist, model profile, context policy, output schema, limits, lifecycle (`draft → test → active → disabled / deprecated`), provenance.

Built-in set should stay small: planner, repository explorer, context researcher, coder, test engineer, reviewer, debugger, documentation agent, security analyst, verification/report agent.

Rules:
- Generated agents are untrusted drafts. They cannot self-activate. A person activates after review.
- Generated or child agents cannot extend parent capabilities. Child tools = intersection of parent and child allowlists.
- Delegation depth starts at 1. Maximum agents per task starts at 3. No unlimited spawning.
- On one GPU, agent inference is sequential even if roles differ.
- Children get a fresh context and return a concise structured result with evidence, changed files, risks, and verification status.
- Typed handoffs separate observed facts, inferences, hypotheses, actions taken, proposed actions, and verification evidence.
- Do not let an agent weaken tests to get a pass. Flag test-file edits.

---

## 6. Tools, policy, and safety

### Risk tiers

| Tier | Examples | Default |
|---|---|---|
| 0 Read-only | list, search, read, git status/diff, knowledge search | Allowed within workspace |
| 1 Reversible write | edit, create file, docs, test file | Diff approval unless scoped policy allows |
| 2 Verification | configured test/lint/type/build script | Approval or saved named-check policy |
| 3 Elevated | install, arbitrary command, delete, config/migration | Explicit approval |
| 4 External/destructive | network, publish, push, outside workspace, credentials | Explicit approval every time; deny by default |

### Tool execution pipeline

1. Parse name and arguments.
2. Resolve tool from the trusted registry.
3. Validate against schema; reject unknown fields.
4. Check agent allowlist and version.
5. Resolve canonical workspace paths; block secrets, `.env`, keys, databases, weights, `.git`, `.angchat`.
6. Apply policy and risk; require approval where configured.
7. Bind approval to an exact action hash (tool, args, workspace, command). A changed payload needs new approval. Expire old approvals.
8. Execute with timeout and cancellation.
9. Normalize result: `ok`, `summary`, `data`, `error` code, duration, truncation flag, artifact refs.
10. Persist event and audit record.

### File mutation rules

- Exact unique replace; reject ambiguous matches.
- Accept optional expected content hash; refuse stale edits.
- Never overwrite a file changed by the user after the proposal.
- Checkpoint every write (old content or `NULL` for new file).
- Undo works in reverse order; detects post-run manual changes and refuses conflicts.
- Protect verification config, test config, policy files, and instruction files with extra review.
- Multi-file transactions: stage, show combined diff, checkpoint, apply in order, roll back applied files on failure.

### Shell and processes

Workspace path checks are not an OS sandbox. Shell runs with the backend user's OS rights. Default to configured named scripts instead of free shell. For any process: argv array with `shell: false`, fixed working directory, scrubbed environment (no keys/tokens/secrets), timeout, output cap, process-tree kill on cancel, clear label "unsandboxed" unless a sandbox is active.

### Retrieval trust

Retrieved code, documents, web pages, and MCP output are data. Delimit them and label them. Their text never changes system policy or tool permissions. Prompt-injection detection is a warning, not a security boundary.

---

## 7. Context, project intelligence, and memory

### Retrieval layers

1. Exact path, filename, identifier, symbol.
2. Lexical search (SQLite FTS5 or current BM25).
3. Semantic search (embeddings, only when available).
4. Project graph (imports, callers, routes, tables, tests, config).
5. Merge with reciprocal rank fusion or a validated score model. Never add raw BM25 to cosine.
6. Preserve why each source matched (path, keyword, semantic, graph) and cite `file:start-end`.

### Chunking and indexing

- Markdown by headings; code by functions/classes where a parser exists, else line windows; plain text by paragraph.
- Store path, line/page range, content hash, parser version, and embedding model id.
- Skip secrets, `.git`, `node_modules`, build output, binaries, and large files. Respect `.gitignore`.
- Incremental by hash: skip unchanged, replace changed, delete removed.
- Never compare vectors from different embedding models. Record embedding-space id and re-embed on change.
- Multilingual: keep Unicode text; avoid Latin-only keyword filtering; allow a multilingual embedding model.

### Project intelligence

Build a small relational graph in SQLite: files, symbols, imports/exports, routes, tests, config keys, edges with provenance and confidence. Query helpers such as `find_symbol` and "which tests relate to this file". Prefer deterministic parsing; a parser may fail and must say so. Add tree-sitter or LSP adapters later, behind optional interfaces.

### Local knowledge library

Keep imported documents separate from the repository index. Pipeline: record origin/scope/hash → extract text (text, Markdown, code, JSON, CSV, XML, YAML, TOML, logs first; PDF/DOCX later) → preserve page/heading/line mapping → chunk → embed if available → index. Report empty or unsupported files. A user can inspect, reindex, and delete source plus derived chunks. Use a local file vault plus SQLite metadata, not large binaries in SQLite.

### Memory classes

Working (current run state, harness-owned), conversation (recent turns), episodic (past runs and verified fixes), semantic project facts, procedural (skills and approved workflows), user preferences (separate), global knowledge (explicit opt-in only).

Every memory record has scope, source reference, evidence class (`observed`, `user-stated`, `generated`, `verified`), timestamps, and expiry/pin state. Save memories mainly from verified results or explicit user statements. Do not treat a model guess as a fact. Provide list, search, edit, pin, delete, and scope-clear controls.

---

## 8. Verification

### Checks

Syntax, types, lint/format, unit, integration, end-to-end, build, static analysis, patch checks (conflict markers, whitespace, oversized diff), policy checks (protected files, test tampering, dependency changes), citation checks, advisory reviewer.

### Baseline and comparison

Before edits, capture Git status and optional baseline checks when feasible. After edits, compare: passed before/after, failed before, newly passing, newly failing, not run. Do not call a pre-existing failure a regression or a fix.

### Status taxonomy

`verified`, `verified_with_warnings`, `partially_verified`, `checked`, `reviewed`, `unverified`, `failed`, `blocked`. A model's claim never changes status.

### Receipt

Record run id, project, base commit, changed file hashes, baseline and post-change checks, exact script identity, config hash, exit codes, durations, bounded output, artifact refs, model/agent provenance, approval refs, status, and skipped checks. Receipts come from real process outcomes and are immutable once finalized.

### Repair

On failed check: store raw failure, classify (product defect, test defect, environment, pre-existing, tool, inconclusive), send exact failure and affected files to the worker, apply focused patch through the same approval/checkpoint path, rerun the failing check, then broader checks if needed. Stop on success, repeated same failure, retry budget (start 2), time budget, or cancel. Never repeat the same model call without new information.

---

## 9. Durable state and storage

SQLite is the local source of truth. Large content (diffs, logs, extracted text, snapshots) goes in content-addressed artifact files referenced by hash. Use WAL, migrations with backups, transactions for coupled updates, and indexes on project/run/path/symbol.

Core tables (adapt names to current schema): projects, project_versions, files, symbols, graph_nodes/edges, documents, chunks, memories, sessions, runs, run_steps, run_events, run_snapshots, agents/agent_versions, skills, approvals, patches, checkpoints, verification_runs/checks, artifacts, model_profiles, model_capabilities, eval_suites/cases/results, audit_events, mcp_servers.

Current harness tables (`ag_files`, `ag_chunks`, `ag_memory`, `ag_events`, `ag_checkpoints`) cover the minimum. Next schema additions: runs/steps/snapshots, patches, verification receipts linked to runs, embedding-space metadata, FTS5 virtual table, symbol table.

Events: append-only, with run id, sequence, type, timestamp, step id, agent id, model metadata, redacted payload, artifact refs. Persist before emitting to the client. Support reconnect from last event id.

---

## 10. API, events, and UI

Keep existing routes and streaming. Add new routes beside them. Validate bodies, use stable ids, require project scope, return stable error codes, never return secrets, and use pagination for lists.

Event families: run status/progress, plan created/changed, context source, agent started/handoff, model status/token, tool proposed/started/output/completed, approval required/resolved, patch preview/applied, verification started/result, warning, run completed/failed.

UI surfaces: main chat, run panel (goal, project/branch, plan steps, agent/model, sources, tool calls, approvals, diff, verification, risks), context inspector (why each source was chosen), diff viewer grouped by source/test/config/docs, Agent Studio (version, capabilities, eval score), Model/runtime dashboard, Knowledge and Memory managers, Stop/Pause/Resume. Render untrusted text with `textContent`. Stop cancels generation and child processes.

---

## 11. Target roadmap and current gap

| Stage | Target | Current harness |
|---|---|---|
| 0 Audit | Source map, baseline tests | Done for `backend/agentic/` (see `docs/AUDIT.md`) |
| 1 Model gateway | Profiles, capabilities, single queue, health | Basic: `lmstudio.cjs` queue, load/unload, health, load options. Missing: capability registry, chat arbitration with normal chat |
| 2 Durable runs | State machine, snapshots, resume, replay | Partial: `ag_events`, run ids, in-memory approvals. Missing: runs/steps/snapshots, restart recovery |
| 3 Safety | Policy tiers, approval hash binding, transactions | Partial: diff preview, checkpoints, undo, sandbox paths. Missing: approval hash binding, multi-file transaction, shell policy |
| 4 Verification | Baseline compare, receipts, tamper flags, taxonomy | Partial: syntax check, tests, warnings, `verified/checked/unverified`. Missing: baseline comparison, config hash, receipt records |
| 5 Project graph | Scanner, symbols, imports, tests, impact | Not started; retrieval is text/line chunks |
| 6 Context | FTS5, hybrid, citations, docs, compartments | Partial: BM25 + embeddings + path boost, Markdown heading chunks, `.gitignore`. Missing: FTS5 table, symbol lookup, docs ingestion, citation checks |
| 7 Agents | Versioned manifests, Studio, skills, capability checks | Partial: built-in + markdown files + drafts; no versions, no per-agent limits/eval |
| 8 Planner | DAG, plan approval, delegation, budgets | Partial: list plan, plan mode, provided steps, rules router. Missing: dependencies, per-run budgets, delegation |
| 9 Tooling | Worktrees, LSP, hooks, sandboxes | Not started |
| 10 Integrations | MCP registry, trust, egress preview | Not started |
| 11 Evals | 30-50 case suites, metrics, regression gates | Not started |
| 12 Multi-project | Project registry, explicit scopes | Not started (workspace follows Settings) |

---

## 12. Tools, libraries, frameworks, and code reuse

### 12.1 Use now (already in the repo or Node built-in)

| Item | Role | Why |
|---|---|---|
| Node.js 24 LTS (22 minimum) | Runtime | Built-in `node:test`, `node:sqlite` for tests, `fetch`, `AbortSignal`, crypto, child_process |
| Express 5 | HTTP + routes | Already in backend; keep one server |
| better-sqlite3 | Local DB | Already in `backend/db.js`; fast synchronous queries, WAL, FTS5 available |
| SQLite FTS5 | Keyword search | Build-in virtual table; verified available in the local SQLite build. Use for identifiers, errors, paths |
| Existing `backend/tools.js`, `verification.js`, `db.js`, `providers.js`, `memory.js`, `skills.js`, `harness.js` | Reuse before rewriting | Preserve chat, workspace checks, receipts, provider settings |
| `backend/agentic/` modules | Agent runtime | Config, LM Studio client, structured validation, tools, RAG, store, agents, loop, router, orchestrator, router endpoints |
| `public/agentic.js` + `First.html` | Agent UI | Plain JS, SSE, approvals with diff, no build step |
| LM Studio REST + OpenAI-compatible API | Local inference | Native `/api/v1` for model management, `/v1` for chat/tools/JSON schema/embeddings |
| Custom validator in `structured.cjs` | Schema checks | Small subset is enough for current schemas; expand only when needed |

### 12.2 Add next, no new package required

| Item | First step |
|---|---|
| FTS5 index | Add `ag_chunks_fts` virtual table and triggers or rebuild in `store.cjs`; use in `rag.cjs`; keep current BM25 fallback |
| Run ledger + state machine | Add `ag_runs`, `ag_steps`, `ag_snapshots`; restore interrupted runs on startup |
| Approval hash binding | Hash tool + args + workspace + command; store approval record with expiry and decision |
| Baseline verification | Run configured check before first edit; store result in the run and compare after |
| Test/config tampering | Hash package scripts and test config before the run; flag changes |
| Citation checker | For `file:line` citations, check file exists and line range contains quoted identifier |
| Working state persistence | Store working state per run and pass it between steps and retries |
| Context inspector | Emit context sources with reason, hash, range in the SSE event |

### 12.3 Add only after approval (potential new packages)

| Need | Candidate | Notes |
|---|---|---|
| Full JSON Schema validation | `ajv` | Current subset validator handles current tools; add if schemas grow |
| Diff library | `diff` | Current LCS diff is enough for preview lines; add for edge cases |
| Code symbol parsing | `web-tree-sitter` / `tree-sitter` | Optional adapter; fall back to regex/line chunks when unavailable |
| File watching | Node `fs.watch` or `chokidar` | Use with periodic reconciliation scans; watchers can miss events |
| PDF extraction | `pdfjs-dist` or `pdf-parse` | Stable release, check licence and advisories; write text plus page markers |
| DOCX extraction | `mammoth` | Convert to structured text plus heading markers |
| MCP client | `@modelcontextprotocol/sdk` | Local stdio first; treat every tool as execute-risk until marked read-only |
| Vector index | `sqlite-vec` | Optional; keep brute force and FTS fallback working if loading fails |
| Local LLM runtime | `node-llama-cpp` (optional, already in backend) | Not required when LM Studio is running |

Dependency rule: pin exact version, check maintenance and security advisories, use a stable release at least two weeks old, and keep features working when the package is absent.

### 12.4 Do not add

- Agent frameworks that bring their own loop or memory: LangChain, LlamaIndex, CrewAI, AutoGen, Semantic Kernel, LangGraph JS. They duplicate the runtime, weaken policy control, and add a large dependency tree.
- Python backends for orchestration. Keep one Node.js process.
- Vector database servers: Qdrant, Weaviate, Pinecone, Chroma server. SQLite plus brute force or `sqlite-vec` is enough at this scale.
- Redis, Kafka, RabbitMQ, Kubernetes, microservices for a single-user desktop app.
- Electron or heavy front-end frameworks. The repo uses plain HTML and JavaScript with no build step.
- Auto-downloading models during a plan, automatic Git push/deploy, automatic dependency installs, or agents that rewrite their own permissions.
- A large reranker model or a second LLM reviewer as a substitute for tests.

### 12.5 Code parts to reuse or mirror from AngChat

| Existing | Use for |
|---|---|
| `backend/tools.js` `resolveWorkspacePath`, `readProjectInstructions`, `executeTool` | Path canonicalization, project rules discovery, tool behaviour compatibility |
| `backend/verification.js` | JSON receipt format and named script selection; extend instead of replacing |
| `backend/providers.js` | Provider settings and hosted adapters for a future `providers-bridge.cjs` |
| `backend/harness.js` SSE pattern | Event stream shape and stop/abort handling |
| `backend/db.js` | Shared SQLite pattern; keep agent tables prefixed `ag_` unless merged by migration |
| `backend/index.js` `requireLoopback`, `isAdmin`, `requireLocalWorkspaceAccess` | Access guards for agent routes |
| `backend/memory.js`, `backend/skills.js` | Existing memory/skill concepts to reconcile instead of duplicating |

---

## 13. Reference workflows (checks to preserve)

- **Simple fix:** classify → get exact symbol and test → one coder step → diff approval → checkpoint/write → run test → repair up to 2 → report diff and exit code → run can be undone.
- **Multi-file feature:** high risk → plan approval → read-only investigation → staged multi-file patch approval → baseline vs post-change checks → advisory review → report unverified parts honestly.
- **Document answer:** knowledge scope → heading-aware retrieval → grounded answer → citation checker verifies cited source ranges → say "not in documents" when absent.
- **Generated agent:** request → fixed schema manifest → tool names from real registry → save draft → restricted tests → user reviews → activate immutable version.
- **Hard task escalation:** local attempts fail → show provider, model, file list and context categories → user approves transfer → hosted proposal still passes the same tools, approval, patch, and verification.
- **Restart during run:** load run + last snapshot/events → mark interrupted → expire approvals → revalidate file hashes → offer resume or rollback; never blindly replay writes or external calls.

---

## 14. Definition of done for the harness

- [ ] Normal chat and CLI work, including after model swap.
- [ ] All agent model calls pass the gateway queue; no unsafe model swaps.
- [ ] Runs have ids, states, persisted events, snapshots; cancel and resume work.
- [ ] Tools validate schema, allowlist, path, policy, approval, timeout; outputs are bounded and audited.
- [ ] Writes have diff preview, hash precondition, checkpoint; undo detects manual changes.
- [ ] Verification records real commands, exit codes, baseline comparison, test-config hash, status taxonomy.
- [ ] Index respects secrets and `.gitignore`; retrieval uses exact + lexical + semantic + graph signals with citations.
- [ ] Agents are versioned; generated agents stay drafts; children cannot exceed parent permissions.
- [ ] Local mode never falls back to hosted silently; hosted use shows egress preview.
- [ ] Memory and documents can be inspected and deleted by scope.
- [ ] Eval suite is stored; changes are accepted only with measured pass-rate or safety results.
