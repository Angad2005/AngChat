'use strict';
// LM Studio client: native /api/v1 for model management, OpenAI-compatible /v1 for inference.

// AbortSignal.any() needs Node 20.3+, and AngChat supports Node 18.
function anySignal(signals) {
  if (AbortSignal.any) return AbortSignal.any(signals);
  const c = new AbortController();
  for (const s of signals) {
    if (s.aborted) { c.abort(s.reason); break; }
    s.addEventListener('abort', () => c.abort(s.reason), { once: true });
  }
  return c.signal;
}

function createLMStudio(cfg, fetchImpl = fetch) {
  const base = cfg.baseUrl.replace(/\/+$/, '').replace(/\/(api\/)?v1$/, '');
  let queue = Promise.resolve();               // one GPU: serialise all generation

  async function call(path, body, signal) {
    const headers = { 'Content-Type': 'application/json' };
    if (cfg.apiToken) headers.Authorization = `Bearer ${cfg.apiToken}`;
    const timeout = AbortSignal.timeout(cfg.limits.requestTimeoutMs);
    const res = await fetchImpl(base + path, {
      method: body ? 'POST' : 'GET', headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: signal ? anySignal([signal, timeout]) : timeout,
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`LM Studio ${res.status} on ${path}: ${text.slice(0, 400)}`);
    return text ? JSON.parse(text) : {};
  }

  const exclusive = (fn) => {
    const run = queue.then(fn, fn);
    queue = run.catch(() => {});
    return run;
  };

  const listModels = async () => (await call('/api/v1/models')).models || [];

  // Load `profile` with its context length; unload other LLMs first (6 GB cannot hold two).
  async function ensureLoaded(profile) {
    const models = await listModels();
    const target = models.find((m) => m.key === profile.key);
    if (!target) throw new Error(`Model "${profile.key}" is not downloaded. Have: ${models.map((m) => m.key).join(', ')}`);
    const good = (target.loaded_instances || []).find(
      (i) => (i.config?.context_length || 0) >= profile.context);
    if (good) return good.id;
    for (const m of models) {
      if (m.type !== 'llm') continue;          // leave the embedding model alone
      for (const i of m.loaded_instances || []) await call('/api/v1/models/unload', { instance_id: i.id });
    }
    const loadBody = { model: profile.key, context_length: profile.context };
    if (profile.evalBatchSize != null) loadBody.eval_batch_size = profile.evalBatchSize;
    if (profile.flashAttention != null) loadBody.flash_attention = profile.flashAttention;
    if (profile.offloadKvCacheToGpu != null) loadBody.offload_kv_cache_to_gpu = profile.offloadKvCacheToGpu;
    const out = await call('/api/v1/models/load', loadBody);
    return out.instance_id || profile.key;
  }

  function chat(profile, { messages, tools, schema, signal, maxTokens }) {
    return exclusive(async () => {
      const id = await ensureLoaded(profile);
      const body = {
        model: id, messages, temperature: profile.temperature ?? 0.2,
        max_tokens: maxTokens || cfg.limits.maxOutputTokens, stream: false,
      };
      if (tools?.length) { body.tools = tools; body.tool_choice = 'auto'; }
      if (schema) body.response_format = { type: 'json_schema', json_schema: { name: 'out', strict: true, schema } };
      const data = await call('/v1/chat/completions', body, signal);
      const choice = data.choices?.[0];
      if (!choice) throw new Error('LM Studio returned no choices');
      const msg = choice.message || {};
      msg.content = (msg.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
      return { message: msg, finish: choice.finish_reason, usage: data.usage };
    });
  }

  async function embed(texts, signal) {
    const data = await call('/v1/embeddings', { model: cfg.models.embed.key, input: texts }, signal);
    return data.data.map((d) => Float32Array.from(d.embedding));
  }

  async function healthCheck() {
    try { const models = await listModels(); return { ok: true, models: models.length }; }
    catch (e) { return { ok: false, error: e.message }; }
  }

  return { listModels, ensureLoaded, chat, embed, healthCheck };
}

module.exports = { createLMStudio };
