#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { EventEmitter } = require('events');

const root = path.resolve(__dirname, '..');

const useColor = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR && process.env.TERM !== 'dumb';
const style = (code) => (text) => (useColor ? `\x1b[${code}m${text}\x1b[0m` : String(text));
const rgb = (r, g, b) => (text) => (useColor ? `\x1b[38;2;${r};${g};${b}m${text}\x1b[0m` : String(text));
const color = {
  reset: style(0),
  bold: style(1),
  dim: style(2),
  italic: style(3),
  red: rgb(247, 118, 142),
  green: rgb(125, 206, 160),
  yellow: rgb(236, 203, 120),
  blue: rgb(122, 162, 247),
  cyan: rgb(125, 207, 255),
  accent: rgb(217, 119, 87),
  accent2: rgb(242, 160, 131),
  violet: rgb(187, 154, 247),
  white: rgb(230, 232, 240),
  muted: rgb(130, 136, 150)
};

const SPINNER_FRAMES = ['·', '✢', '✳', '✶', '✻', '✽', '✻', '✶', '✳', '✢'];
const stripAnsi = (text) => String(text).replace(/\x1b\[[0-9;]*m/g, '');
const clamp = (text, max) => (text.length > max ? `…${text.slice(-(max - 1))}` : text);

function gradient(text, from, to) {
  if (!useColor) return text;
  const chars = [...text];
  return chars.map((ch, index) => {
    const t = chars.length === 1 ? 0 : index / (chars.length - 1);
    const mix = (a, b) => Math.round(a + (b - a) * t);
    return `\x1b[38;2;${mix(from[0], to[0])};${mix(from[1], to[1])};${mix(from[2], to[2])}m${ch}`;
  }).join('') + '\x1b[0m';
}

function renderMarkdown(text) {
  const lines = String(text).split('\n');
  const out = [];
  let inCode = false;
  for (const raw of lines) {
    if (/^```/.test(raw.trim())) {
      inCode = !inCode;
      out.push(color.muted(inCode ? '┌─ code' : '└─'));
      continue;
    }
    if (inCode) {
      out.push(`${color.muted('│')} ${color.cyan(raw)}`);
      continue;
    }
    let line = raw.replace(/`([^`]+)`/g, (_, code) => color.accent2(code));
    line = line.replace(/\*\*([^*]+)\*\*/g, (_, value) => color.bold(value));
    if (/^#{1,6}\s/.test(line)) line = color.accent(color.bold(line.replace(/^#{1,6}\s+/, '')));
    else if (/^\s*[-*]\s/.test(line)) line = line.replace(/^(\s*)([-*])\s/, (_, space, bullet) => `${space}${color.accent(bullet)} `);
    else if (/^\s*\d+\.\s/.test(line)) line = line.replace(/^(\s*\d+\.)\s/, (_, num) => `${color.accent(num)} `);
    out.push(line);
  }
  return out.join('\n');
}

function createSpinner(initial = 'Thinking…') {
  if (!process.stdout.isTTY || !useColor) {
    return { start() {}, update() {}, stop() {} };
  }
  let timer = null;
  let frame = 0;
  let label = initial;
  const draw = () => {
    process.stdout.write(`\r\x1b[2K${color.accent(SPINNER_FRAMES[frame++ % SPINNER_FRAMES.length])} ${color.muted(label)}`);
  };
  return {
    start(next) {
      if (next) label = next;
      if (timer) return;
      draw();
      timer = setInterval(draw, 90);
    },
    update(next) {
      if (next) label = next;
    },
    stop() {
      if (!timer) return;
      clearInterval(timer);
      timer = null;
      process.stdout.write('\r\x1b[2K');
    }
  };
}

function banner({ provider, model, mode, project }) {
  if (!useColor) {
    console.log(`Chat CLI · ${provider}/${model} · ${mode} mode`);
    console.log('Type /help for commands. Conversations are saved locally.');
    return;
  }
  const title = `${gradient('✻ AngChat', [217, 119, 87], [187, 154, 247])}  ${color.muted('local-first coding agent')}`;
  const row = (label, value) => `${color.muted(label.padEnd(8))}${value}`;
  const lines = [
    title,
    '',
    row('provider', color.white(provider)),
    row('model', color.accent2(clamp(String(model), 56))),
    row('project', color.white(clamp(String(project), 56))),
    row('mode', `${color.accent(mode)} ${color.muted('· type /help for commands')}`)
  ];
  const width = Math.max(...lines.map(line => stripAnsi(line).length + 4), 60);
  const border = (left, right) => color.accent(`${left}${'─'.repeat(width - 2)}${right}`);
  const body = lines.map(line => `${color.accent('│')} ${line}${' '.repeat(Math.max(0, width - 3 - stripAnsi(line).length))}${color.accent('│')}`);
  console.log([border('╭', '╮'), ...body, border('╰', '╯')].join('\n'));
  console.log(color.muted('  Conversations are saved locally. /exit to quit.'));
}

function usage() {
  const heading = (text) => useColor ? color.accent(color.bold(text)) : text;
  const cmd = (text) => useColor ? color.white(text) : text;
  const desc = (text) => useColor ? color.muted(text) : text;
  console.log(`\n${gradient('✻ AngChat', [217, 119, 87], [187, 154, 247])}${useColor ? color.muted('  command line') : ''}\n`);
  console.log(heading('Usage'));
  console.log(`  ${cmd('chat [run] [--mode app|code]')}   ${desc('Start an interactive chat')}`);
  console.log(`  ${cmd('chat verify [test|lint|typecheck|build ...]')}`);
  console.log(`  ${cmd('chat brain search <query>')}`);
  console.log(`  ${cmd('chat brain list')}`);
  console.log(`  ${cmd('chat config')}\n`);
  console.log(heading('Interactive commands'));
  const rows = [
    ['/help', 'Show commands'],
    ['/new', 'Start a new conversation'],
    ['/sessions', 'List saved conversations'],
    ['/resume <session-id>', 'Continue a saved conversation'],
    ['/mode app|code', 'Switch between App and Code modes'],
    ['/project [path]', 'Show or change the project directory'],
    ['/tools on|off', 'Enable or disable tools for this run'],
    ['/status', 'Show current configuration'],
    ['/exit', 'Quit']
  ];
  for (const [command, text] of rows) {
    console.log(`  ${cmd(command.padEnd(24))} ${desc(text)}`);
  }
  console.log('');
}

async function verify(args) {
  const { ALLOWED_SCRIPTS, verifyProject } = require('../backend/verification');
  const requested = args.length ? args : undefined;
  if (requested?.some(name => !ALLOWED_SCRIPTS.has(name))) {
    throw new Error('Allowed verification scripts: test, lint, typecheck, build.');
  }
  const report = await verifyProject({ root, scripts: requested, task: 'CLI verification run' });
  for (const result of report.results) {
    const ok = result.status === 'passed';
    const badge = ok ? color.green('PASS') : color.red('FAIL');
    console.log(`\n${badge} ${color.bold(result.name)} ${color.muted(`(${result.durationMs} ms)`)}`);
    if (result.output) console.log(result.output);
  }
  const summary = `${report.reward.passed}/${report.reward.total} checks (${report.reward.score.toFixed(2)})`;
  const footer = report.status === 'passed' ? color.green(`Verification ${report.status}`) : color.red(`Verification ${report.status}`);
  console.log(`\n${footer} ${summary}`);
  console.log(color.muted(`Receipt saved to: ${report.receiptPath}`));
  if (report.status !== 'passed') process.exitCode = 1;
}

function brain(args) {
  const [action, ...terms] = args;
  const { db } = require('../backend/db');
  const memory = require('../backend/memory');
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'memory_entries'").get()) {
      throw new Error('Memory store is not initialized. Start Chat once before using brain commands.');
    }
    if (action === 'list') {
      console.log(JSON.stringify(memory.getRecentMemories(db, { ownerId: 'local', limit: 50 }), null, 2));
    } else if (action === 'search' && terms.length) {
      const rows = memory.searchMemory(db, { ownerId: 'local', query: terms.join(' '), limit: 20 });
      console.log(rows.length ? JSON.stringify(rows, null, 2) : 'No matching memories.');
    } else {
      throw new Error('Use "chat brain search <query>" or "chat brain list".');
    }
  } finally {
    db.close();
  }
}

function showConfig() {
  const filename = path.join(root, '.chat', 'config.json');
  const text = fs.readFileSync(filename, 'utf8');
  console.log(text);
}

function initializeCli() {
  require('dotenv').config({ path: path.join(root, 'backend', '.env'), quiet: true });
  const { db } = require('../backend/db');
  const { initializeDatabase } = require('../backend/initialize-database');
  const { DEFAULTS, normalizeSettings } = require('../backend/providers');
  const saved = initializeDatabase(db);
  const settings = normalizeSettings(saved ? {
    provider: saved.provider,
    model: saved.model,
    baseUrl: saved.base_url,
    temperature: saved.temperature,
    maxTokens: saved.max_tokens,
    toolsEnabled: saved.tools_enabled !== 0,
    inferenceEngine: saved.inference_engine || 'auto'
  } : {}, DEFAULTS);
  return { db, settings };
}

function showStatus(settings, mode, sessionId) {
  const { getWorkspaceDir } = require('../backend/tools');
  if (!useColor) {
    console.log(`Provider: ${settings.provider} · Model: ${settings.model}`);
    console.log(`Mode: ${mode} · Tools: ${settings.toolsEnabled ? 'on' : 'off'}`);
    console.log(`Project: ${getWorkspaceDir()}`);
    console.log(`Session: ${sessionId || '(new)'}`);
    return;
  }
  const row = (label, value) => `  ${color.muted(label.padEnd(9))}${value}`;
  console.log(`\n  ${color.accent('✻')} ${color.bold('Status')}`);
  console.log(row('provider', color.white(settings.provider)));
  console.log(row('model', color.accent2(settings.model)));
  console.log(row('mode', color.white(mode)));
  console.log(row('tools', settings.toolsEnabled ? color.green('on') : color.yellow('off')));
  console.log(row('project', color.white(getWorkspaceDir())));
  console.log(row('session', sessionId ? color.cyan(sessionId) : color.muted('(new)')) + '\n');
}

function listSessions(db) {
  const sessions = db.prepare(`SELECT id,title,mode,updated_at AS updatedAt
    FROM sessions WHERE owner_id='local' ORDER BY updated_at DESC LIMIT 20`).all();
  if (!sessions.length) {
    console.log(color.muted('No saved conversations.'));
    return;
  }
  if (!useColor) {
    for (const session of sessions) {
      console.log(`${session.id}  [${session.mode}]  ${session.title}  (${session.updatedAt})`);
    }
    return;
  }
  console.log(`\n  ${color.accent('✻')} ${color.bold('Saved conversations')}\n`);
  for (const session of sessions) {
    const badge = session.mode === 'code' ? color.accent(session.mode) : color.blue(session.mode);
    console.log(`  ${color.cyan(session.id)}  ${color.muted('[')}${badge}${color.muted(']')}  ${color.white(session.title)}  ${color.muted(`(${session.updatedAt})`)}`);
  }
  console.log('');
}

function createTurnUI() {
  const spinner = createSpinner('Thinking…');
  let streamed = '';
  let streaming = false;
  let headerPrinted = false;
  return {
    start() { spinner.start('Thinking…'); },
    status(message) {
      spinner.update(message);
      if (!streaming) spinner.start();
    },
    token(text) {
      if (!text) return;
      spinner.stop();
      if (!streaming) {
        if (!headerPrinted) {
          process.stdout.write(`\n${color.accent('●')} ${color.bold('AngChat')}\n  `);
          headerPrinted = true;
        } else {
          process.stdout.write('\n  ');
        }
        streaming = true;
      }
      streamed += text;
      process.stdout.write(text);
    },
    replace() {
      if (streaming) {
        process.stdout.write('\n');
        streaming = false;
      }
    },
    toolStart(name) {
      spinner.stop();
      if (streaming) {
        process.stdout.write('\n');
        streaming = false;
      }
      process.stdout.write(`  ${color.yellow('●')} ${color.bold(name)}\n`);
    },
    toolResult(ok, preview) {
      const badge = ok ? color.green('done') : color.red('error');
      const detail = preview ? color.muted(`  ${String(preview).replace(/\s+/g, ' ').slice(0, 140)}`) : '';
      process.stdout.write(`  ${color.muted('⎿')}  ${badge}${detail}\n`);
      spinner.start('Thinking…');
    },
    verification(report) {
      const passed = report.status === 'passed';
      const badge = passed ? color.green('passed') : color.red('failed');
      process.stdout.write(`  ${color.muted('⎿')}  verification ${badge}\n`);
    },
    error(message) {
      spinner.stop();
      if (streaming) {
        process.stdout.write('\n');
        streaming = false;
      }
      process.stdout.write(`\n${color.red('●')} ${color.red('Error: ')}${color.white(message)}\n`);
    },
    done(payload) {
      spinner.stop();
      if (!streamed && payload?.text) {
        process.stdout.write(`\n${color.accent('●')} ${color.bold('AngChat')}\n`);
        const rendered = renderMarkdown(payload.text);
        process.stdout.write(rendered.split('\n').map(line => `  ${line}`).join('\n') + '\n');
      } else if (streamed && !streamed.endsWith('\n')) {
        process.stdout.write('\n');
      }
      const meta = [];
      if (payload?.provider || payload?.model) meta.push(`${payload.provider || ''}/${payload.model || ''}`);
      const tools = payload?.tools || [];
      if (tools.length) meta.push(`${tools.length} tool${tools.length === 1 ? '' : 's'}`);
      if (payload?.usage?.total_tokens) meta.push(`${payload.usage.total_tokens} tokens`);
      if (payload?.mock) meta.push('mock');
      if (meta.length) process.stdout.write(color.muted(`  ${meta.join(' · ')}\n`));
    },
    cancel() {
      spinner.stop();
      if (streaming) {
        process.stdout.write('\n');
        streaming = false;
      }
    }
  };
}

function createStreamResponse({ onSession, ui }) {
  let buffer = '';
  const response = {
    writableEnded: false,
    status() { return this; },
    setHeader() {},
    flushHeaders() {},
    write(chunk) {
      buffer += String(chunk);
      let boundary;
      while ((boundary = buffer.indexOf('\n\n')) !== -1) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const event = frame.match(/^event:\s*(.+)$/m)?.[1];
        const data = frame.match(/^data:\s*(.+)$/m)?.[1];
        if (!event || !data) continue;
        let payload;
        try { payload = JSON.parse(data); } catch { continue; }
        if (event === 'session') onSession(payload);
        else if (event === 'status') ui.status(payload.message);
        else if (event === 'token') ui.token(payload.text || '');
        else if (event === 'replace') ui.replace(payload.text || '');
        else if (event === 'tool_start') ui.toolStart(payload.name);
        else if (event === 'tool_result') ui.toolResult(payload.ok, payload.preview || payload.status);
        else if (event === 'verification') ui.verification(payload);
        else if (event === 'error') ui.error(payload.error);
        else if (event === 'done') ui.done(payload);
      }
      return true;
    },
    end() { this.writableEnded = true; },
    json(payload) {
      if (payload?.error) ui.error(payload.error);
      this.writableEnded = true;
    }
  };
  return response;
}

async function interactive(args) {
  const { db, settings } = initializeCli();
  const { runHarness } = require('../backend/harness');
  const { getWorkspaceDir, setWorkspaceDir, persistWorkspaceDir } = require('../backend/tools');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
  rl.setPrompt(useColor ? `${color.accent('❯')} ` : '❯ ');
  let mode = args.includes('--mode') ? args[args.indexOf('--mode') + 1] : args.includes('--code') ? 'code' : 'app';
  if (!['app', 'code'].includes(mode)) {
    rl.close();
    db.close();
    throw new Error('Mode must be app or code.');
  }
  let sessionId = null;
  let toolsEnabled = settings.toolsEnabled !== false;
  let activeRequest = null;
  let activeUI = null;
  const interrupt = () => {
    if (activeRequest) {
      activeUI?.cancel();
      activeRequest.emit('close');
      activeRequest = null;
      activeUI = null;
      console.log(`\n${color.yellow('●')} ${color.muted('Generation stopped.')}`);
      if (process.stdin.isTTY) rl.prompt();
    } else {
      console.log(`\n${color.muted('Use /exit to quit.')}`);
      rl.prompt();
    }
  };
  rl.on('SIGINT', interrupt);
  banner({ provider: settings.provider, model: settings.model, mode, project: getWorkspaceDir() });
  if (process.stdin.isTTY) rl.prompt();

  try {
    for await (const rawLine of rl) {
      const line = rawLine.trim();
      if (!line) {
        rl.prompt();
        continue;
      }
      if (line.startsWith('/')) {
        const [command, ...parts] = line.slice(1).split(/\s+/);
        const argument = parts.join(' ');
        if (command === 'help') usage();
        else if (command === 'exit' || command === 'quit') break;
        else if (command === 'new') {
          sessionId = null;
          console.log(color.green('●') + ' Started a new conversation.');
        } else if (command === 'sessions') listSessions(db);
        else if (command === 'resume') {
          const found = db.prepare("SELECT id,mode FROM sessions WHERE id=? AND owner_id='local'").get(argument);
          if (!found) console.error(color.red('Session not found.'));
          else {
            sessionId = found.id;
            mode = found.mode;
            console.log(`${color.green('●')} Resumed ${color.cyan(sessionId)} in ${color.accent(mode)} mode.`);
          }
        } else if (command === 'mode') {
          if (!['app', 'code'].includes(argument)) console.error(color.red('Use /mode app or /mode code.'));
          else {
            mode = argument;
            console.log(`${color.green('●')} Switched to ${color.accent(mode)} mode.`);
          }
        } else if (command === 'project') {
          if (!argument) console.log(getWorkspaceDir());
          else {
            try {
              const projectPath = setWorkspaceDir(argument);
              persistWorkspaceDir();
              console.log(`${color.green('●')} Project directory: ${color.white(projectPath)}`);
            } catch (error) { console.error(color.red(`Could not change project: ${error.message}`)); }
          }
        } else if (command === 'tools') {
          if (!['on', 'off'].includes(argument)) console.error(color.red('Use /tools on or /tools off.'));
          else if (argument === 'on' && settings.toolsEnabled === false) console.error(color.red('Tools are disabled in the saved app settings.'));
          else {
            toolsEnabled = argument === 'on';
            console.log(`${color.green('●')} Tools ${toolsEnabled ? color.green('enabled') : color.yellow('disabled')} for this run.`);
          }
        } else if (command === 'status') showStatus({ ...settings, toolsEnabled: settings.toolsEnabled && toolsEnabled }, mode, sessionId);
        else console.error(color.red(`Unknown command: /${command}.`) + color.muted(' Type /help for help.'));
        if (process.stdin.isTTY) rl.prompt();
        continue;
      }

      const req = new EventEmitter();
      req.headers = { accept: 'text/event-stream' };
      activeRequest = req;
      const ui = createTurnUI();
      activeUI = ui;
      ui.start();
      let outputReceived = false;
      const res = createStreamResponse({
        onSession: payload => { sessionId = payload.sessionId; },
        ui: {
          start: () => ui.start(),
          status: message => ui.status(message),
          token: text => { if (text) outputReceived = true; ui.token(text); },
          replace: text => ui.replace(text),
          toolStart: name => { outputReceived = true; ui.toolStart(name); },
          toolResult: (ok, preview) => ui.toolResult(ok, preview),
          verification: report => ui.verification(report),
          error: message => ui.error(message),
          done: payload => ui.done(payload),
          cancel: () => ui.cancel()
        }
      });
      await runHarness({
        req,
        res,
        db,
        ownerId: 'local',
        settings,
        body: { prompt: line, mode, sessionId, stream: true, toolsEnabled }
      });
      ui.cancel();
      activeRequest = null;
      activeUI = null;
      if (!outputReceived && !res.writableEnded) process.stdout.write('\n');
      if (process.stdin.isTTY) rl.prompt();
    }
  } finally {
    activeUI?.cancel();
    activeRequest?.emit('close');
    rl.close();
    db.close();
  }
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === '--help' || command === '-h') return usage();
  if (!command) return interactive(args);
  if (command === 'run') return interactive(args);
  if (command === '--code' || command === '--mode') return interactive([command, ...args]);
  if (command === 'chat') return interactive(args);
  if (command === 'verify') return verify(args);
  if (command === 'brain') return brain(args);
  if (command === 'config') return showConfig();
  throw new Error(`Unknown command: ${command}`);
}

main().catch(error => {
  console.error(`${color.red('chat:')} ${error.message}`);
  process.exitCode = 1;
});
