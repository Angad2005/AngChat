'use strict';
const path = require('node:path');
const os = require('node:os');

module.exports = {
  baseUrl: process.env.LMSTUDIO_URL || 'http://127.0.0.1:1234',
  apiToken: process.env.LM_API_TOKEN || '',
  dbPath: process.env.AGENTIC_DB || path.join(os.homedir(), '.angchat', 'agentic.db'),
  workspace: path.resolve(process.env.AGENTIC_WORKSPACE || process.cwd()),
  testCommand: process.env.AGENTIC_TEST_CMD || '',
  // Keys must match `key` from GET /api/v1/models on YOUR machine.
  models: {
    main:  { key: process.env.MODEL_MAIN  || 'qwen/qwen3.5-4b', context: 8192, temperature: 0.2,
             evalBatchSize: 128, flashAttention: true, offloadKvCacheToGpu: false },
    heavy: { key: process.env.MODEL_HEAVY || 'qwen/qwen3.5-9b', context: 8192, temperature: 0.2,
             evalBatchSize: 128, flashAttention: true, offloadKvCacheToGpu: false },
    embed: { key: process.env.MODEL_EMBED || 'text-embedding-nomic-embed-text-v1.5' },
  },
  // role -> model profile. One profile for most roles = no VRAM swapping.
  roles: { planner: 'main', coder: 'main', reviewer: 'main', escalation: 'heavy' },
  limits: { maxSteps: 12, maxRetries: 3, maxToolChars: 6000, maxOutputTokens: 2048,
            toolTimeoutMs: 60000, requestTimeoutMs: 300000 },
};
