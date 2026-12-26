'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { createHash } = require('node:crypto');
const { validate } = require('./structured.cjs');

const SKIP = new Set(['node_modules', '.git', 'models', '.angchat', 'dist', 'build']);
const SECRET = /(^|[\\/])(\.env(\..*)?|.*\.(db|sqlite3?|pem|key|gguf))$/i;
const sha256 = (data) => createHash('sha256').update(data).digest('hex');

// Resolve inside the workspace; follows symlinks so a link cannot escape.
async function safePath(root, rel) {
  const realRoot = await fs.realpath(root);
  const full = path.resolve(realRoot, rel);
  let probe = full;
  for (;;) {
    try { probe = await fs.realpath(probe); break; }
    catch (e) { if (e.code !== 'ENOENT') throw e; probe = path.dirname(probe); }
  }
  for (const p of [full, probe]) {
    const r = path.relative(realRoot, p);
    if (r === '..' || r.startsWith('..' + path.sep) || path.isAbsolute(r)) throw new Error('Path escapes the workspace');
    if (SECRET.test(r) || r.split(path.sep).some((s) => s === '.git' || s === '.angchat')) throw new Error('Path is protected');
  }
  return full;
}

function globBody(glob) {
  let out = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      if (glob[i + 2] === '/') { out += '(?:.*/)?'; i += 2; }
      else { out += '.*'; i += 1; }
    } else if (c === '*') out += '[^/]*';
    else if (c === '?') out += '[^/]';
    else out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return out;
}

// Simple .gitignore support: last matching rule wins, `!` negates, dir entries match contents.
async function loadIgnore(root) {
  let text;
  try { text = await fs.readFile(path.join(root, '.gitignore'), 'utf8'); } catch { return []; }
  return text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((line) => {
    let neg = false;
    if (line.startsWith('!')) { neg = true; line = line.slice(1); }
    if (line.endsWith('/')) line = line.slice(0, -1);
    const anchored = line.startsWith('/');
    if (anchored) line = line.slice(1);
    if (!line) return null;
    const body = globBody(line);
    const slash = anchored || line.includes('/');
    return { neg, regex: new RegExp(slash ? `^${body}($|/)` : `(^|/)${body}($|/)`) };
  }).filter(Boolean);
}

function isIgnored(rel, rules) {
  if (!rules?.length) return false;
  const norm = rel.split(path.sep).join('/');
  let ignored = false;
  for (const r of rules) if (r.regex.test(norm)) ignored = !r.neg;
  return ignored;
}

async function* walk(dir, root = dir, rules = null) {
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (rules && isIgnored(path.relative(root, p), rules)) continue;
    if (e.isDirectory()) yield* walk(p, root, rules);
    else if (e.isFile() && !SECRET.test(p)) yield p;
  }
}

// Line diff with limited context for approval previews and change-size warnings.
function lineDiff(before, after, file) {
  const a = before == null ? [] : String(before).split('\n');
  const b = after == null ? [] : String(after).split('\n');
  let ops = [];
  if (a.length + b.length > 1200) {
    ops = [...a.map((l) => ['-', l]), ...b.map((l) => ['+', l])];
  } else {
    const n = a.length, m = b.length;
    const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--)
        dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (a[i] === b[j]) { ops.push([' ', a[i]]); i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) { ops.push(['-', a[i]]); i++; }
      else { ops.push(['+', b[j]]); j++; }
    }
    while (i < n) ops.push(['-', a[i++]]);
    while (j < m) ops.push(['+', b[j++]]);
  }
  let added = 0, removed = 0;
  const changed = [];
  ops.forEach(([sign], idx) => {
    if (sign === '+') { added++; changed.push(idx); }
    else if (sign === '-') { removed++; changed.push(idx); }
  });
  if (!changed.length) return { text: '(no changes)', added: 0, removed: 0 };
  const hunks = [];
  let start = Math.max(0, changed[0] - 3), end = Math.min(ops.length - 1, changed[0] + 3);
  for (const idx of changed.slice(1)) {
    if (idx - 3 <= end + 1) end = Math.min(ops.length - 1, idx + 3);
    else { hunks.push([start, end]); start = Math.max(0, idx - 3); end = Math.min(ops.length - 1, idx + 3); }
  }
  hunks.push([start, end]);
  let out = `--- a/${file}\n+++ b/${file}\n`;
  for (const [s, e] of hunks) {
    let oldStart = 1, newStart = 1;
    for (let i = 0; i < s; i++) { if (ops[i][0] !== '+') oldStart++; if (ops[i][0] !== '-') newStart++; }
    let oldLen = 0, newLen = 0;
    for (let i = s; i <= e; i++) { if (ops[i][0] !== '+') oldLen++; if (ops[i][0] !== '-') newLen++; }
    out += `@@ -${oldStart},${oldLen} +${newStart},${newLen} @@\n`;
    for (let i = s; i <= e; i++) out += `${ops[i][0]}${ops[i][1]}\n`;
  }
  if (out.length > 4000) out = `${out.slice(0, 4000)}\n...[diff truncated ${out.length - 4000} chars]`;
  return { text: out, added, removed };
}

// argv only, no shell: ";", "&&", "|" are never interpreted.
function run(argv, cwd, timeout, signal) {
  return new Promise((resolve) => {
    const env = Object.fromEntries(Object.entries(process.env)
      .filter(([k]) => !/(KEY|TOKEN|SECRET|PASSWORD)/i.test(k)));
    execFile(argv[0], argv.slice(1), { cwd, timeout, signal, env, maxBuffer: 4e6 }, (err, out, errOut) =>
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
                output: `${out}${errOut}${err && !out && !errOut ? err.message : ''}` }));
  });
}

const str = { type: 'string' };
const obj = (properties, required) => ({ type: 'object', properties, required, additionalProperties: false });

function builtinTools(cfg, rag) {
  return [
    { name: 'list_files', risk: 'read', description: 'List files under a directory.',
      schema: obj({ dir: str }, []),
      async run({ dir = '.' }) {
        const root = await fs.realpath(cfg.workspace);
        const rules = await loadIgnore(root);
        const out = [];
        const start = await safePath(root, dir);
        for await (const f of walk(start, root, rules)) { out.push(path.relative(root, f)); if (out.length >= 200) break; }
        return out.join('\n') || '(empty)';
      } },
    { name: 'read_file', risk: 'read', description: 'Read lines of a text file. Lines are numbered. The header gives the file hash for edit_file expected_hash.',
      schema: obj({ path: str, start: { type: 'integer' }, end: { type: 'integer' } }, ['path']),
      async run({ path: p, start = 1, end = start + 149 }) {
        const src = await fs.readFile(await safePath(cfg.workspace, p), 'utf8');
        const lines = src.split('\n');
        return `${p} (${lines.length} lines, sha256:${sha256(src)})\n` +
          lines.slice(start - 1, end).map((l, i) => `${start + i}| ${l}`).join('\n');
      } },
    { name: 'search_text', risk: 'read', description: 'Case-insensitive literal search across files.',
      schema: obj({ query: str }, ['query']),
      async run({ query }) {
        const root = await fs.realpath(cfg.workspace);
        const rules = await loadIgnore(root);
        const q = query.toLowerCase(), hits = [];
        for await (const f of walk(root, root, rules)) {
          if ((await fs.stat(f)).size > 500_000) continue;
          (await fs.readFile(f, 'utf8')).split('\n').forEach((l, i) => {
            if (hits.length < 50 && l.toLowerCase().includes(q)) hits.push(`${path.relative(root, f)}:${i + 1}: ${l.trim().slice(0, 160)}`);
          });
          if (hits.length >= 50) break;
        }
        return hits.join('\n') || 'No matches';
      } },
    { name: 'edit_file', risk: 'write', description: 'Replace one exact, unique snippet in a file. Copy old_text exactly, without line numbers. Optional expected_hash from read_file protects against stale edits.',
      schema: obj({ path: str, old_text: str, new_text: str, expected_hash: str }, ['path', 'old_text', 'new_text']),
      async preview({ path: p, old_text, new_text, expected_hash }) {
        const root = await fs.realpath(cfg.workspace);
        const file = await safePath(root, p);
        const src = await fs.readFile(file, 'utf8');
        if (expected_hash && sha256(src) !== expected_hash) throw new Error('File changed since read. Read it again.');
        const n = old_text ? src.split(old_text).length - 1 : 0;
        if (n !== 1) throw new Error(`old_text must match exactly once, matched ${n}. Read the file again.`);
        return lineDiff(src, src.replace(old_text, () => new_text), path.relative(root, file)).text;
      },
      async run({ path: p, old_text, new_text, expected_hash }, ctx) {
        const root = await fs.realpath(cfg.workspace);
        const file = await safePath(root, p);
        const src = await fs.readFile(file, 'utf8');
        if (expected_hash && sha256(src) !== expected_hash) throw new Error('File changed since read. Read it again.');
        const n = old_text ? src.split(old_text).length - 1 : 0;
        if (n !== 1) throw new Error(`old_text must match exactly once, matched ${n}. Read the file again.`);
        const next = src.replace(old_text, () => new_text);
        const diff = lineDiff(src, next, path.relative(root, file));
        await ctx?.checkpoint?.({ file: path.relative(root, file), before: Buffer.from(src), afterHash: sha256(next), added: diff.added, removed: diff.removed });
        await fs.writeFile(file, next);
        return `Edited ${p}`;
      } },
    { name: 'write_file', risk: 'write', description: 'Create a NEW file. Fails if it exists.',
      schema: obj({ path: str, content: str }, ['path', 'content']),
      async preview({ path: p, content }) {
        const root = await fs.realpath(cfg.workspace);
        const file = await safePath(root, p);
        const exists = await fs.stat(file).then(() => true, (e) => { if (e.code === 'ENOENT') return false; throw e; });
        if (exists) throw new Error(`File already exists: ${p}. Use edit_file.`);
        return lineDiff(null, content, path.relative(root, file)).text;
      },
      async run({ path: p, content }, ctx) {
        const root = await fs.realpath(cfg.workspace);
        const file = await safePath(root, p);
        const diff = lineDiff(null, content, path.relative(root, file));
        await ctx?.checkpoint?.({ file: path.relative(root, file), before: null, afterHash: sha256(content), added: diff.added, removed: diff.removed });
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, content, { flag: 'wx' });
        return `Created ${p}`;
      } },
    { name: 'run_tests', risk: 'exec', description: 'Run the project test command configured by the user.',
      schema: obj({}, []),
      async run(_a, ctx) {
        if (!cfg.testCommand) throw new Error('No test command configured (AGENTIC_TEST_CMD).');
        const r = await run(cfg.testCommand.split(' '), cfg.workspace, cfg.limits.toolTimeoutMs, ctx?.signal);
        return `exit ${r.code}\n${r.output}`;
      } },
    ...(rag ? [{ name: 'search_knowledge', risk: 'read', description: 'Semantic + keyword search over indexed project documents.',
      schema: obj({ query: str }, ['query']),
      async run({ query }) { return rag.format(await rag.search(query, 5)) || 'Nothing relevant indexed'; } }] : []),
  ];
}

function createRegistry(tools, cfg) {
  const map = new Map(tools.map((t) => [t.name, t]));
  return {
    names: () => [...map.keys()],
    get: (n) => map.get(n),
    specs: (allowed) => allowed.filter((n) => map.has(n)).map((n) => {
      const t = map.get(n);
      return { type: 'function', function: { name: n, description: t.description, parameters: t.schema } };
    }),
    async execute(name, rawArgs, { allowed, approve, signal, checkpoint }) {
      const t = map.get(name);
      if (!t || !allowed.includes(name)) return { ok: false, text: `Tool "${name}" is not available. Use: ${allowed.join(', ')}` };
      let args;
      try { args = typeof rawArgs === 'string' ? JSON.parse(rawArgs || '{}') : rawArgs || {}; }
      catch { return { ok: false, text: 'Arguments were not valid JSON' }; }
      const bad = validate(t.schema, args);
      if (bad) return { ok: false, text: `Bad arguments: ${bad}` };
      let preview;
      if (t.preview) {
        try { preview = await t.preview(args); }
        catch (e) { return { ok: false, text: `Error: ${e.message}` }; }
      }
      if (t.risk !== 'read' && !(await approve({ tool: name, args, risk: t.risk, preview }))) return { ok: false, text: 'The user denied this action. Do not retry it.' };
      try {
        const out = String(await t.run(args, { signal, checkpoint }));
        const max = cfg.limits.maxToolChars;
        const text = out.length <= max ? out : `${out.slice(0, max / 2)}\n...[truncated ${out.length - max} chars]...\n${out.slice(-max / 2)}`;
        return { ok: !(name === 'run_tests' && !out.startsWith('exit 0')), text, args };
      } catch (e) { return { ok: false, text: `Error: ${e.message}` }; }
    },
  };
}

module.exports = { builtinTools, createRegistry, safePath, walk, loadIgnore, lineDiff };
