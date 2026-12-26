# Phase 0 audit

Read on 26 December 2026: `backend/index.js`, `backend/harness.js`, `backend/tools.js`, `backend/providers.js`, `backend/inference.js`, `backend/db.js`, `backend/models.js`, `public/First.html`.

## Module system

CommonJS (`.js` with `require`/`module.exports`) in the backend. The new harness uses `.cjs` files for the same reason. `cloudflare/worker.js` is an ES module, unrelated to the backend.

## Database

- Library: `better-sqlite3` (synchronous `prepare().run()/all()/get()`), opened in `backend/db.js`.
- File: `CHAT_DB_PATH` or `backend/chat.db`, WAL mode.
- Exports: `{ db, prepareStatement, async query(sql, params), async get(sql, params) }`.
- Adapter for the new harness: `fromSyncDb(db)` from `backend/agentic/store.cjs`. The agentic harness opens its own file at `AGENTIC_DB` (default `~/.angchat/agentic.db`) so index data and events stay out of the repository and out of the chat database.

## Auth

- `express-session` cookie session (`req.session.userId`, `req.session.role`).
- `isAuthenticated`, `isAdmin` in `backend/index.js`.
- Local-only guards: `isLoopbackRequest`, `isTrustedCloudflareRequest`, `isTrustedLocalRequest`, `requireLoopback`, `requireLocalWorkspaceAccess`.
- Agent mode guard: `requireAgenticAccess` in `backend/index.js` allows loopback requests whose host is `localhost`/`127.0.0.1`, or a signed-in admin user.

## Existing agent loop

`backend/harness.js` (`runHarness`) runs up to 24 rounds. It loads session history from SQLite, builds a system prompt from `context.js` (memory, skills, project instructions), calls `completeTurnWithFallback` from `providers.js`, streams `token` events over SSE, parses native tool calls or XML `<tool_call>` blocks, runs `executeTool` from `tools.js`, and appends tool results to the message list. It stores messages in the `messages` table and writes optional traces and verification receipts.

`backend/tools.js` has 18 tools including `run_command`, `bash`, `write_file` (overwrite), `edit_file`, `patch_file`, `verify_project`, `git_status`, `git_diff`. Code mode has a shell. The new harness deliberately keeps 7 tools and approves writes and execution.

## Overlap and conflict

- No file name conflict: new code is under `backend/agentic/` and `public/agentic.js`.
- Table names are prefixed `ag_`; the new database is separate.
- Both loops can call models. Normal chat keeps its provider settings and `runHarness`. Agent mode uses LM Studio directly through `lmstudio.cjs`.
- `lmstudio.cjs` unloads other loaded LM Studio language models to free VRAM. This does not touch AngChat's in-process or `llama-server` runtime. If AngChat Settings is pointed at the same LM Studio server, an agent run can swap the model that chat is using.
- Workspace: the agentic router follows `getWorkspaceDir()` from `tools.js` unless `AGENTIC_WORKSPACE` is set. Changing the project in Settings updates agent mode.

## Integration edits made

1. `backend/index.js`: require `better-sqlite3`, `agentic/config.cjs`, `agentic/index.cjs`, `agentic/store.cjs`; add `requireAgenticAccess`; open the agentic database; mount `/api/agentic`; update `agenticConfig.workspace` when the project changes (unless `AGENTIC_WORKSPACE` is set).
2. `public/First.html`: load `agentic.js`, add an "Agent mode" checkbox, route Send to the agent UI when it is on. Normal chat is unchanged when it is off.
3. `backend/package.json`: add syntax checks for the agentic files and a `test:agentic` script.
4. `.gitignore`: ignore `/.angchat/`.

## Not run here

`backend/node_modules` is not installed in this environment, so the Express route was only syntax-checked. The agentic unit tests run with Node built-ins (`node:sqlite`).
