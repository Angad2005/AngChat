'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { chatJSON } = require('./structured.cjs');

const NAME = /^[a-z][a-z0-9-]{1,30}$/;
const BUILTIN = {
  explorer: { description: 'Finds and explains code. Read-only.', role: 'coder',
    tools: ['list_files', 'read_file', 'search_text', 'search_knowledge'],
    prompt: 'You investigate the codebase. Cite file:line for every claim. Never guess file contents.' },
  coder: { description: 'Makes small code changes and tests them.', role: 'coder',
    tools: ['read_file', 'search_text', 'edit_file', 'write_file', 'run_tests'],
    prompt: 'You change code in small steps. Read before editing. After editing, run tests. Fix only the reported error.' },
  reviewer: { description: 'Reviews changes for bugs. Read-only.', role: 'reviewer',
    tools: ['read_file', 'search_text', 'run_tests'],
    prompt: 'You review for real bugs, security holes and missed requirements. Report findings with file:line.' },
};

// Agent files: <workspace>/.angchat/agents/<name>.md with a simple front matter.
function parseAgent(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!m) throw new Error('missing front matter');
  const meta = Object.fromEntries(m[1].split(/\r?\n/).filter((l) => l.includes(':'))
    .map((l) => [l.slice(0, l.indexOf(':')).trim(), l.slice(l.indexOf(':') + 1).trim()]));
  if (!NAME.test(meta.name || '')) throw new Error('bad name');
  return { name: meta.name, description: meta.description || '', role: meta.role || 'coder',
           tools: (meta.tools || '').split(',').map((s) => s.trim()).filter(Boolean), prompt: m[2].trim() };
}

const serialize = (a) =>
  `---\nname: ${a.name}\ndescription: ${a.description.replace(/\s+/g, ' ')}\nrole: ${a.role || 'coder'}\ntools: ${a.tools.join(', ')}\n---\n${a.prompt}\n`;

function createAgents(llm, cfg, toolNames) {
  const dir = path.join(cfg.workspace, '.angchat', 'agents');
  async function all() {
    const out = Object.fromEntries(Object.entries(BUILTIN).map(([name, a]) => [name, { name, ...a }]));
    for (const f of await fs.readdir(dir).catch(() => [])) {
      if (!f.endsWith('.md')) continue;              // drafts are *.md.draft and stay inactive
      try {
        const a = parseAgent(await fs.readFile(path.join(dir, f), 'utf8'));
        if (!BUILTIN[a.name]) out[a.name] = { ...a, tools: a.tools.filter((t) => toolNames().includes(t)) };
      } catch (e) { console.warn(`[agents] skipped ${f}: ${e.message}`); }
    }
    return out;
  }
  async function save(agent, { draft = false } = {}) {
    if (!NAME.test(agent.name) || BUILTIN[agent.name]) throw new Error('Invalid or reserved agent name');
    await fs.mkdir(dir, { recursive: true });
    const file = path.join(dir, `${agent.name}.md${draft ? '.draft' : ''}`);
    await fs.writeFile(file, serialize(agent));
    return file;
  }
  // Human approval turns a draft into a live agent.
  async function activate(name) {
    if (!NAME.test(name)) throw new Error('Invalid name');
    await fs.rename(path.join(dir, `${name}.md.draft`), path.join(dir, `${name}.md`));
  }
  async function generate(request) {
    const schema = { type: 'object', additionalProperties: false, required: ['name', 'description', 'tools', 'prompt'],
      properties: { name: { type: 'string' }, description: { type: 'string' }, prompt: { type: 'string' },
        tools: { type: 'array', minItems: 1, maxItems: 6, items: { type: 'string', enum: toolNames() } } } };
    const spec = await chatJSON(llm, cfg.models[cfg.roles.planner], [
      { role: 'system', content: 'Design one narrow AI agent. name: lowercase-with-dashes. Give the fewest tools needed. prompt: under 150 words, concrete rules and a definition of done.' },
      { role: 'user', content: request }], schema);
    spec.name = spec.name.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);
    await save(spec, { draft: true });
    return spec;
  }
  return { all, save, activate, generate };
}

module.exports = { createAgents };
