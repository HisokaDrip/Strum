// Connections that use a subscription. Each one starts the company's own command-line tool, already
// installed and signed in on this computer, and reads the events it prints. Strum never sees or
// stores the sign-in itself. Formats were checked against the real tools in December 2026.

import { ModelError, isPic, isPdf } from './shared.js';

const parse = (line) => { try { return JSON.parse(line); } catch { return null; } };
const EFFORT = { quick: 'low', normal: 'medium', deep: 'high' };

/** Works out what went wrong from what a tool printed. */
export function cliError(who, text, loginHint) {
  const t = String(text || '').replace(/\u001b\[[0-9;]*m/g, '').trim();
  const low = t.toLowerCase();
  const short = t.split('\n').filter(Boolean).slice(-3).join(' ').slice(0, 320);
  if (/not logged in|not authenticated|please run \/login|authentication required|unauthori[sz]ed|sign in|401|login required|no .{0,12}credential/.test(low)) return new ModelError('auth', `${who} is not signed in. Open a terminal and run: ${loginHint}`);
  if (/usage limit|rate limit|limit reached|quota|too many requests|429|out of .{0,12}credits?|weekly limit/.test(low)) return new ModelError('limit', `${who} says your plan's limit is used up for now. ${short}`);
  if (/model.{0,60}(not found|not exist|not available|not supported|unknown|invalid|no access|may not)|unknown model|invalid model/.test(low)) return new ModelError('model', `${who} does not offer this model on your plan. ${short}`);
  if (/overloaded|529|503|temporarily unavailable/.test(low)) return new ModelError('busy', `${who} is busy right now. ${short}`);
  if (/enotfound|econnrefused|network|error sending request|timed out|fetch failed/.test(low)) return new ModelError('network', `${who} could not reach its server. ${short}`);
  return new ModelError('other', `${who} stopped with an error. ${short || 'It gave no reason.'}`);
}

/** Starts a tool and yields its output lines. Throws a ModelError when it fails without having answered. */
async function* start(host, { who, path, args, cwd, stdin, unset, signal, login, state }) {
  const proc = await host.run(path, args, { cwd, stdin, unset, signal });
  for await (const line of proc.lines) yield line;
  const end = await proc.done;
  if (signal?.aborted) throw new ModelError('stopped', 'Stopped.');
  if (!state.answered) throw cliError(who, state.error || end.stderr || (end.code ? `exit code ${end.code}` : 'It gave no answer.'), login);
}

async function withFolder(host, files, use) {
  const dir = await host.tempDir();
  try {
    const names = [];
    for (const [i, f] of files.entries()) { const n = `${i + 1}-${f.name.replace(/[^\w.-]+/g, '_')}`.slice(-70); await dir.write(n, { base64: f.base64 }); names.push(n); }
    return { dir, names };
  } catch (e) { await dir.remove(); throw e; }
}

/* ---------- Claude Code ---------- */
export async function* claudeCode({ host, path, model, system, prompt, files = [], tools = [], effort = 'normal', signal }) {
  const { dir } = await withFolder(host, [], null);
  const state = { answered: false, error: '' };
  try {
    await dir.write('system.txt', { text: system });
    const web = tools.includes('web');
    const content = files.filter((f) => isPic(f) || isPdf(f)).map((f) => ({ type: isPdf(f) ? 'document' : 'image', source: { type: 'base64', media_type: f.mime, data: f.base64 } }));
    content.push({ type: 'text', text: prompt });
    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--include-partial-messages', '--verbose',
      '--model', model, '--effort', EFFORT[effort], '--system-prompt-file', dir.join('system.txt'),
      '--tools', web ? 'WebSearch,WebFetch' : '', ...(web ? ['--allowedTools', 'WebSearch,WebFetch'] : []),
      '--strict-mcp-config', '--safe-mode', '--no-session-persistence'];
    const stdin = JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n';
    let use = null, gap = false;
    for await (const line of start(host, { who: 'Claude Code', login: 'claude auth login', path, args, cwd: dir.path, stdin, signal, state,
      unset: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT'] })) {
      const d = parse(line); if (!d) continue;
      if (d.type === 'stream_event') {
        const e = d.event;
        if (e?.type === 'content_block_start' && e.content_block?.type === 'text' && state.answered) gap = true;
        if (e?.type === 'content_block_delta' && e.delta?.type === 'text_delta') { state.answered = true; yield { text: (gap ? '\n\n' : '') + e.delta.text }; gap = false; }
        else if (/thinking|tool_use/.test(e?.content_block?.type || e?.delta?.type || '')) yield { thinking: true };
      } else if (d.type === 'user') {
        const s = JSON.stringify(d.tool_use_result ?? d.message?.content ?? '');
        for (const m of s.matchAll(/https?:\/\/[^\s"\\)<>\]]+/g)) yield { found: { url: m[0] } };
      } else if (d.type === 'result') {
        const u = d.usage || {};
        use = { in: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0), out: u.output_tokens || 0 };
        if (d.is_error || (d.subtype && d.subtype !== 'success')) { state.error = String(d.result || (d.errors || []).join(' ') || d.subtype); state.answered = false; }
      } else if (d.type === 'assistant' && d.message?.model === '<synthetic>') { state.error = (d.message.content || []).map((c) => c.text || '').join(' '); }
    }
    if (use) yield { usage: use };
  } finally { await dir.remove(); }
}

/* ---------- Codex (ChatGPT plan) ---------- */
const CODEX_BASE = ['exec', '--json', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'read-only', '--ignore-user-config', '--ignore-rules', '--color', 'never', '-c', 'approval_policy="never"'];

async function* codexRun({ host, path, args, cwd, stdin, signal, state }) {
  for await (const line of start(host, { who: 'Codex', login: 'codex login', path, args, cwd, stdin, signal, state, unset: ['OPENAI_API_KEY', 'CODEX_API_KEY'] })) {
    const d = parse(line); if (!d) continue;
    if (d.type === 'thread.started') state.thread = d.thread_id;
    else if (d.type === 'turn.failed' || d.type === 'error') state.error = d.error?.message || d.message || 'error';
    yield d;
  }
}
export async function* codexText({ host, path, model, system, prompt, files = [], tools = [], effort = 'normal', signal }) {
  const { dir, names } = await withFolder(host, files.filter((f) => isPic(f) || isPdf(f)), null);
  const state = { answered: false, error: '' };
  try {
    const pics = names.filter((n) => /\.(png|jpe?g|webp|gif)$/i.test(n)), others = names.filter((n) => !pics.includes(n));
    const args = [...CODEX_BASE, '-c', `web_search="${tools.includes('web') ? 'live' : 'disabled'}"`, '-c', `model_reasoning_effort="${EFFORT[effort]}"`, '-m', model, '-C', dir.path, ...pics.flatMap((n) => ['-i', dir.join(n)]), '-'];
    const stdin = `${system}\n\nAnswer in your reply. Do not create or change any files and do not run commands${others.length ? `, except to read these attached files in the current folder: ${others.join(', ')}` : ''}.\n\n${prompt}`;
    let use = null, first = true;
    for await (const d of codexRun({ host, path, args, cwd: dir.path, stdin, signal, state })) {
      if (d.type === 'item.completed' && d.item?.type === 'agent_message' && d.item.text) { state.answered = true; yield { text: (first ? '' : '\n\n') + d.item.text }; first = false; }
      else if (d.type === 'item.completed' && d.item?.type === 'web_search') { for (const r of d.item.results || []) if (r?.url) yield { found: { url: r.url, title: r.title } }; }
      else if (d.type?.startsWith('item.')) yield { thinking: true };
      else if (d.type === 'turn.completed') use = { in: d.usage?.input_tokens || 0, out: d.usage?.output_tokens || 0 };
    }
    if (use) yield { usage: use };
  } finally { await dir.remove(); }
}
/** Codex keeps the pictures it makes in its own home folder, one folder per run. */
export async function* codexImage({ host, path, prompt, files = [], shape = 'auto', signal }) {
  const { dir, names } = await withFolder(host, files.filter(isPic), null);
  const state = { answered: false, error: '' };
  try {
    const args = [...CODEX_BASE, '-c', 'web_search="disabled"', '-c', 'model_reasoning_effort="low"', '-C', dir.path, ...names.flatMap((n) => ['-i', dir.join(n)]), '-'];
    const stdin = `Use your built-in image generation tool once to ${names.length ? 'edit the attached picture' : 'make one picture'}${shape !== 'auto' ? ` in ${shape} shape` : ''}. Do not write code and do not run commands. Do not describe the picture afterwards, just say "done".\n\n${prompt}`;
    let said = '';
    for await (const d of codexRun({ host, path, args, cwd: dir.path, stdin, signal, state })) {
      if (d.type === 'item.completed' && d.item?.type === 'agent_message') said = d.item.text || said;
      if (d.type?.startsWith('item.')) yield { thinking: true };
      if (d.type === 'turn.completed') { state.answered = true; yield { usage: { in: d.usage?.input_tokens || 0, out: d.usage?.output_tokens || 0 } }; }
    }
    const home = host.env('CODEX_HOME') || host.join(host.home, '.codex');
    const spots = [state.thread && host.join(home, 'generated_images', state.thread), dir.path].filter(Boolean);
    for (const spot of spots) {
      const list = (await host.listDir(spot).catch(() => [])).filter((n) => /\.(png|jpe?g|webp|gif)$/i.test(n) && !names.includes(n));
      if (list.length) { const f = list[list.length - 1]; yield { picture: { base64: await host.readBase64(host.join(spot, f)) } }; return; }
    }
    throw new ModelError(/can'?t|cannot|unable|policy|not able/i.test(said) ? 'refused' : 'other', `Codex did not make a picture. ${said.slice(0, 200)}`.trim());
  } finally { await dir.remove(); }
}

/* ---------- Grok ---------- */
const GROK_BASE = ['--output-format', 'streaming-json', '--no-auto-update', '--no-subagents', '--no-memory', '--no-plan'];

export async function* grokText({ host, path, model, system, prompt, files = [], tools = [], effort = 'normal', signal }) {
  const { dir, names } = await withFolder(host, files.filter((f) => isPic(f) || isPdf(f)), null);
  const state = { answered: false, error: '' };
  try {
    await dir.write('system.txt', { text: system });
    await dir.write('prompt.txt', { text: names.length ? `Attached files are in the current folder. Read them first: ${names.join(', ')}\n\n${prompt}` : prompt });
    const live = tools.length > 0;
    const off = ['run_terminal_cmd', 'search_replace', 'write', 'image_gen', 'image_edit', 'image_to_video', 'reference_to_video', ...(live ? [] : ['web_search', 'web_fetch'])];
    const args = ['--prompt-file', dir.join('prompt.txt'), '--system-prompt-file', dir.join('system.txt'), '-m', model, '--effort', EFFORT[effort], ...GROK_BASE, '--disallowed-tools', off.join(','), '--permission-mode', 'dontAsk', '--max-turns', live || names.length ? '20' : '3'];
    let gap = false, use = null;
    for await (const line of start(host, { who: 'Grok', login: 'grok login', path, args, cwd: dir.path, signal, state, unset: ['XAI_API_KEY', 'GROK_CODE_XAI_API_KEY'] })) {
      const d = parse(line); if (!d) { if (/not authenticated|error/i.test(line)) state.error += `${line}\n`; continue; }
      if (d.type === 'text') { state.answered = true; yield { text: (gap ? '\n\n' : '') + d.data }; gap = false; }
      else if (d.type === 'thought') yield { thinking: true };
      else if (d.type === 'tool_call') { if (state.answered) gap = true; yield { thinking: true }; }
      else if (d.type === 'tool_call_update') { for (const m of JSON.stringify(d.rawOutput ?? d.content ?? '').matchAll(/https?:\/\/[^\s"\\)<>\]]+/g)) yield { found: { url: m[0] } }; }
      else if (d.type === 'error') { state.error = d.message; state.answered = false; }
      else if (d.type === 'end') use = { in: d.usage?.total_tokens ? d.usage.total_tokens - (d.usage.output_tokens || 0) : 0, out: d.usage?.output_tokens || 0 };
    }
    if (use) yield { usage: use };
  } finally { await dir.remove(); }
}
export async function* grokImage({ host, path, prompt, files = [], shape = 'auto', signal }) {
  const { dir, names } = await withFolder(host, files.filter(isPic), null);
  const state = { answered: false, error: '' };
  try {
    const tool = names.length ? 'image_edit' : 'image_gen';
    await dir.write('prompt.txt', { text: `Call the ${tool} tool exactly once${shape !== 'auto' ? ` with aspect_ratio "${shape}"` : ''}${names.length ? ` on ${names.map((n) => dir.join(n)).join(' and ')}` : ''}. Then stop and say "done". The picture:\n\n${prompt}` });
    const args = ['--prompt-file', dir.join('prompt.txt'), ...GROK_BASE, '--tools', names.length ? 'image_edit,read_file' : 'image_gen', '--always-approve', '--max-turns', '6'];
    let where = null, said = '', why = '';
    for await (const line of start(host, { who: 'Grok', login: 'grok login', path, args, cwd: dir.path, signal, state, unset: ['XAI_API_KEY', 'GROK_CODE_XAI_API_KEY'] })) {
      const d = parse(line); if (!d) { if (/not authenticated|error/i.test(line)) state.error += `${line}\n`; continue; }
      if (d.type === 'tool_call_update' && d.status === 'completed' && d.rawOutput?.path) where = d.rawOutput.path;
      else if (d.type === 'tool_call_update' && d.status === 'failed') why = d.rawOutput?.message || why;
      else if (d.type === 'text') said += d.data;
      else if (d.type === 'error') state.error = d.message;
      else if (d.type === 'end') state.answered = true;
      yield { thinking: true };
    }
    if (!where) throw why ? cliError('Grok', why, 'grok login') : new ModelError('other', `Grok did not make a picture. ${said.slice(0, 200)}`.trim());
    yield { picture: { base64: await host.readBase64(where) } };
  } finally { await dir.remove(); }
}

/* ---------- Antigravity (Google plan) ----------
   Written from Google's documentation. There was no way to run the real tool while building this, so it is marked "beta" in the app. */
export async function* antigravityText({ host, path, model, system, prompt, files = [], effort = 'normal', signal }) {
  const { dir, names } = await withFolder(host, files, null);
  const state = { answered: false, error: '' };
  try {
    const full = `${system}\n\nAnswer in your reply. Do not create or change files and do not run commands.${names.length ? ` Attached files are in the current folder: ${names.join(', ')}` : ''}\n\n${prompt}`;
    let ask = full;
    if (full.length > 6000 || /\.(cmd|bat)$/i.test(path)) { await dir.write('request.md', { text: full }); ask = 'Read the file request.md in the current folder and do what it says. Give the full answer in your reply.'; }
    const args = ['-p', ask, '--output-format', 'stream-json', '--model', model, '--effort', EFFORT[effort]];
    let use = null;
    for await (const line of start(host, { who: 'Antigravity', login: 'agy', path, args, cwd: dir.path, signal, state, unset: [] })) {
      const d = parse(line); if (!d) continue;
      if (d.event === 'step_update') { const s = d.step_update || {}; if (s.step_type === 'agent_response' && s.text_delta) { state.answered = true; yield { text: s.text_delta }; } else yield { thinking: true }; }
      else if (d.event === 'result') {
        const r = d.result || {}; use = { in: r.usage?.input_tokens || 0, out: (r.usage?.output_tokens || 0) + (r.usage?.thinking_tokens || 0) };
        if (r.status && r.status !== 'SUCCESS') { state.error = r.error || r.status; state.answered = false; } else if (!state.answered && r.response) { state.answered = true; yield { text: r.response }; }
      }
    }
    if (use) yield { usage: use };
  } finally { await dir.remove(); }
}

/* ---------- Is the tool installed and signed in? ---------- */
export async function checkTool(id, host) {
  const cmd = { 'claude-code': 'claude', codex: 'codex', 'grok-cli': 'grok', antigravity: 'agy' }[id];
  const path = await host.which(cmd);
  if (!path) return { installed: false, ready: false };
  const run = async (args, unset = []) => {
    const p = await host.run(path, args, { unset, timeout: 25000 });
    let out = ''; for await (const l of p.lines) out += `${l}\n`;
    const end = await p.done; return { out, all: `${out}\n${end.stderr || ''}`, code: end.code };
  };
  try {
    if (id === 'claude-code') { const r = await run(['auth', 'status'], ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDECODE']); const j = parse(r.out.slice(r.out.indexOf('{'), r.out.lastIndexOf('}') + 1)); return { installed: true, path, ready: !!j?.loggedIn, detail: j?.subscriptionType ? `Signed in, ${j.subscriptionType} plan` : j?.loggedIn ? 'Signed in' : 'Not signed in' }; }
    if (id === 'codex') { const r = await run(['login', 'status'], ['OPENAI_API_KEY']); const ok = /logged in/i.test(r.all) && !/not logged in/i.test(r.all); return { installed: true, path, ready: ok, detail: ok ? (/api key/i.test(r.all) ? 'Signed in with an API key' : 'Signed in with ChatGPT') : 'Not signed in' }; }
    if (id === 'grok-cli') {
      const r = await run(['models'], ['XAI_API_KEY', 'GROK_CODE_XAI_API_KEY']); const ok = !/not authenticated/i.test(r.all) && /available models/i.test(r.all);
      const models = [...r.out.matchAll(/^\s*[*-]\s+(\S+)/gm)].map((x) => x[1]);
      return { installed: true, path, ready: ok, models: ok && models.length ? models : null, detail: ok ? 'Signed in' : 'Not signed in' };
    }
    const r = await run(['models']); const ok = r.code === 0 && !/authentication required|not signed in|sign in/i.test(r.all);
    return { installed: true, path, ready: ok, detail: ok ? 'Signed in' : 'Not signed in' };
  } catch (e) { return { installed: true, path, ready: false, detail: e.message }; }
}
