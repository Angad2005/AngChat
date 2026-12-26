// Agent mode browser client. Renders only with textContent, never innerHTML.
// Usage: runAgentTask('fix the login bug', (type, data) => render(type, data), signal, { planOnly })
let agentHistory = [];
let lastAgentRunId = null;

async function runAgentTask(task, onEvent, signal, extra = {}) {
  const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
  const res = await post('/api/agentic/run', { task, history: agentHistory, ...extra });
  if (!res.ok) throw new Error(`Agent run failed: ${res.status}`);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const frames = buffer.split('\n\n');
    buffer = frames.pop();
    for (const frame of frames) {
      if (!frame.startsWith('data: ')) continue;
      const { type, data } = JSON.parse(frame.slice(6));
      if (type === 'approval') {
        const detail = [data.preview, JSON.stringify(data.args, null, 2)].filter(Boolean).join('\n\n');
        const allow = !signal?.aborted && window.confirm(`Allow ${data.tool}?\n\n${detail}`);
        if (!signal?.aborted) {
          try { await post('/api/agentic/approve', { id: data.id, allow }, signal); }
          catch (error) { if (error?.name !== 'AbortError') throw error; }
        }
      }
      if (type === 'final' && data.runId) {
        lastAgentRunId = data.runId;
        if (!data.planOnly) {
          agentHistory.push({ role: 'user', content: task.slice(0, 500) }, { role: 'assistant', content: String(data.answer || '').slice(0, 500) });
          agentHistory = agentHistory.slice(-6);
        }
      }
      onEvent(type, data);   // render with textContent, never innerHTML
    }
  }
}
window.runAgentTask = runAgentTask;

function appendAgentEvent(log, type, data) {
  const line = document.createElement('div');
  if (type === 'context') {
    const rules = data.projectRules ? ` · rules: ${data.projectRules}${data.rulesTruncated ? ' (truncated)' : ''}` : '';
    line.textContent = `sources: ${(data.sources || []).join(', ') || 'none'}${rules}`;
  } else if (type === 'route') {
    line.textContent = `route: ${data.kind} → ${data.agent} (${data.reason})`;
  } else if (type === 'plan') {
    line.textContent = `plan (${data.complexity}):\n` + (data.steps || []).map((s, i) => `${i + 1}. [${s.agent}] ${s.task}`).join('\n');
  } else if (type === 'step') {
    line.textContent = `step ${Number(data.index) + 1}, attempt ${Number(data.attempt) + 1}${data.escalated ? ' (heavy model)' : ''} · ${data.agent}`;
  } else if (type === 'tool_call') {
    line.textContent = `tool_call ${data.name} ${data.args}`;
  } else if (type === 'tool_result') {
    line.textContent = `tool_result ${data.name} ${data.ok ? 'ok' : 'failed'}${data.preview ? ` · ${data.preview}` : ''}`;
  } else if (type === 'approval') {
    line.textContent = `approval requested: ${data.tool}`;
  } else if (type === 'error') {
    line.textContent = `error: ${data.message}`;
  } else {
    return;
  }
  log.append(line);
  log.scrollIntoView?.({ block: 'end' });
}

async function agentPostJson(url, body) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

async function sendAgenticMessageUI() {
  let raw = prompt.value.trim();
  if (!raw || $('#runBtn').disabled) return;
  if (raw === '/index') {
    prompt.value = '';
    const result = await agentPostJson('/api/agentic/index', {});
    drawMessage(`Indexed ${result.files} files (${result.changed} changed).`, 'assistant');
    return;
  }
  if (raw === '/undo') {
    prompt.value = '';
    if (!lastAgentRunId) throw new Error('Nothing to undo yet.');
    const result = await agentPostJson(`/api/agentic/runs/${encodeURIComponent(lastAgentRunId)}/undo`, {});
    const text = result.restored?.length ? `Restored: ${result.restored.join(', ')}` : 'Nothing was restored.';
    const conflicts = result.conflicts?.length ? `\nConflicts (changed by hand): ${result.conflicts.join(', ')}` : '';
    drawMessage(`${text}${conflicts}`, 'assistant');
    return;
  }
  const planOnly = raw.startsWith('/plan ');
  if (planOnly) raw = raw.slice(6).trim();
  if (!raw) return;
  $('#runBtn').disabled = true;
  $('#stopBtn').classList.remove('hidden');
  $('#runStatus').textContent = planOnly ? 'Planning…' : 'Agent working…';
  drawMessage(planOnly ? `/plan ${raw}` : raw, 'user');
  prompt.value = '';
  const drawn = drawMessage('', 'assistant');
  const log = document.createElement('div');
  log.className = 'agentLog';
  drawn.bubble.append(log);
  abortRun = new AbortController();
  try {
    await runAgentTask(raw, (type, data) => {
      appendAgentEvent(log, type, data);
      if (type === 'plan' && Array.isArray(data.steps)) $('#runStatus').textContent = `Planned ${data.steps.length} step(s)…`;
      if (type === 'final') {
        const answer = document.createElement('div');
        answer.className = 'agentAnswer';
        let text = data.answer || '';
        if (data.changedFiles?.length) text += `\n\nChanged files: ${data.changedFiles.join(', ')}`;
        if (data.verificationLevel && data.verificationLevel !== 'unverified') text += `\n\nCheck level: ${data.verificationLevel}`;
        if (data.warnings?.length) text += `\n\nWarnings: ${data.warnings.join('; ')}`;
        answer.textContent = text;
        drawn.bubble.append(answer);
        $('#runStatus').textContent = data.planOnly ? 'Plan ready'
          : data.verified ? 'Agent verified'
          : data.ok ? `Agent finished (${data.verificationLevel || 'unverified'})` : 'Agent failed';
        activity?.('Agent run finished');
      } else if (type === 'error') {
        $('#runStatus').textContent = 'Agent failed';
      }
    }, abortRun.signal, planOnly ? { planOnly: true } : {});
  } catch (error) {
    if (error?.name === 'AbortError') {
      $('#runStatus').textContent = 'Stopped';
    } else {
      const line = document.createElement('div');
      line.textContent = `Agent error: ${error.message}`;
      log.append(line);
      $('#runStatus').textContent = 'Agent failed';
    }
  } finally {
    $('#runBtn').disabled = false;
    $('#stopBtn').classList.add('hidden');
    abortRun = null;
  }
}
window.sendAgenticMessageUI = sendAgenticMessageUI;
