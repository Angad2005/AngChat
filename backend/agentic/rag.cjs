'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { walk, loadIgnore } = require('./tools.cjs');

const TEXT = /\.(md|txt|js|cjs|mjs|ts|tsx|jsx|py|java|c|cpp|h|go|rs|json|yml|yaml|html|css|sql)$/i;
const tokens = (s) => (s.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().match(/[a-z0-9]{2,}/g) || []);

function chunk(text, size = 60, overlap = 10) {
  const lines = text.split('\n'), out = [];
  for (let i = 0; i < lines.length; i += size - overlap) {
    const body = lines.slice(i, i + size).join('\n').slice(0, 4000);
    if (body.trim()) out.push({ start: i + 1, end: Math.min(i + size, lines.length), body });
    if (i + size >= lines.length) break;
  }
  return out;
}

// Markdown: split on headings first, then split oversized sections by line window.
function chunkMarkdown(text, size = 60, overlap = 10) {
  const lines = text.split('\n');
  const starts = [];
  for (let i = 0; i < lines.length; i++) if (/^#{1,6}\s+/.test(lines[i])) starts.push(i);
  if (!starts.length) return chunk(text, size, overlap);
  if (starts[0] !== 0) starts.unshift(0);
  if (starts.length === 1) return chunk(text, size, overlap);
  const out = [];
  for (let k = 0; k < starts.length; k++) {
    const s = starts[k], e = k + 1 < starts.length ? starts[k + 1] : lines.length;
    if (e <= s) continue;
    if (e - s > size) {
      for (const p of chunk(lines.slice(s, e).join('\n'), size, overlap)) {
        out.push({ start: s + p.start, end: s + p.end, body: p.body });
      }
    } else {
      const body = lines.slice(s, e).join('\n').trimEnd().slice(0, 4000);
      if (body.trim()) out.push({ start: s + 1, end: e, body });
    }
  }
  return out;
}

const cosine = (a, b) => {
  let d = 0, x = 0, y = 0;
  for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; x += a[i] * a[i]; y += b[i] * b[i]; }
  return d / (Math.sqrt(x * y) || 1);
};

function createRag(store, llm, cfg) {
  async function index() {
    const root = await fs.realpath(cfg.workspace);
    const rules = await loadIgnore(root);
    const seen = new Set();
    let changed = 0;
    for await (const file of walk(root, root, rules)) {
      if (!TEXT.test(file) || /package-lock\.json$/.test(file) || (await fs.stat(file)).size > 300_000) continue;
      const rel = path.relative(root, file);
      const text = await fs.readFile(file, 'utf8');
      const hash = createHash('sha256').update(text).digest('hex');
      seen.add(rel);
      if (await store.fileHash(root, rel) === hash) continue;
      const parts = rel.toLowerCase().endsWith('.md') ? chunkMarkdown(text) : chunk(text);
      const vectors = [];
      for (let i = 0; i < parts.length; i += 16)   // nomic expects task prefixes
        vectors.push(...await llm.embed(parts.slice(i, i + 16).map((p) => `search_document: ${rel}\n${p.body}`.slice(0, 6000))));
      await store.replaceFile(root, rel, hash, parts.map((p, i) => ({ ...p, vector: vectors[i] })));
      changed++;
    }
    for (const rel of await store.files(root)) if (!seen.has(rel)) await store.removeFile(root, rel);
    return { files: seen.size, changed };
  }

  // Hybrid retrieval: exact path boost + BM25 + vector, merged by reciprocal rank fusion.
  async function search(query, k = 6) {
    const root = await fs.realpath(cfg.workspace);
    const rows = await store.chunks(root);
    if (!rows.length) return [];
    const q = [...new Set(tokens(query))];
    const docs = rows.map((r) => tokens(`${r.file} ${r.body}`));
    const avg = docs.reduce((n, d) => n + d.length, 0) / docs.length;
    const df = new Map(q.map((t) => [t, docs.filter((d) => d.includes(t)).length]));
    const bm25 = docs.map((d) => q.reduce((s, t) => {
      const f = d.filter((x) => x === t).length;
      const idf = Math.log(1 + (docs.length - df.get(t) + 0.5) / (df.get(t) + 0.5));
      return s + (f ? idf * (f * 2.2) / (f + 1.2 * (0.25 + 0.75 * d.length / avg)) : 0);
    }, 0));
    const lowerQuery = query.toLowerCase();
    const pathScores = rows.map((r) => {
      const rel = r.file.toLowerCase();
      let s = 0;
      for (const t of q) if (t.length >= 3 && rel.includes(t)) s += 1;
      if (lowerQuery.length >= 3 && rel.includes(lowerQuery)) s += 2;
      return s;
    });
    let sim = null;
    try { const [v] = await llm.embed([`search_query: ${query}`]); sim = rows.map((r) => cosine(v, r.vector)); }
    catch { /* embeddings down: keyword only */ }
    const fused = new Array(rows.length).fill(0);
    for (const scores of [bm25, sim, pathScores]) {
      if (!scores) continue;
      scores.map((s, i) => [s, i]).filter(([s]) => s > 0).sort((a, b) => b[0] - a[0]).slice(0, 30)
        .forEach(([, i], rank) => { fused[i] += 1 / (60 + rank); });
    }
    return fused.map((s, i) => [s, i]).filter(([s]) => s > 0).sort((a, b) => b[0] - a[0]).slice(0, k)
      .map(([score, i]) => ({ file: rows[i].file, start: rows[i].start, end: rows[i].end, body: rows[i].body, score }));
  }

  const format = (hits, budget = 6000) => {
    let out = '';
    for (const h of hits) {
      const block = `--- ${h.file}:${h.start}-${h.end}\n${h.body}\n`;
      if (out.length + block.length > budget) break;
      out += block;
    }
    return out;
  };

  return { index, search, format };
}

module.exports = { createRag, chunk, chunkMarkdown };
