'use strict';
// Phase 1 smoke test against a real LM Studio server.
// Usage: node scripts/smoke.cjs
const fs = require('node:fs');
const envFile = require('node:path').join(__dirname, '..', 'backend', '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    if (line.trim().startsWith('#')) continue;
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
}
const config = require('../backend/agentic/config.cjs');
const { createLMStudio } = require('../backend/agentic/lmstudio.cjs');

const TRIES = 10;

async function main() {
  const llm = createLMStudio(config);
  const models = await llm.listModels();
  console.log(`Models: ${models.map((m) => `${m.key}${m.loaded_instances?.length ? ' (loaded)' : ''}`).join(', ') || '(none)'}`);

  const main = await llm.chat(config.models.main, { messages: [{ role: 'user', content: 'Reply with exactly: ok' }] });
  console.log(`Chat: ${main.message.content.slice(0, 80)}`);

  const vector = await llm.embed(['hello world']);
  console.log(`Embedding: ${vector[0]?.length || 0} dimensions`);

  const schema = { type: 'object', additionalProperties: false, required: ['ok'], properties: { ok: { type: 'boolean' } } };
  let structuredOk = 0;
  for (let i = 0; i < TRIES; i++) {
    try {
      const res = await llm.chat(config.models.main, {
        messages: [{ role: 'user', content: 'Return JSON {"ok": true}' }], schema,
      });
      const parsed = JSON.parse(res.message.content);
      if (parsed.ok === true) structuredOk++;
    } catch (error) { console.log(`  structured try ${i + 1}: ${error.message}`); }
  }
  console.log(`Structured output: ${structuredOk}/${TRIES}`);

  let toolOk = 0;
  const tools = [{ type: 'function', function: { name: 'get_time', description: 'Get the current time', parameters: { type: 'object', properties: {}, additionalProperties: false } } }];
  for (let i = 0; i < TRIES; i++) {
    try {
      const res = await llm.chat(config.models.main, {
        messages: [{ role: 'user', content: 'Call the get_time tool.' }], tools,
      });
      if ((res.message.tool_calls || []).some((c) => c.function?.name === 'get_time')) toolOk++;
    } catch (error) { console.log(`  tool try ${i + 1}: ${error.message}`); }
  }
  console.log(`Tool calls: ${toolOk}/${TRIES}`);
  if (structuredOk < 9 || toolOk < 9) {
    console.log('WARN: below 9/10. Try another model before building further.');
    process.exitCode = 1;
  }
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
