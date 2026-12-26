'use strict';
// Deterministic task router: rules first, no model generation spent on obvious cases.

const FILE_RE = /(?:^|\s)([\w./-]+\.(?:js|cjs|mjs|ts|tsx|jsx|py|go|rs|java|md|json|css|html|sql))\b/gi;
const CHANGE_VERBS = /\b(fix|add|implement|change|update|edit|create|write|remove|delete|rename|refactor|patch|correct|introduce|move|split|replace|make|migrate)\b/i;
const IMPERATIVE = /^(please\s+)?(fix|add|implement|change|update|edit|create|write|remove|delete|rename|refactor|patch|correct|introduce|move|split|replace|make|migrate)\b/i;
const REQUEST = /\b(can|could|would|will)\s+you\b.*\b(fix|add|implement|change|update|edit|create|write|remove|delete|rename|refactor|patch|correct|introduce|move|split|replace|make|migrate)\b/i;
const DESIGN = /\b(refactor|architecture|redesign|migrate|migration|restructure|multi-file|across files|design)\b/i;
const QUESTION_START = /^(where|what|which|who|when|why|how|is|are|does|do|can|could|should|list|show|find|explain|describe|tell)\b/i;

function classifyTask(task) {
  const text = String(task || '').trim();
  const files = new Set([...text.matchAll(FILE_RE)].map((m) => m[1].toLowerCase()));
  const change = CHANGE_VERBS.test(text);
  const design = DESIGN.test(text);
  const questionLike = text.endsWith('?') || QUESTION_START.test(text);
  const imperative = IMPERATIVE.test(text) || REQUEST.test(text);
  if (questionLike && !imperative) return { kind: 'question', profile: 'main', tools: 'explore', agent: 'explorer', direct: true, reason: 'Question with no code change requested.' };
  if (!text) return { kind: 'question', profile: 'main', tools: 'explore', agent: 'explorer', direct: true, reason: 'Empty request.' };
  if (design) return { kind: 'design', profile: 'heavy', tools: 'code', agent: 'coder', direct: false, reason: 'Design or multi-file change request.' };
  if (change && files.size >= 3) return { kind: 'design', profile: 'heavy', tools: 'code', agent: 'coder', direct: false, reason: 'Change spans several files.' };
  if (change && files.size >= 2) return { kind: 'multi_edit', profile: 'main', tools: 'code', agent: 'coder', direct: false, reason: 'Small change across several named files.' };
  if (change) return { kind: 'edit', profile: 'main', tools: 'code', agent: 'coder', direct: false, reason: 'Code change request.' };
  return { kind: 'edit', profile: 'main', tools: 'code', agent: 'coder', direct: false, reason: 'Ambiguous request; let the planner decide.' };
}

module.exports = { classifyTask };
