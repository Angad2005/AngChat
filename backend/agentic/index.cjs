'use strict';
const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const config = require('./config.cjs');
const { createLMStudio } = require('./lmstudio.cjs');
const { createStore } = require('./store.cjs');
const { createRag } = require('./rag.cjs');
const { builtinTools, createRegistry } = require('./tools.cjs');
const { createAgents } = require('./agents.cjs');
const { createOrchestrator, undoRun } = require('./orchestrator.cjs');

// db: {run, all} from store.cjs adapters. requireAdmin: your existing auth middleware (mandatory).
async function createAgenticRouter({ db, requireAdmin, cfg = config }) {
  if (typeof requireAdmin !== 'function') throw new Error('agentic router needs requireAdmin middleware');
  fs.mkdirSync(path.dirname(cfg.dbPath), { recursive: true });
  const llm = createLMStudio(cfg);
  const store = await createStore(db);
  const rag = createRag(store, llm, cfg);
  const registry = createRegistry(builtinTools(cfg, rag), cfg);
  const agents = createAgents(llm, cfg, registry.names);
  const run = createOrchestrator({ llm, registry, agents, rag, store, cfg });
  const pending = new Map();
  const router = express.Router();
  router.use(express.json({ limit: '1mb' }), requireAdmin);
  // Block cross-site requests from other pages open in your browser.
  router.use((req, res, next) => {
    const origin = req.get('origin');
    if (req.method !== 'GET' && (!req.is('application/json') || (origin && new URL(origin).host !== req.get('host'))))
      return res.status(403).json({ error: 'forbidden' });
    next();
  });
  const wrap = (fn) => (req, res) => fn(req, res).catch((e) => res.status(400).json({ error: e.message }));

  router.get('/models', wrap(async (_q, res) => res.json(await llm.listModels())));
  router.get('/health', wrap(async (_q, res) => res.json(await llm.healthCheck())));
  router.get('/memory', wrap(async (_q, res) => res.json(await store.memories(cfg.workspace, 50))));
  router.delete('/memory/:id', wrap(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw new Error('Invalid memory id');
    res.json({ ok: (await store.deleteMemory(cfg.workspace, id)) > 0 });
  }));
  router.post('/runs/:id/undo', wrap(async (req, res) => res.json(await undoRun({ store, cfg, runId: req.params.id }))));
  router.post('/index', wrap(async (_q, res) => res.json(await rag.index())));
  router.get('/agents', wrap(async (_q, res) => res.json(Object.values(await agents.all()))));
  router.post('/agents/generate', wrap(async (req, res) => res.json(await agents.generate(String(req.body.request || '')))));
  router.post('/agents/:name/activate', wrap(async (req, res) => { await agents.activate(req.params.name); res.json({ ok: true }); }));
  router.post('/approve', (req, res) => {
    const done = pending.get(req.body.id);
    if (!done) return res.status(404).json({ error: 'unknown or expired approval' });
    done(req.body.allow === true);
    res.json({ ok: true });
  });

  router.post('/run', async (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    const abort = new AbortController();
    res.on('close', () => abort.abort());
    const emit = (type, data) => res.write(`data: ${JSON.stringify({ type, data })}\n\n`);
    const approve = (action) => new Promise((resolve) => {
      const id = randomUUID();
      const finish = (v) => { clearTimeout(timer); pending.delete(id); abort.signal.removeEventListener('abort', deny); resolve(v); };
      const deny = () => finish(false);
      const timer = setTimeout(deny, 5 * 60_000);
      abort.signal.addEventListener('abort', deny, { once: true });
      pending.set(id, finish);
      emit('approval', { id, ...action });
    });
    const planOnly = req.body.planOnly === true;
    const steps = Array.isArray(req.body.steps) ? req.body.steps : null;
    const history = Array.isArray(req.body.history)
      ? req.body.history.slice(-6).map((m) => ({ role: String(m?.role || 'user').slice(0, 16), content: String(m?.content || '').slice(0, 500) }))
      : [];
    try { await run(String(req.body.task || ''), { approve, emit, signal: abort.signal, planOnly, steps, history }); }
    catch (e) { emit('error', { message: e.message }); }
    res.end();
  });
  return router;
}

module.exports = { createAgenticRouter };
