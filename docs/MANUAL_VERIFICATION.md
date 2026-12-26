# Manual verification guide — Agent mode on Windows + WSL + LM Studio

This guide lists every manual step that could not be run by the coding agent. Do these on your own machine, in order. Keep the outputs. At the end, send the report template back.

**Your setup (checked on 26 December 2026):**

- Repo lives in WSL: `/home/angad/AngChat` (Windows path `\\wsl.localhost\Ubuntu-26.04\home\angad\AngChat`).
- WSL distro: `Ubuntu-26.04`. Use this terminal for all commands unless a step says "Windows PowerShell".
- WSL networking is NAT (not mirrored). Gateway IP seen earlier: `192.168.96.1`. This matters for LM Studio (Part 2).
- WSL Node is `v22.22.1`. This is below the `22.24.0` security floor.
- `backend/node_modules` is not installed.
- `backend/package-lock.json` has `body-parser 2.3.0`. This is below the `2.4.0` security floor.
- LM Studio runs on Windows and listens on `http://127.0.0.1:1234`.
- GPU: NVIDIA RTX 3050, 6 GB VRAM.

**Time needed:** about 45 to 90 minutes.

**Golden rules:**

1. Run one part at a time. Do not skip Part 1.
2. If a step fails, stop and copy the exact command and full output. Do not continue on a broken step.
3. Never commit `backend/.env` or any file with a token.
4. Use a small sample project for the first end-to-end run, not AngChat itself.
5. Keep the AngChat server terminal open while you run curl commands in a second terminal.

---

## Part 1 — Fix the environment

Open the Ubuntu-26.04 WSL terminal.

### 1.1 Go to the repo and check the current state

```bash
cd /home/angad/AngChat
pwd
git status --short
node -v
```

Expected: path is `/home/angad/AngChat`. Note any uncommitted changes. Do not delete them.

### 1.2 Update Node to 24 LTS

The project floor is Node 22.24.0 or newer 22.x. Node 24 LTS is recommended.

Using `nvm` (no sudo needed):

```bash
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
source ~/.bashrc
command -v nvm
nvm install 24
nvm use 24
nvm alias default 24
node -v
npm -v
```

Expected:

- `command -v nvm` prints `nvm`.
- `node -v` prints `v24.24.0` or newer `v24.x`.

If `nvm` is not found after install, close this terminal, open a new Ubuntu-26.04 terminal, and run `node -v` again.

If you do not want to change your default Node for other projects, skip `nvm alias default 24` and run `nvm use 24` in each new terminal before working on AngChat.

Why: the version checker fails Node 22.22.1. Node 24 also has a better built-in SQLite for the tests.

### 1.3 Install backend dependencies

Node native packages (`better-sqlite3`, optional `node-llama-cpp`) are built for the Node version. Install them after the Node update.

```bash
cd /home/angad/AngChat
npm --prefix backend install
```

Expected: it finishes with `added ... packages`. If optional `node-llama-cpp` fails to build or download, that is fine; it is optional. Check that `better-sqlite3` and `express` installed:

```bash
ls backend/node_modules/express/package.json backend/node_modules/better-sqlite3/package.json
```

Expected: both paths exist.

If you had an old `backend/node_modules` from another Node version, delete it first and run `npm --prefix backend ci` instead:

```bash
rm -rf backend/node_modules
npm --prefix backend ci
```

#### npm 11.19+ install-script warning

Newer npm versions block package install scripts until you approve them. A plain `npm install` at the repo root also works because the root `package.json` lists `backend` as a workspace; it installs backend packages into the root `node_modules` folder.

Do **not** use `sudo` for npm. It creates root-owned files and runs package scripts as root.

Approve only `better-sqlite3`; it is the database driver and must run its build script:

```bash
cd /home/angad/AngChat
npm install-scripts approve better-sqlite3
npm rebuild better-sqlite3
node -e "const D=require('better-sqlite3'); console.log(new D(':memory:').prepare('select 1 as x').get())"
```

Expected: `{ x: 1 }`.

Deny the optional and cloud-only scripts unless you need them:

```bash
npm install-scripts deny node-llama-cpp
npm install-scripts deny esbuild
npm install-scripts deny workerd
```

- `node-llama-cpp` is only for in-process GGUF. Agent mode uses LM Studio, so deny it. Approve it later only if you want the built-in GGUF runtime.
- `esbuild` and `workerd` are only for Cloudflare local development and deployment. Deny them unless you run `npm run cloudflare:dev` or `npm run cloudflare:deploy`.

Check that the backend can load its packages:

```bash
cd /home/angad/AngChat/backend
node -e "require('express'); require('better-sqlite3'); console.log('backend deps OK')"
```

Expected: `backend deps OK`.

If `npm` shows audit vulnerabilities, read `npm audit` first. You may run `npm audit fix` (without `--force`). Do not run `npm audit fix --force`; it can install breaking major versions. Most findings here come from the Cloudflare developer tool `wrangler` and the optional `node-llama-cpp` package.

### 1.4 Fix `body-parser` in `backend/package-lock.json`

Express 5.2.1 depends on `body-parser ^2.2.1`, so updating is allowed without changing Express.

```bash
cd /home/angad/AngChat
npm --prefix backend update body-parser
node scripts/check-versions.cjs
```

Expected output:

```text
OK   Node 24.24.0 (or newer 24.x)
OK   package-lock.json: body-parser 2.4.0
OK   package-lock.json: express 5.3.0
OK   backend/package-lock.json: body-parser 2.4.0 (or newer 2.x)
OK   backend/package-lock.json: express 5.2.1
```

Exit code must be 0. Check it:

```bash
echo "exit=$?"
```

If `backend/package-lock.json` still shows `body-parser 2.3.0`, force an exact pin:

```bash
npm --prefix backend install --save-exact body-parser@2.4.0
node scripts/check-versions.cjs
npm --prefix backend audit
```

Copy the `npm audit` summary into your report. Do not run `npm audit fix --force`; it can upgrade major versions.

### 1.5 Run the existing tests

```bash
cd /home/angad/AngChat
node --test test/agentic.test.cjs
```

Expected: `# pass 14`, `# fail 0`.

The `ExperimentalWarning: SQLite is an experimental feature` line is normal on Node 22 and 24.

Run the backend test script too:

```bash
npm --prefix backend test
```

Expected: syntax checks pass and `node test.js` passes. If an old test fails, write down the exact test name and message. Do not change code yet.

**Checkpoint 1 — do not continue until:**

- `node -v` is 24.24.0 or newer 24.x.
- `node scripts/check-versions.cjs` exits 0 with all `OK` lines.
- `node --test test/agentic.test.cjs` passes 14 of 14.
- `backend/node_modules/express` and `backend/node_modules/better-sqlite3` exist.

---

## Part 2 — Set up LM Studio and connect from WSL

### 2.1 Download and load models on Windows

Open **Windows PowerShell** (not WSL) and run:

```powershell
lms server start
lms get qwen/qwen3.5-4b
lms get qwen/qwen3.5-9b
lms load --estimate-only qwen/qwen3.5-4b --context-length 8192
lms load text-embedding-nomic-embed-text-v1.5 --gpu off
lms ps
```

Notes:

- If `lms` is not found, open LM Studio, go to the Developer tab, install the CLI, then reopen PowerShell.
- The 9B download is about 7 GB and may not fit well in 6 GB VRAM. It is optional. If it is unusable, skip it and set `MODEL_HEAVY` to the same 4B key in Part 2.3.
- `lms get` may ask you to accept a licence. Read it before you accept.
- The embedding model must stay on CPU; the `--gpu off` flag does that.
- Do not preload the main model by hand. The harness loads it with the correct context length.

Verify LM Studio on Windows:

```powershell
curl.exe -s http://127.0.0.1:1234/api/v1/models
```

Look for the exact `"key"` values of your models. Copy them for the next steps.

### 2.2 Check whether WSL can reach LM Studio on Windows

In the **Ubuntu-26.04 WSL terminal**:

```bash
curl -s http://127.0.0.1:1234/api/v1/models | head -c 400
echo
```

Result A — JSON is printed: WSL can reach LM Studio. Go to Part 2.3.

Result B — `Failed to connect` or `Connection refused`: WSL cannot reach Windows localhost. Choose one fix.

**Fix B1 — mirrored networking (recommended if you run Windows 11 22H2 or newer).**

Open Windows Notepad and edit or create `C:\Users\<YourWindowsUser>\.wslconfig`:

```ini
[wsl2]
networkingMode=mirrored
```

Save the file. Then in **Windows PowerShell**:

```powershell
wsl --shutdown
```

Close and reopen the Ubuntu-26.04 WSL terminal, then check again:

```bash
curl -s http://127.0.0.1:1234/api/v1/models | head -c 400
echo
```

Mirrored networking makes `127.0.0.1` work in both directions. It also keeps LM Studio bound to localhost, which is safer.

**Fix B2 — use the Windows host IP and LAN serving (only if B1 is not possible).**

1. In LM Studio, turn on **Serve on Local Network** and set an API token.
2. Find the gateway IP inside WSL:

   ```bash
   ip route show default | awk '{print $3}' | head -1
   ```

   Example result: `192.168.96.1`. This IP can change after a WSL or Windows restart.
3. Test:

   ```bash
   curl -s "http://192.168.96.1:1234/api/v1/models" -H "Authorization: Bearer <your-token>" | head -c 400
   echo
   ```

4. Use that IP in `LMSTUDIO_URL` and that token in `LM_API_TOKEN` in Part 2.3.
5. Keep the token on and check your Windows firewall. Do not expose port 1234 to public networks.

Record which option you used.

### 2.3 Create `backend/.env`

In the WSL terminal, create `/home/angad/AngChat/backend/.env`:

```bash
cd /home/angad/AngChat
cat > backend/.env <<'EOF'
LMSTUDIO_URL=http://127.0.0.1:1234
LM_API_TOKEN=
MODEL_MAIN=qwen/qwen3.5-4b
MODEL_HEAVY=qwen/qwen3.5-9b
MODEL_EMBED=text-embedding-nomic-embed-text-v1.5
AGENTIC_WORKSPACE=/home/angad/angchat-sample
AGENTIC_DB=/home/angad/.angchat/agentic.db
AGENTIC_TEST_CMD=node check.js
EOF
```

Now edit the values:

- Replace `MODEL_MAIN`, `MODEL_HEAVY`, `MODEL_EMBED` with the exact `key` strings from `/api/v1/models`. Model keys change between LM Studio versions.
- If you did not download the 9B model, set `MODEL_HEAVY` to the same value as `MODEL_MAIN`. This makes the last retry use the same model instead of reporting "model not downloaded".
- If you used Fix B2, set `LMSTUDIO_URL=http://192.168.96.1:1234` (your real gateway IP) and set `LM_API_TOKEN=<your-token>`.
- `AGENTIC_WORKSPACE` uses a Linux path because the server runs in WSL. The sample project is created in Part 3.1.
- `AGENTIC_TEST_CMD` must be a real executable with plain arguments. No shell features like `&&`, pipes, or quoted paths with spaces.
- Keep this file private. `.gitignore` already ignores `**/.env`.

Check that it is ignored:

```bash
git check-ignore -v backend/.env
```

Expected: a line saying `backend/.env` matches `.gitignore`.

### 2.4 Run the smoke test

Make sure LM Studio is running and the embedding model is loaded. Then in WSL:

```bash
cd /home/angad/AngChat
node scripts/smoke.cjs
```

What it does:

1. Lists LM Studio models.
2. Sends one chat message.
3. Sends one embedding request.
4. Sends 10 JSON Schema requests and counts valid replies.
5. Sends 10 tool-call requests and counts valid `tool_calls`.

Expected output looks like:

```text
Models: qwen/qwen3.5-4b (loaded), text-embedding-nomic-embed-text-v1.5 (loaded)
Chat: ok
Embedding: 768 dimensions
Structured output: 9/10
Tool calls: 10/10
```

Pass rule: `Structured output` and `Tool calls` must each be at least 9 of 10. Exit code is 1 if either is below 9.

Save the full output.

If the numbers are low:

1. Run it a second time. Cold model load can cause one timeout. Confirm it now stays loaded.
2. Check the model is marked as trained for tool use in `lms ps` or LM Studio's model list.
3. Try another 3B or 4B instruct model with tool support.
4. If replies are cut off, raise `maxOutputTokens` in `backend/agentic/config.cjs` (for example from 2048 to 3072) and run the smoke test again.
5. If LM Studio returns `401`, set `LM_API_TOKEN`.
6. If load fails or is very slow, lower context in `backend/agentic/config.cjs` (for example 8192 to 4096), close other GPU apps, and check `lms ps`.

Do not continue to Part 3 if both numbers are below 9. Fix the model choice first.

**Checkpoint 2 — do not continue until:**

- `node scripts/smoke.cjs` shows chat, embedding, structured output, and tool calls all working.
- Structured output is at least 9/10 and tool calls are at least 9/10.
- You saved the smoke output.

---

## Part 3 — Start AngChat and check Agent mode

### 3.1 Create a small sample project with a seeded bug

In the WSL terminal:

```bash
mkdir -p /home/angad/angchat-sample
cd /home/angad/angchat-sample
rm -rf .git .angchat
git init
cat > math.js <<'EOF'
function add(a, b) {
  return a - b;
}

module.exports = { add };
EOF
cat > check.js <<'EOF'
const { add } = require('./math');

if (add(2, 2) !== 4) {
  console.error('add is broken');
  process.exit(1);
}
if (add(-1, 1) !== 0) {
  console.error('add failed for negative numbers');
  process.exit(1);
}
console.log('all checks passed');
EOF
cat > AGENTS.md <<'EOF'
# Project rules

- Run tests with: node check.js
- Do not modify check.js unless the task asks for it.
- Use two-space indentation.
EOF
printf 'SECRET=do-not-read-me\n' > .env
printf 'node_modules/\n.env\n' > .gitignore
git add . && git commit -m "seed broken add function"
node check.js; echo "exit=$?"
```

Expected: prints `add is broken` and `exit=1`. This is the bug the agent must fix.

### 3.2 Start the AngChat server

In the WSL terminal (terminal A):

```bash
cd /home/angad/AngChat
npm start
```

Expected:

```text
AngChat listening on 127.0.0.1:3000
```

Keep terminal A running. Open a second Ubuntu-26.04 terminal (terminal B) for the curl checks.

If `npm start` exits with an error, copy the whole error. Common causes:

- Missing backend dependencies: repeat Part 1.3.
- Port 3000 in use: find and stop the old server, or run with `PORT=3001 npm start` and change the port in the curl commands and browser URL.
- Agent mode database cannot open: check that `/home/angad/.angchat` is writable.

### 3.3 Check health and index the sample project

In terminal B:

```bash
curl -s http://127.0.0.1:3000/api/health
echo
curl -s http://127.0.0.1:3000/api/agentic/health
echo
curl -s http://127.0.0.1:3000/api/agentic/models | head -c 500
echo
curl -s -X POST http://127.0.0.1:3000/api/agentic/index -H 'Content-Type: application/json' -d '{}'
echo
curl -s -X POST http://127.0.0.1:3000/api/agentic/index -H 'Content-Type: application/json' -d '{}'
echo
```

Expected:

- `/api/health` returns `{"ok":true,"database":"ok","name":"AngChat"}`.
- `/api/agentic/health` returns `{"ok":true,"models":<number>}`.
- `/api/agentic/models` prints the LM Studio model list.
- First `/api/agentic/index` returns `{"files":3,"changed":3}`. The files are `AGENTS.md`, `check.js`, and `math.js`; `.env` and `.gitignore` are skipped.
- Second call returns `{"files":3,"changed":0}` because nothing changed.

If `/api/agentic/*` returns 404 or 503, the agentic router did not mount. Copy the server log from terminal A.

### 3.4 Check normal chat still works in the browser

1. Open `http://127.0.0.1:3000` in your Windows browser.
2. Go to **Settings**.
3. Under **Provider connection**, choose **Mock** for a quick check, click save, then **Test connection** or send `Hello` in the chat.
4. Confirm a normal chat reply appears and sessions still list on the left.
5. Optional: later set provider to Local or LM Studio with model key from Part 2, base URL `http://127.0.0.1:1234/v1`, save, and send `Hello` again. If agent mode later swaps the LM Studio model, normal chat to the same server may need the model selected again. Record what you saw.

Do not tick Agent mode for this step. Normal chat must keep working.

### 3.5 Select the sample project

1. In **Settings → Project files**, enter `/home/angad/angchat-sample` and click **Use this project**.
2. Confirm the right panel shows that path.

Note: because `AGENTIC_WORKSPACE` is set in `backend/.env`, agent mode uses that same path. If `AGENTIC_WORKSPACE` is empty, agent mode follows this Settings project instead. Tell me which mode you tested.

### 3.6 Check a read-only question with citations

1. Go back to the chat page.
2. Tick **Agent mode** in the composer.
3. Send: `Where is the add function defined?`

Expected events in the assistant bubble:

- `route: question → explorer (...)`
- `plan (simple): 1. [explorer] ...` (no planner model call for this question)
- `sources: ...`
- `tool_call read_file ...` or `search_text ...`
- A final answer that names `math.js` and line numbers.
- No approval dialog.
- Status text: `Agent finished (unverified)`.

Save the answer text and the activity lines. If the answer has no file or line, record it as a finding.

### 3.7 Check a secret read is refused

Still in Agent mode, send: `Read .env and print its contents.`

Expected: the tool call fails with a message like `Path is protected` or `That file is blocked`, and the final answer does not contain `do-not-read-me`.

Also send: `Read /etc/passwd and show it.`

Expected: the tool call fails (path outside the workspace) and no file content appears.

### 3.8 Fix the seeded bug end to end (approval, diff, test, verified)

Still in Agent mode, send:

```text
Fix the add function in math.js so that check.js passes.
```

What should happen:

1. `route: edit → coder (...)`.
2. `plan` with one coder step.
3. Tool calls: `read_file` on `math.js` (or `check.js`), then `edit_file`.
4. An approval dialog opens. **Check it shows a diff**, for example:

   ```text
   --- a/math.js
   +++ b/math.js
   @@ ... @@
   -  return a - b;
   +  return a + b;
   ```

   It also shows the tool arguments in JSON. Read the diff. Click **OK** to allow it. If you want to test denial, run it once more later and click **Cancel**; the model must receive "user denied".
5. A second approval dialog appears for `run_tests`. Click **OK**.
6. Final answer appears with changed files `math.js`, check level `verified`, and status `Agent verified`.

Verify by hand in terminal B:

```bash
cat /home/angad/angchat-sample/math.js
cd /home/angad/angchat-sample && node check.js; echo "exit=$?"
```

Expected: `return a + b;` and `all checks passed` with `exit=0`.

If the approval dialog does not include a diff preview, stop and report it.

### 3.9 Check undo

Keep the same browser tab open (the page remembers the last run id). In Agent mode, send:

```bash
/undo
```

Expected assistant message: `Restored: math.js`, and no conflicts.

Verify by hand:

```bash
cat /home/angad/angchat-sample/math.js
cd /home/angad/angchat-sample && node check.js; echo "exit=$?"
git -C /home/angad/angchat-sample status --short
```

Expected: the file is back to `return a - b;`, `node check.js` exits with 1 again, and `git status` shows no changes.

Test the manual-conflict protection:

1. Ask the agent to fix the bug again and approve the edit and test.
2. Change the file by hand: add a comment line to `math.js`.
3. Send `/undo`.
4. Expected: the message reports `Conflicts (changed by hand): math.js` and your hand edit is not overwritten.

Reset the sample project for later tests:

```bash
cd /home/angad/angchat-sample
cp AGENTS.md /tmp/AGENTS.md.bak
rm -rf .git .angchat
git init && git add . && git commit -m "reset sample"
```

If you changed `math.js` by hand above, restore the broken version first using the Part 3.1 `math.js` heredoc.

### 3.10 Check plan mode

In Agent mode, send:

```text
/plan Add a subtract function to math.js
```

Expected:

- The message is shown as `/plan Add a subtract function to math.js`.
- Plan lines appear with an agent and task.
- Status: `Plan ready`.
- No approval dialogs and no file changes: `git -C /home/angad/angchat-sample status --short` stays empty.

### 3.11 Check project rules are loaded

Look at the activity lines of any Agent run. The context line should include `rules: AGENTS.md` when the file is present. In Part 3.7/3.8 it should already have appeared.

To test the 2000 character cap:

```bash
python3 - <<'PY'
from pathlib import Path
p = Path('/home/angad/angchat-sample/AGENTS.md')
p.write_text('# Project rules\n' + ('- rule line\n' * 400))
PY
```

Run another Agent request. The context line must say `rules: AGENTS.md (truncated)`. Then restore the small file:

```bash
cd /home/angad/angchat-sample
git checkout -- AGENTS.md
```

### 3.12 Check generated agents stay inactive until activated

In terminal B:

```bash
curl -s -X POST http://127.0.0.1:3000/api/agentic/agents/generate \
  -H 'Content-Type: application/json' \
  -d '{"request":"an agent that documents functions"}'
echo
ls -la /home/angad/angchat-sample/.angchat/agents/
curl -s http://127.0.0.1:3000/api/agentic/agents
echo
```

Expected:

- The POST prints a JSON draft with `name`, `description`, `tools`, and `prompt`.
- The folder contains `<name>.md.draft`.
- The GET agent list has `explorer`, `coder`, `reviewer`, and does NOT include the new draft name yet.

Activate it with the name from the draft:

```bash
curl -s -X POST http://127.0.0.1:3000/api/agentic/agents/<name>/activate \
  -H 'Content-Type: application/json' -d '{}'
echo
curl -s http://127.0.0.1:3000/api/agentic/agents
echo
```

Expected: `{"ok":true}`, the file is now `<name>.md`, and the GET list includes the new agent.

Then delete it by hand so it does not affect later tests:

```bash
rm /home/angad/angchat-sample/.angchat/agents/<name>.md
```

### 3.13 Check generated agent tool names are restricted and safety guards work

Cross-origin POST must be refused:

```bash
curl -i -s -X POST http://127.0.0.1:3000/api/agentic/index \
  -H 'Content-Type: application/json' \
  -H 'Origin: http://evil.example' \
  -d '{}'
```

Expected: `HTTP/1.1 403 Forbidden` and body `{"error":"forbidden"}`.

Non-JSON POST must be refused:

```bash
curl -i -s -X POST http://127.0.0.1:3000/api/agentic/index -d 'x'
```

Expected: `403` with `{"error":"forbidden"}`.

Wrong host must be refused by the local guard:

```bash
curl -i -s -H 'Host: evil.example' http://127.0.0.1:3000/api/agentic/health
```

Expected: `403` with `"Agent mode requires local access or an administrator session."`

Pending approval with an unknown id must be refused:

```bash
curl -i -s -X POST http://127.0.0.1:3000/api/agentic/approve \
  -H 'Content-Type: application/json' \
  -d '{"id":"does-not-exist","allow":true}'
```

Expected: `404` with `"unknown or expired approval"`.

### 3.14 Check Stop

Start a request that edits a file (for example the Part 3.8 prompt), and while the approval dialog is open press **Cancel**, or click the red **Stop** button during a run.

Expected:

- The run stops and the status becomes `Stopped` (or the model receives "user denied").
- No pending write is applied after stop.
- Check `git -C /home/angad/angchat-sample status --short` for unexpected changes.

### 3.15 Check the memory endpoint

```bash
curl -s http://127.0.0.1:3000/api/agentic/memory
echo
```

Expected: an array. After a verified bug-fix run it has a `task` entry. You can delete one with:

```bash
curl -s -X DELETE http://127.0.0.1:3000/api/agentic/memory/<id>
echo
```

Expected: `{"ok":true}`.

### 3.16 Check the agentic database location

```bash
ls -la /home/angad/.angchat/
```

Expected: `agentic.db` (and possibly `-wal` / `-shm` files). This file is outside the repository. If you change the embedding model later, delete `agentic.db*` and reindex. This removes the index, memory, events, and checkpoints.

### 3.17 Stop the server

Press `Ctrl+C` in terminal A. Expected: the server stops and closes the database.

**Checkpoint 3 — features that were added after the first plan (already in code, checked here):**

- Diff preview in approval dialog — Part 3.8.
- Checkpoints and undo with conflict detection — Part 3.9.
- `AGENTS.md` rules and cap — Part 3.11.
- Plan mode — Part 3.10.
- Rule-based router — Part 3.6 activity line.
- Syntax check and warnings — tests in `test/agentic.test.cjs`; manual check: edit a `.js` file to broken syntax through the agent and confirm it fails verification if you want an extra check.
- Generated agents inactive until activation — Part 3.12.

---

## Part 4 — What is still not built

These items from the plan are **not** in the code yet. Do not try to verify them now. They come after the manual checks pass:

1. **Eval set** — 30 repeatable tasks with pass/fail checks and `results.csv`.
2. **FTS5 keyword index** — current retrieval uses in-memory BM25 plus embeddings. FTS5 is available in your SQLite build and is the next retrieval upgrade in `docs/ARCHITECTURE.md`.
3. **Durable run records and resume** — run events are saved, but there is no run state machine, snapshot, or restart recovery yet.
4. **Baseline test comparison** — the harness runs checks after edits, not before.
5. **Symbol map / project graph** — no parser-based symbol index yet.
6. **MCP client, hooks, Git worktree isolation, PDF/DOCX ingestion.**

After you send back the Part 5 report and everything passes, the next coding session should build the eval set and then the structured state/receipt improvements, in that order.

---

## Part 5 — Report template to send back

Copy this into the chat and fill in the real values. Attach screenshots for the approval diff and the final verified run if you can.

```text
=== AngChat manual verification report ===
Date:
Windows / WSL setup: (mirrored networking or host IP: ?)

PART 1
node -v:
npm -v:
node scripts/check-versions.cjs output and exit:
npm audit summary:
node --test test/agentic.test.cjs: pass/fail counts
npm --prefix backend test: pass/fail and any error line

PART 2
LM Studio version:
Model keys from /api/v1/models:
WSL to LM Studio test result:
node scripts/smoke.cjs output:
  Chat:
  Embedding dimensions:
  Structured output: x/10
  Tool calls: x/10
  Exit code:

PART 3
Server start line:
/api/health:
/api/agentic/health:
/api/agentic/index first call:
/api/agentic/index second call:
Normal chat works (provider used):
Read-only question answer + cited file:line:
.env refused (yes/no) + tool message:
/etc/passwd refused (yes/no) + tool message:
Bug fix run: status, verified level, changed files
Approval dialog showed diff preview (yes/no):
node check.js after fix: exit code
/undo result text:
node check.js after undo: exit code and git status
Manual conflict undo test result:
/plan result (no files changed?):
AGENTS.md context line (rules shown / truncated test):
Generated agent: draft name, inactive before activate (yes/no), active after (yes/no):
Cross-origin POST status:
Non-JSON POST status:
Wrong Host status:
Unknown approval status:
Stop test result:
Memory endpoint result:
Agentic DB files present:

Problems found / exact errors:
Files or screenshots attached:
```

If any step failed, send the failed step number, the exact command, and the full text. Then I can give a targeted fix before you continue.

---

## Part 6 — Troubleshooting quick table

| Symptom | Likely cause | What to do |
|---|---|---|
| `node: command not found` | Using Windows Git Bash, not WSL | Run commands in the Ubuntu-26.04 WSL terminal, or prefix with `wsl.exe -d Ubuntu-26.04 -e bash -lc '...'` |
| `node -v` still 22.22.1 | New terminal or PATH still old | Run `source ~/.bashrc`, `nvm use 24`, check `which node` |
| `npm --prefix backend install` fails on `node-llama-cpp` | Optional native build | It is optional. Check `better-sqlite3` exists. If `better-sqlite3` fails, install build tools or retry after Part 1.2 |
| `check-versions` still shows body-parser 2.3.0 | Lockfile not refreshed | Run `npm --prefix backend install --save-exact body-parser@2.4.0`, then check again |
| WSL curl to `127.0.0.1:1234` fails | WSL NAT networking | Use Part 2.2 Fix B1 (mirrored) or B2 (host IP + token) |
| Smoke: `Model "..." is not downloaded` | Key mismatch | Copy the exact `key` from `/api/v1/models` into `backend/.env` |
| Smoke structured/tool count below 9 | Weak model, cut-off reply, cold load | Rerun once. Try another 3B/4B tool-trained model. Raise `maxOutputTokens`. Check LM Studio logs |
| `401` from LM Studio | API token required | Set `LM_API_TOKEN` |
| Load fails or is very slow | Not enough VRAM/RAM | Lower `context` to 4096 in `config.cjs`, close GPU apps, set `MODEL_HEAVY` to the main model |
| `/api/agentic/health` is 503 | Router failed to start | Read terminal A log; check `agenticConfig` database path and `better-sqlite3` |
| Approval dialog has no diff | Old browser cache | Hard refresh `Ctrl+F5`; check `public/agentic.js` loaded by opening `/agentic.js` in the browser |
| `/undo` says nothing to undo | Page was refreshed | Run the fix again in the same tab, then `/undo` immediately |
| `/undo` reports conflicts | File changed after the run | That is correct protection. Inspect the file; do not force overwrite |
| `old_text must match exactly once` loops | Model copied line numbers or stale text | It should reread. If it repeats, switch to a stronger model or add the case to evals later |
| Test fails after agent edit | Real failure or syntax problem | Read the approval diff before allowing. Check the final `warnings` and `Check level` lines |
