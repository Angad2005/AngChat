# Agent mode setup

Agent mode adds a local harness on top of AngChat. It talks to LM Studio, plans steps, calls a small set of approved tools, indexes the selected project, verifies changes with your test command, and escalates to a second model on the last retry.

The full target architecture, subsystem contracts, roadmap, and the list of tools and libraries to use or avoid are in [`docs/ARCHITECTURE.md`](ARCHITECTURE.md). Read that reference before building new harness features.

## 1. LM Studio

```bash
lms server start
lms get qwen/qwen3.5-4b
lms get qwen/qwen3.5-9b                 # optional heavy model
lms load --estimate-only qwen/qwen3.5-4b --context-length 8192
lms load text-embedding-nomic-embed-text-v1.5 --gpu off
curl http://127.0.0.1:1234/api/v1/models # copy the exact "key" values
```

## 2. `backend/.env`

```ini
LMSTUDIO_URL=http://127.0.0.1:1234
LM_API_TOKEN=
MODEL_MAIN=qwen/qwen3.5-4b
MODEL_HEAVY=qwen/qwen3.5-9b
MODEL_EMBED=text-embedding-nomic-embed-text-v1.5
AGENTIC_WORKSPACE=C:/path/to/the/project
AGENTIC_DB=C:/Users/you/.angchat/agentic.db
AGENTIC_TEST_CMD=node --test
```

If `AGENTIC_WORKSPACE` is not set, agent mode uses the project selected in AngChat Settings. Set `roles.escalation` to `null` in `backend/agentic/config.cjs` if the heavy model does not fit in your memory.

## 3. Checks and smoke test

```bash
node scripts/check-versions.cjs
node scripts/smoke.cjs                       # needs LM Studio running
node --test test/agentic.test.cjs
```

## 4. Use

1. Start AngChat: `npm start`.
2. Open `http://127.0.0.1:3000` and select your project folder in Settings.
3. Tick **Agent mode** in the composer and send a task.
4. Approve writes and test runs in the confirm dialog.
5. Stop cancels the run and denies pending approvals.

Run `POST /api/agentic/index` once (or `/api/agentic/index` from the console) after files change to refresh document search.

## API

| Method and path | Body | Result |
|---|---|---|
| `GET /api/agentic/models` | | LM Studio model list |
| `POST /api/agentic/index` | `{}` | `{files, changed}` |
| `GET /api/agentic/agents` | | Active agents |
| `POST /api/agentic/agents/generate` | `{request}` | Draft agent |
| `POST /api/agentic/agents/:name/activate` | `{}` | `{ok}` |
| `GET /api/agentic/health` | | LM Studio health |
| `GET /api/agentic/memory` | | Saved task memories |
| `DELETE /api/agentic/memory/:id` | | Delete one memory |
| `POST /api/agentic/run` | `{task, planOnly?, steps?, history?}` | Event stream |
| `POST /api/agentic/approve` | `{id, allow}` | `{ok}` |
| `POST /api/agentic/runs/:id/undo` | `{}` | `{restored, conflicts}` |

## What the harness does now

- **Rule-based router**: clear questions go straight to `explorer` without a planner call. Edit, multi-file and design requests use the planner.
- **Approval diff preview**: write approvals include a unified diff.
- **Checkpoints and undo**: every write saves the old file in `ag_checkpoints`. Undo restores files in reverse order. It refuses files that changed by hand after the run.
- **Project rules**: `AGENTS.md` in the workspace root is read into each prompt, capped at 2000 characters.
- **Working state**: the loop keeps goal, done steps, changed files and last error in a small JSON block, so trimmed history keeps the key facts.
- **Plan mode**: send `planOnly: true`, or type `/plan <task>` in the chat box, to get a plan without running it. Send your own `steps` array to run a plan you edited.
- **Chat commands in Agent mode**: `/index`, `/undo`, `/plan <task>`.
- **Stronger checks**: changed JavaScript files get `node --check`. Warnings appear for test-file edits, large diffs and many files. Final status is `verified`, `checked`, or `unverified`.
- **Git baseline**: pre-existing dirty files are recorded in the context event.
- **Retrieval**: Markdown chunks follow headings. Search adds an exact path boost to BM25 and embeddings. `.gitignore` rules are respected.
- **Stale edit guard**: `read_file` shows the file hash. `edit_file` accepts optional `expected_hash` and refuses if the file changed.

## Safety notes

- Agent routes are local-only or admin-only, and reject cross-origin POSTs.
- Writes and `run_tests` always need approval. `run_tests` runs code in the workspace, including code the model just edited.
- `.env`, databases, keys, weights, `.git` and `.angchat` are blocked from tools and indexing.
- `ag_events` and `~/.angchat/agentic.db` can contain source code. Protect the file.
- Commit with Git before a run. Undo restores the agent's own patch only; check `conflicts` in the result.
