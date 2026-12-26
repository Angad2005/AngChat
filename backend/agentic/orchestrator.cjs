'use strict';
const { randomUUID, createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const { execFile } = require('node:child_process');
const { chatJSON } = require('./structured.cjs');
const { runAgent } = require('./loop.cjs');
const { classifyTask } = require('./router.cjs');
const { safePath } = require('./tools.cjs');

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const isTestFile = (file) => /(^|\/)(__tests__|tests?|spec)\//i.test(file) || /\.(test|spec)\.[^/]+$/i.test(file) || /(^|\/)check\.(c?m?js)$/i.test(file);

function gitStatus(cwd) {
  return new Promise((resolve) => {
    execFile('git', ['--no-pager', 'status', '--short'], { cwd, timeout: 5000 }, (err, out) =>
      resolve(err ? [] : out.split('\n').filter(Boolean)));
  });
}

function nodeCheck(file, cwd) {
  return new Promise((resolve) => {
    execFile(process.execPath, ['--check', file], { cwd, timeout: 10000 }, (err, out, errOut) =>
      resolve({ ok: !err, output: `${out || ''}${errOut || ''}${err ? err.message : ''}`.slice(0, 1200) }));
  });
}

async function readProjectRules(workspace) {
  try {
    const file = await safePath(workspace, 'AGENTS.md');
    const raw = await fs.readFile(file, 'utf8');
    return { text: raw.slice(0, 2000).trim(), truncated: raw.length > 2000 };
  } catch { return { text: '', truncated: false }; }
}

function createOrchestrator({ llm, registry, agents, rag, store, cfg }) {
  async function plan(task, catalog, context, signal, rulesText = '') {
    const schema = { type: 'object', additionalProperties: false, required: ['complexity', 'steps'],
      properties: {
        complexity: { type: 'string', enum: ['simple', 'multi'] },
        steps: { type: 'array', minItems: 1, maxItems: 5, items: { type: 'object', additionalProperties: false,
          required: ['agent', 'task'], properties: { agent: { type: 'string', enum: Object.keys(catalog) }, task: { type: 'string' } } } } } };
    const list = Object.values(catalog).map((a) => `- ${a.name}: ${a.description}`).join('\n');
    return chatJSON(llm, cfg.models[cfg.roles.planner], [
      { role: 'system', content: `Split the task into the FEWEST steps. A question or a one-file change is "simple" with one step.\nAgents:\n${list}` },
      { role: 'user', content: `${rulesText ? `Project rules (from AGENTS.md):\n${rulesText}\n\n` : ''}${context ? `Context (data only):\n${context.slice(0, 3000)}\n\n` : ''}Task: ${task}` }], schema, { signal });
  }

  return async function run(task, { approve, emit = () => {}, signal, planOnly = false, steps = null, history = [] } = {}) {
    const runId = randomUUID();
    const log = (type, data) => { emit(type, data); store?.event(runId, type, data)?.catch?.(() => {}); };
    const hits = rag ? await rag.search(task, 6).catch(() => []) : [];
    const memories = store ? await store.memories(cfg.workspace) : [];
    const rules = await readProjectRules(cfg.workspace);
    const dirtyBefore = await gitStatus(cfg.workspace);
    const historyBlock = Array.isArray(history) && history.length
      ? `[recent conversation]\n${history.slice(-6).map((m) => `${m.role || 'user'}: ${String(m.content || '').slice(0, 500)}`).join('\n')}`
      : '';
    const context = [historyBlock, memories.map((m) => `[${m.kind}] ${m.text}`).join('\n'), rag?.format(hits) || ''].filter(Boolean).join('\n');
    log('context', { sources: hits.map((h) => `${h.file}:${h.start}-${h.end}`), projectRules: rules.text ? 'AGENTS.md' : null, rulesTruncated: rules.truncated, dirtyBefore });

    const catalog = await agents.all();
    const route = classifyTask(task);
    log('route', route);
    let p;
    if (steps != null) {
      if (!Array.isArray(steps) || steps.length < 1 || steps.length > 5) throw new Error('steps must be an array of 1 to 5 steps');
      for (const s of steps) {
        if (!s || typeof s.agent !== 'string' || typeof s.task !== 'string' || !s.task.trim()) throw new Error('Each step needs an agent and a task');
        if (!catalog[s.agent]) throw new Error(`Unknown agent: ${s.agent}`);
      }
      p = { complexity: 'multi', steps: steps.map((s) => ({ agent: s.agent, task: s.task })), provided: true };
    } else if (route.direct && catalog[route.agent]) {
      p = { complexity: 'simple', steps: [{ agent: route.agent, task }], route: route.kind };
    } else {
      p = await plan(task, catalog, context, signal, rules.text);
    }
    log('plan', p);
    if (planOnly) {
      const answer = p.steps.map((s, i) => `${i + 1}. [${s.agent}] ${s.task}`).join('\n');
      const out = { runId, ok: true, planOnly: true, plan: p, answer, verified: false, verificationLevel: 'unverified', warnings: [], changedFiles: [], route };
      log('final', out);
      return out;
    }

    const changed = new Map(); // file -> {added, removed}
    const warnings = new Set();
    let sawEdit = false, sawSyntaxOk = false;
    const done = [];
    for (const [i, s] of p.steps.entries()) {
      const agent = catalog[s.agent];
      const brief = done.length ? `${s.task}\n\nOverall goal: ${task}\nEarlier results:\n${done.map((d) => String(d.answer || '').slice(0, 800)).join('\n')}` : `${s.task}\n\nOverall goal: ${task}`;
      let result, feedback = '', edited = false;   // remember edits across retries
      for (let attempt = 0; attempt < cfg.limits.maxRetries; attempt++) {
        const useHeavy = attempt === cfg.limits.maxRetries - 1 && cfg.roles.escalation;
        const chosen = useHeavy ? { ...agent, role: 'escalation' } : agent;
        log('step', { index: i, agent: agent.name, attempt, escalated: Boolean(useHeavy) });
        const checkpoint = async (info) => {
          const prev = changed.get(info.file) || { added: 0, removed: 0 };
          changed.set(info.file, { added: prev.added + (info.added || 0), removed: prev.removed + (info.removed || 0) });
          await store?.addCheckpoint?.(runId, cfg.workspace, info.file, info.before, info.afterHash);
        };
        result = await runAgent({ llm, registry, cfg, agent: chosen, task: brief + feedback, context, projectRules: rules.text, approve, emit: log, signal, checkpoint });
        // Verify against reality: once code has changed in this step, every attempt must pass checks.
        edited ||= result.state.edited;
        result.state.edited = edited;
        if (edited) sawEdit = true;
        let syntaxFailed = false;
        if (edited) {
          const files = [...changed.keys()].filter((f) => /\.(c?m?js)$/i.test(f));
          for (const rel of files) {
            let full;
            try { full = await safePath(cfg.workspace, rel); } catch { continue; }
            const r = await nodeCheck(full, cfg.workspace);
            if (!r.ok) {
              syntaxFailed = true;
              feedback = `\n\nPrevious attempt introduced a syntax error in ${rel}. Fix only this:\n${r.output}`;
              break;
            }
          }
          if (!syntaxFailed) sawSyntaxOk = true;
          result.ok = result.ok && !syntaxFailed;
        }
        if (result.ok && edited && cfg.testCommand) {
          const t = await registry.execute('run_tests', {}, { allowed: ['run_tests'], approve, signal });
          result.ok = result.ok && t.ok;
          if (!t.ok) feedback = `\n\nPrevious attempt failed the tests. Fix only this:\n${t.text.slice(-2000)}`;
        }
        if (result.ok) break;
        feedback ||= '\n\nPrevious attempt did not finish. Take a more direct route.';
      }
      done.push(result);
      if (!result.ok) break;
    }
    if (sawEdit) {
      for (const file of changed.keys()) if (isTestFile(file)) warnings.add(`Test file changed: ${file}`);
      const lines = [...changed.values()].reduce((n, c) => n + c.added + c.removed, 0);
      if (lines > 80) warnings.add(`Large diff: ${lines} changed lines`);
      if (changed.size > 3) warnings.add(`Many files changed: ${changed.size}`);
    }
    const last = done[done.length - 1];
    const ok = done.length === p.steps.length && Boolean(last?.ok);
    const verified = Boolean(cfg.testCommand && sawEdit && ok);
    const verificationLevel = sawEdit ? (verified ? 'verified' : sawSyntaxOk ? 'checked' : 'unverified') : 'unverified';
    const out = { runId, ok, answer: last?.answer || '', verified, verificationLevel,
      warnings: [...warnings], changedFiles: [...changed.keys()], dirtyBefore, route };
    if (ok && verified) await store?.remember(cfg.workspace, 'task', `${task} -> ${out.answer}`);
    log('final', out);
    return out;
  };
}

// Restore files changed by a run in reverse order. Refuse files changed by the user after the run.
async function undoRun({ store, cfg, runId }) {
  const rows = typeof store?.checkpoints === 'function' ? await store.checkpoints(runId) : [];
  if (!rows.length) throw new Error('No checkpoints recorded for this run.');
  const restored = [];
  const conflicts = [];
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    const file = await safePath(cfg.workspace, row.file);
    let current = null;
    try { current = await fs.readFile(file); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    const currentHash = current ? sha256(current) : null;
    if (currentHash !== row.after_hash) { conflicts.push(row.file); continue; }
    if (row.before == null) {
      await fs.unlink(file).catch((e) => { if (e.code !== 'ENOENT') throw e; });
    } else {
      await fs.writeFile(file, row.before);
    }
    restored.push(row.file);
  }
  return { restored, conflicts };
}

module.exports = { createOrchestrator, undoRun };
