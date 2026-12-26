'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const base = require('../backend/agentic/config.cjs');
const { builtinTools, createRegistry } = require('../backend/agentic/tools.cjs');
const { createStore, fromSyncDb } = require('../backend/agentic/store.cjs');
const { createRag } = require('../backend/agentic/rag.cjs');
const { createAgents } = require('../backend/agentic/agents.cjs');
const { createOrchestrator, undoRun } = require('../backend/agentic/orchestrator.cjs');
const { createLMStudio } = require('../backend/agentic/lmstudio.cjs');
const { classifyTask } = require('../backend/agentic/router.cjs');

const setup = async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ag-'));
  await fs.writeFile(path.join(dir, 'math.js'), 'module.exports.add = (a, b) => a - b;\n');
  await fs.writeFile(path.join(dir, 'check.js'), "if (require('./math').add(2,2)!==4) { console.error('add broken'); process.exit(1) }\n");
  await fs.writeFile(path.join(dir, '.env'), 'SECRET=1');
  return { ...base, workspace: dir, testCommand: 'node check.js' };
};
const call = (name, args) => ({ message: { content: '', tool_calls: [{ id: 'c' + Math.random(), type: 'function', function: { name, arguments: JSON.stringify(args) } }] } });

test('sandbox blocks escapes, secrets and unapproved writes', async () => {
  const cfg = await setup();
  const reg = createRegistry(builtinTools(cfg), cfg);
  const ctx = { allowed: reg.names(), approve: async () => false };
  for (const p of ['../x', '.env', '/etc/passwd']) assert.equal((await reg.execute('read_file', { path: p }, ctx)).ok, false);
  await fs.symlink('/etc', path.join(cfg.workspace, 'link'));
  assert.equal((await reg.execute('read_file', { path: 'link/passwd' }, ctx)).ok, false);
  assert.equal((await reg.execute('edit_file', { path: 'math.js', old_text: 'a - b', new_text: 'a + b' }, ctx)).ok, false);
});

test('plan -> edit -> real test run, with index and memory', async () => {
  const cfg = await setup();
  const store = await createStore(fromSyncDb(new DatabaseSync(':memory:')));
  const script = [
    { message: { content: JSON.stringify({ complexity: 'simple', steps: [{ agent: 'coder', task: 'fix add' }] }) } },
    call('edit_file', { path: 'math.js', old_text: 'a - b', new_text: 'a + b' }),
    { message: { content: 'Fixed add.' } },
  ];
  const llm = { chat: async () => script.shift(), embed: async (t) => t.map(() => Float32Array.from([1, 0])) };
  const rag = createRag(store, llm, cfg);
  assert.equal((await rag.index()).changed, 2);
  assert.equal((await rag.index()).changed, 0);
  assert.ok((await rag.search('add')).length);
  const registry = createRegistry(builtinTools(cfg, rag), cfg);
  const agents = createAgents(llm, cfg, registry.names);
  const out = await createOrchestrator({ llm, registry, agents, rag, store, cfg })('fix add', { approve: async () => true });
  assert.equal(out.ok, true);
  assert.equal(out.verified, true);
  assert.equal((await store.memories(cfg.workspace)).length, 1);
});

test('a retry that edits nothing cannot turn failing tests into success', async () => {
  const cfg = await setup();
  const script = [
    { message: { content: JSON.stringify({ complexity: 'simple', steps: [{ agent: 'coder', task: 'fix add' }] }) } },
    call('edit_file', { path: 'math.js', old_text: 'a - b', new_text: 'a * b * 2' }),
    { message: { content: 'Fixed.' } }, { message: { content: 'Already fixed.' } }, { message: { content: 'Done.' } },
  ];
  const llm = { chat: async () => script.shift() };
  const registry = createRegistry(builtinTools(cfg), cfg);
  const agents = createAgents(llm, cfg, registry.names);
  const out = await createOrchestrator({ llm, registry, agents, cfg })('fix add', { approve: async () => true });
  assert.equal(out.ok, false);
  assert.equal(out.verified, false);
});

test('generated agents stay inactive until activated', async () => {
  const cfg = await setup();
  const llm = { chat: async () => ({ message: { content: JSON.stringify({ name: 'Doc Writer', description: 'd', tools: ['read_file'], prompt: 'p' }) } }) };
  const agents = createAgents(llm, cfg, () => ['read_file']);
  await agents.generate('docs');
  assert.equal((await agents.all())['doc-writer'], undefined);
  await agents.activate('doc-writer');
  assert.deepEqual((await agents.all())['doc-writer'].tools, ['read_file']);
});

test('LM Studio client swaps models with the right calls', async () => {
  const seen = [];
  const fake = async (url, o) => {
    const p = new URL(url).pathname; seen.push(p);
    const body = p === '/api/v1/models' ? { models: [
      { type: 'llm', key: base.models.main.key, loaded_instances: [] },
      { type: 'llm', key: 'other', loaded_instances: [{ id: 'other' }] }] }
      : p.endsWith('/load') ? { instance_id: 'i1' }
      : p.endsWith('completions') ? { choices: [{ message: { content: 'hi' }, finish_reason: 'stop' }] } : {};
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  };
  const r = await createLMStudio(base, fake).chat(base.models.main, { messages: [] });
  assert.equal(r.message.content, 'hi');
  assert.deepEqual(seen, ['/api/v1/models', '/api/v1/models/unload', '/api/v1/models/load', '/v1/chat/completions']);
});

test('version checker flags unsupported and vulnerable versions', () => {
  const { checkNode, checkLock } = require('../scripts/check-versions.cjs');
  assert.match(checkNode('18.20.0')[0], /^FAIL/);
  assert.match(checkNode('24.20.0')[0], /^FAIL/);
  assert.match(checkNode('24.24.0')[0], /^OK/);
  const lines = checkLock({ packages: { 'node_modules/express': { version: '4.22.2' }, 'node_modules/body-parser': { version: '1.20.6' } } }, 'x');
  assert.ok(lines.some((l) => l.startsWith('WARN')) && lines.some((l) => l.startsWith('FAIL')));
});

test('checkpoints allow a full undo including created files and repeated edits', async () => {
  const cfg = await setup();
  const store = await createStore(fromSyncDb(new DatabaseSync(':memory:')));
  const script = [
    { message: { content: JSON.stringify({ complexity: 'simple', steps: [{ agent: 'coder', task: 'fix add and add note' }] }) } },
    call('edit_file', { path: 'math.js', old_text: 'a - b', new_text: 'a - b + 0' }),
    call('edit_file', { path: 'math.js', old_text: 'a - b + 0', new_text: 'a + b' }),
    call('write_file', { path: 'note.txt', content: 'new file\n' }),
    { message: { content: 'Fixed and added note.' } },
  ];
  const llm = { chat: async () => script.shift() };
  const registry = createRegistry(builtinTools(cfg), cfg);
  const agents = createAgents(llm, cfg, registry.names);
  const out = await createOrchestrator({ llm, registry, agents, store, cfg })('fix add', { approve: async () => true });
  assert.equal(out.ok, true);
  assert.equal(out.verified, true);
  assert.ok(out.changedFiles.includes('math.js') && out.changedFiles.includes('note.txt'));
  assert.equal(await fs.readFile(path.join(cfg.workspace, 'math.js'), 'utf8'), 'module.exports.add = (a, b) => a + b;\n');
  const memories = await store.memories(cfg.workspace);
  assert.equal(memories.length, 1);
  assert.equal(await store.deleteMemory(cfg.workspace, memories[0].id), 1);
  assert.equal((await store.memories(cfg.workspace)).length, 0);
  const undone = await undoRun({ store, cfg, runId: out.runId });
  assert.deepEqual(undone.conflicts, []);
  assert.match(await fs.readFile(path.join(cfg.workspace, 'math.js'), 'utf8'), /a - b/);
  await assert.rejects(fs.readFile(path.join(cfg.workspace, 'note.txt')));
});

test('undo refuses to overwrite manual changes after the run', async () => {
  const cfg = await setup();
  const store = await createStore(fromSyncDb(new DatabaseSync(':memory:')));
  const script = [
    { message: { content: JSON.stringify({ complexity: 'simple', steps: [{ agent: 'coder', task: 'fix add' }] }) } },
    call('edit_file', { path: 'math.js', old_text: 'a - b', new_text: 'a + b' }),
    { message: { content: 'Fixed.' } },
  ];
  const llm = { chat: async () => script.shift() };
  const registry = createRegistry(builtinTools(cfg), cfg);
  const agents = createAgents(llm, cfg, registry.names);
  const out = await createOrchestrator({ llm, registry, agents, store, cfg })('fix add', { approve: async () => true });
  await fs.writeFile(path.join(cfg.workspace, 'math.js'), 'manual edit\n');
  const undone = await undoRun({ store, cfg, runId: out.runId });
  assert.deepEqual(undone.conflicts, ['math.js']);
  assert.equal(await fs.readFile(path.join(cfg.workspace, 'math.js'), 'utf8'), 'manual edit\n');
});

test('plan mode returns a plan and project rules reach the prompt', async () => {
  const cfg = await setup();
  await fs.writeFile(path.join(cfg.workspace, 'AGENTS.md'), 'Always use two spaces.\n'.repeat(200));
  const seen = [];
  const events = [];
  const llm = { chat: async (_profile, options) => { seen.push(options.messages.map((m) => m.content).join('\n')); return { message: { content: JSON.stringify({ complexity: 'simple', steps: [{ agent: 'coder', task: 'fix add' }] }) } }; } };
  const registry = createRegistry(builtinTools(cfg), cfg);
  const agents = createAgents(llm, cfg, registry.names);
  let approvals = 0;
  const out = await createOrchestrator({ llm, registry, agents, cfg })('fix add', {
    planOnly: true, approve: async () => { approvals++; return false; }, emit: (type, data) => events.push([type, data]),
  });
  assert.equal(out.planOnly, true);
  assert.equal(out.verified, false);
  assert.equal(out.plan.steps.length, 1);
  assert.equal(approvals, 0);
  assert.match(seen[0], /Project rules \(from AGENTS\.md\)/);
  const contextEvent = events.find(([type]) => type === 'context')[1];
  assert.equal(contextEvent.projectRules, 'AGENTS.md');
  assert.equal(contextEvent.rulesTruncated, true);
});

test('provided steps are validated and executed without a planner call', async () => {
  const cfg = await setup();
  const script = [
    call('edit_file', { path: 'math.js', old_text: 'a - b', new_text: 'a + b' }),
    { message: { content: 'Fixed.' } },
  ];
  let calls = 0;
  const llm = { chat: async () => { calls++; return script.shift(); } };
  const registry = createRegistry(builtinTools(cfg), cfg);
  const agents = createAgents(llm, cfg, registry.names);
  const orchestrator = createOrchestrator({ llm, registry, agents, cfg });
  await assert.rejects(orchestrator('fix add', { steps: [{ agent: 'nope', task: 'x' }], approve: async () => true }), /Unknown agent/);
  const out = await orchestrator('fix add', { steps: [{ agent: 'coder', task: 'fix add' }], approve: async () => true });
  assert.equal(out.ok, true);
  assert.equal(out.verified, true);
  assert.equal(calls, 2);
});

test('syntax check blocks a broken edit even without a test command', async () => {
  const cfg = await setup();
  cfg.testCommand = '';
  const script = [
    { message: { content: JSON.stringify({ complexity: 'simple', steps: [{ agent: 'coder', task: 'break add' }] }) } },
    call('edit_file', { path: 'math.js', old_text: 'a - b', new_text: 'a +' }),
    { message: { content: 'Done.' } }, { message: { content: 'Done.' } }, { message: { content: 'Done.' } },
  ];
  const llm = { chat: async () => script.shift() };
  const registry = createRegistry(builtinTools(cfg), cfg);
  const agents = createAgents(llm, cfg, registry.names);
  const out = await createOrchestrator({ llm, registry, agents, cfg })('break add', { approve: async () => true });
  assert.equal(out.ok, false);
  assert.equal(out.verified, false);
  assert.equal(out.verificationLevel, 'unverified');
});

test('answers use the router directly and test-file edits are flagged', async () => {
  const cfg = await setup();
  cfg.testCommand = '';
  const events = [];
  const questionCalls = [];
  const answerLlm = { chat: async (_p, options) => { questionCalls.push(options); return { message: { content: 'The server starts in index.js:10.' } }; } };
  const registry = createRegistry(builtinTools(cfg), cfg);
  const agents = createAgents(answerLlm, cfg, registry.names);
  const answerOut = await createOrchestrator({ llm: answerLlm, registry, agents, cfg })('Where is the server started?', {
    emit: (type, data) => events.push([type, data]), approve: async () => false,
  });
  assert.equal(answerOut.ok, true);
  assert.equal(answerOut.route.kind, 'question');
  assert.equal(questionCalls.length, 1); // plan call skipped for questions
  assert.ok(!questionCalls[0].schema);

  const script = [
    { message: { content: JSON.stringify({ complexity: 'simple', steps: [{ agent: 'coder', task: 'change check' }] }) } },
    call('edit_file', { path: 'check.js', old_text: 'add(2,2)!==4', new_text: 'add(2,2)!==0' }),
    { message: { content: 'Done.' } },
  ];
  const editLlm = { chat: async () => script.shift() };
  const editRegistry = createRegistry(builtinTools(cfg), cfg);
  const editAgents = createAgents(editLlm, cfg, editRegistry.names);
  const out = await createOrchestrator({ llm: editLlm, registry: editRegistry, agents: editAgents, cfg })('change check.js', { approve: async () => true });
  assert.equal(out.ok, true);
  assert.ok(out.warnings.some((w) => w.startsWith('Test file changed')));
});

test('router classifies common requests by rules', () => {
  const cases = [
    ['Where is the session created?', 'question', 'explorer', true],
    ['What does the add function in math.js do?', 'question', 'explorer', true],
    ['List the API routes', 'question', 'explorer', true],
    ['Explain the auth flow', 'question', 'explorer', true],
    ['Is there a rate limiter?', 'question', 'explorer', true],
    ['Which file hashes passwords?', 'question', 'explorer', true],
    ['Show me the diff', 'question', 'explorer', true],
    ['Find the test command', 'question', 'explorer', true],
    ['How does login work?', 'question', 'explorer', true],
    ['Tell me the default port', 'question', 'explorer', true],
    ['Fix the add function', 'edit', 'coder', false],
    ['Add input validation to math.js', 'edit', 'coder', false],
    ['Change the port in config.js', 'edit', 'coder', false],
    ['Update the README', 'edit', 'coder', false],
    ['Remove the unused helper', 'edit', 'coder', false],
    ['Correct the status code', 'edit', 'coder', false],
    ['Rename add() in math.js and check.js', 'multi_edit', 'coder', false],
    ['Refactor the auth module', 'design', 'coder', false],
    ['Redesign the session architecture', 'design', 'coder', false],
    ['Migrate login across backend/auth.js, backend/session.js and backend/index.js', 'design', 'coder', false],
  ];
  let match = 0;
  for (const [task, kind, agent, direct] of cases) {
    const r = classifyTask(task);
    if (r.kind === kind && r.agent === agent && r.direct === direct) match++;
  }
  assert.equal(match, 20);
});

test('markdown chunks follow headings and path search boosts matching files', async () => {
  const cfg = await setup();
  await fs.writeFile(path.join(cfg.workspace, 'guide.md'), '# Intro\nintro text\n## Login\nLogin uses a refresh token stored in cookies.\n## Logout\nLogout clears the cookie.\n');
  await fs.writeFile(path.join(cfg.workspace, 'unrelated.js'), 'module.exports = 1;\n');
  const store = await createStore(fromSyncDb(new DatabaseSync(':memory:')));
  const llm = { embed: async (texts) => texts.map(() => Float32Array.from([0, 0])) };
  const rag = createRag(store, llm, cfg);
  await rag.index();
  const hits = await rag.search('Login refresh token', 3);
  assert.equal(hits[0].file, 'guide.md');
  assert.match(hits[0].body, /refresh token/);
  assert.equal(hits[0].start, 3);
  assert.equal(hits[0].end, 4);
  const pathHits = await rag.search('guide.md', 3);
  assert.equal(pathHits[0].file, 'guide.md');
});
