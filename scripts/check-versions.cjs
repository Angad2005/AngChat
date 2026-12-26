'use strict';
// Usage (repo root): node scripts/check-versions.cjs
// Floors are as checked on 26 December 2026. Raise them when new security releases appear.
const fs = require('node:fs');

const NODE_FLOOR = { 22: '22.24.0', 24: '24.24.0', 26: '26.15.0' };
const older = (a, b) => a.split('.').map(Number).reduce((r, n, i) => r || n - Number(b.split('.')[i]), 0) < 0;

function checkNode(version) {
  const floor = NODE_FLOOR[version.split('.')[0]];
  if (!floor) return [`FAIL Node ${version}: not a supported LTS line (use 24, 26 or 22)`];
  return [older(version, floor) ? `FAIL Node ${version}: upgrade to ${floor} or later (security fixes)` : `OK   Node ${version}`];
}

function checkLock(lock, label) {
  const out = [];
  for (const [key, info] of Object.entries(lock.packages || {})) {
    const name = key.split('node_modules/').pop();
    const v = info.version;
    if (name === 'body-parser') {
      const floor = v.startsWith('1.') ? '1.20.9' : '2.4.0';
      out.push(older(v, floor) ? `FAIL ${label}: body-parser ${v}, need ${floor} or later` : `OK   ${label}: body-parser ${v}`);
    }
    if (name === 'express') {
      out.push(v.startsWith('4.') ? `WARN ${label}: express ${v}, 4.x support ends 31 Dec 2027` : `OK   ${label}: express ${v}`);
    }
  }
  return out;
}

if (require.main === module) {
  const lines = checkNode(process.versions.node);
  for (const file of ['package-lock.json', 'backend/package-lock.json']) {
    if (fs.existsSync(file)) lines.push(...checkLock(JSON.parse(fs.readFileSync(file, 'utf8')), file));
  }
  console.log(lines.join('\n'));
  process.exitCode = lines.some((l) => l.startsWith('FAIL')) ? 1 : 0;
}

module.exports = { checkNode, checkLock };
