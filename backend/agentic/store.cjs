'use strict';
// db = { run(sql, params[]), all(sql, params[]) } — sync or async. Adapters below.

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS ag_files(root TEXT, file TEXT, hash TEXT, PRIMARY KEY(root,file))`,
  `CREATE TABLE IF NOT EXISTS ag_chunks(id INTEGER PRIMARY KEY, root TEXT, file TEXT, start INTEGER, "end" INTEGER, body TEXT, vector BLOB)`,
  `CREATE INDEX IF NOT EXISTS ag_chunks_file ON ag_chunks(root,file)`,
  `CREATE TABLE IF NOT EXISTS ag_memory(id INTEGER PRIMARY KEY, root TEXT, kind TEXT, text TEXT, created INTEGER)`,
  `CREATE TABLE IF NOT EXISTS ag_events(id INTEGER PRIMARY KEY, run_id TEXT, type TEXT, data TEXT, created INTEGER)`,
  `CREATE TABLE IF NOT EXISTS ag_checkpoints(id INTEGER PRIMARY KEY, run_id TEXT, root TEXT, file TEXT, before BLOB, after_hash TEXT, created INTEGER)`,
  `CREATE INDEX IF NOT EXISTS ag_checkpoints_run ON ag_checkpoints(run_id)`,
];

async function createStore(db) {
  for (const sql of SCHEMA) await db.run(sql, []);
  const toBlob = (v) => Buffer.from(v.buffer, v.byteOffset, v.byteLength);
  const fromBlob = (b) => new Float32Array(Uint8Array.from(b).buffer);
  return {
    async fileHash(root, file) { return (await db.all(`SELECT hash FROM ag_files WHERE root=? AND file=?`, [root, file]))[0]?.hash; },
    async files(root) { return (await db.all(`SELECT file FROM ag_files WHERE root=?`, [root])).map((r) => r.file); },
    async removeFile(root, file) {
      await db.run(`DELETE FROM ag_chunks WHERE root=? AND file=?`, [root, file]);
      await db.run(`DELETE FROM ag_files WHERE root=? AND file=?`, [root, file]);
    },
    async replaceFile(root, file, hash, parts) {
      await this.removeFile(root, file);
      for (const p of parts)
        await db.run(`INSERT INTO ag_chunks(root,file,start,"end",body,vector) VALUES(?,?,?,?,?,?)`,
          [root, file, p.start, p.end, p.body, toBlob(p.vector)]);
      await db.run(`INSERT INTO ag_files(root,file,hash) VALUES(?,?,?)`, [root, file, hash]); // last: crash = reindex
    },
    async chunks(root) {
      return (await db.all(`SELECT file,start,"end",body,vector FROM ag_chunks WHERE root=?`, [root]))
        .map((r) => ({ ...r, vector: fromBlob(r.vector) }));
    },
    async remember(root, kind, text) {
      await db.run(`INSERT INTO ag_memory(root,kind,text,created) VALUES(?,?,?,?)`, [root, kind, String(text).slice(0, 500), Date.now()]);
    },
    async memories(root, limit = 8) {
      return db.all(`SELECT id,kind,text FROM ag_memory WHERE root=? ORDER BY id DESC LIMIT ?`, [root, limit]);
    },
    async deleteMemory(root, id) {
      const result = await db.run(`DELETE FROM ag_memory WHERE root=? AND id=?`, [root, id]);
      return result?.changes ?? 0;
    },
    async event(runId, type, data) {
      await db.run(`INSERT INTO ag_events(run_id,type,data,created) VALUES(?,?,?,?)`, [runId, type, JSON.stringify(data), Date.now()]);
    },
    async addCheckpoint(runId, root, file, before, afterHash) {
      await db.run(`INSERT INTO ag_checkpoints(run_id,root,file,before,after_hash,created) VALUES(?,?,?,?,?,?)`,
        [runId, root, file, before == null ? null : Buffer.from(before), afterHash, Date.now()]);
    },
    async checkpoints(runId) {
      const rows = await db.all(`SELECT file, before, after_hash FROM ag_checkpoints WHERE run_id=? ORDER BY id ASC`, [runId]);
      return rows.map((r) => ({ file: r.file, before: r.before == null ? null : Buffer.from(r.before), after_hash: r.after_hash }));
    },
  };
}

// Adapter for the backend's synchronous SQLite library (better-sqlite3 or node:sqlite).
const fromSyncDb = (d) => ({
  run: (s, p) => d.prepare(s).run(...p),
  all: (s, p) => d.prepare(s).all(...p),
});

module.exports = { createStore, fromSyncDb };
