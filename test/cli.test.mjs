// Runs the companies' REAL command-line tools (if they are installed) against a stand-in server.
// Set STRUM_CLI_DIR to the folder with claude, codex and grok in it. Without it these tests are skipped.

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
import { mkdtemp, writeFile, mkdir, chmod } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHost } from '../server/host-node.mjs';
import { Engine } from '../app/engine/engine.js';
import { answer, png } from './mock-providers.mjs';

const DIR = process.env.STRUM_CLI_DIR;
const skip = DIR && existsSync(path.join(DIR, 'claude')) ? false : 'STRUM_CLI_DIR is not set';

async function world() {
  const calls = [];
  const words = (x) => (typeof x === 'string' ? x : Array.isArray(x) ? x.map((c) => (typeof c === 'string' ? c : c.text || words(c.content || ''))).join('\n') : '');
  const server = http.createServer((req, res) => { const bufs = []; req.on('data', (c) => bufs.push(c)).on('end', () => {
    const raw = Buffer.concat(bufs).toString(); let b = {}; try { b = JSON.parse(raw); } catch { /* fine */ } calls.push({ url: req.url, b, raw }); if (raw.includes('HANG_NOW')) return;
    const sse = (ev) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); for (const [e, d] of ev) res.write(`${e ? `event: ${e}\n` : ''}data: ${typeof d === 'string' ? d : JSON.stringify(d)}\n\n`); res.end(); };
    const cut = (t) => t.match(/[\s\S]{1,20}/g);
    if (req.url.includes('/v1/messages') && !req.url.includes('count')) {
      const user = b.messages.filter((m) => m.role === 'user').map((m) => words(m.content)).join('\n');
      return sse([['message_start', { type: 'message_start', message: { id: 'm1', type: 'message', role: 'assistant', model: b.model, content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 1 } } }], ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }], ...cut(answer(b.model, user, words(b.system))).map((t) => ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: t } }]), ['content_block_stop', { type: 'content_block_stop', index: 0 }], ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 9 } }], ['message_stop', { type: 'message_stop' }]]);
    }
    if (req.url.includes('/images/')) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ data: [{ b64_json: png(40, 30).toString('base64'), mime_type: 'image/png' }] })); }
    if (req.url.endsWith('/responses')) {
      const user = words((b.input || []).filter((m) => m.role === 'user').map((m) => m.content).flat()); const text = answer(b.model, user);
      const it = { id: 'msg_1', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] };
      return sse([['response.created', { type: 'response.created', sequence_number: 0, response: { id: 'r1', object: 'response', status: 'in_progress', model: b.model, output: [] } }], ['response.output_item.added', { type: 'response.output_item.added', sequence_number: 1, output_index: 0, item: { ...it, status: 'in_progress', content: [] } }], ['response.output_text.delta', { type: 'response.output_text.delta', sequence_number: 2, item_id: 'msg_1', output_index: 0, content_index: 0, delta: text }], ['response.output_item.done', { type: 'response.output_item.done', sequence_number: 3, output_index: 0, item: it }], ['response.completed', { type: 'response.completed', sequence_number: 4, response: { id: 'r1', object: 'response', status: 'completed', model: b.model, output: [it], usage: { input_tokens: 20, input_tokens_details: { cached_tokens: 0 }, output_tokens: 6, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 26 } } }]]);
    }
    if (req.url.endsWith('/chat/completions')) {
      const c = (d, f = null, x = {}) => [null, { id: 'c1', object: 'chat.completion.chunk', created: 1, model: b.model, choices: [{ index: 0, delta: d, finish_reason: f }], ...x }];
      const usage = { usage: { prompt_tokens: 20, completion_tokens: 6, total_tokens: 26 } };
      const all = words((b.messages || []).filter((m) => m.role === 'user').map((m) => m.content).flat()); const tools = (b.tools || []).map((t) => (t.function || t).name);
      if (!b.stream) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ id: 'c', object: 'chat.completion', created: 1, model: b.model, choices: [{ index: 0, message: { role: 'assistant', content: 'x' }, finish_reason: 'stop' }], ...usage })); }
      if (/Call the image_gen tool/.test(all) && tools.includes('image_gen') && !b.messages.some((m) => m.role === 'tool')) return sse([c({ role: 'assistant', content: null, tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'image_gen', arguments: '{"prompt":"a kite","aspect_ratio":"3:4"}' } }] }), c({}, 'tool_calls', usage), [null, '[DONE]']]);
      return sse([c({ role: 'assistant', content: '' }), ...cut(answer(b.model, all, words(b.messages?.[0]?.content))).map((t) => c({ content: t })), c({}, 'stop', usage), [null, '[DONE]']]);
    }
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(req.url.includes('models') ? '{"object":"list","data":[{"id":"grok-4.7","object":"model"},{"id":"grok-4.6","object":"model"}]}' : '{}');
  }); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${server.address().port}`;
  // Small wrappers stand for "installed and signed in": they point the real tool at the stand-in server.
  const root = await mkdtemp(path.join(process.env.HOME || tmpdir(), '.strum-cli-')), bin = path.join(root, 'bin'), home = path.join(root, 'home');
  await mkdir(bin, { recursive: true }); await mkdir(path.join(home, '.grok'), { recursive: true });
  await writeFile(path.join(home, '.grok', 'config.toml'), `[endpoints]\nxai_api_base_url = "${base}/v1"\n[model."grok-4.7"]\nmodel = "grok-4.7"\nbase_url = "${base}/v1"\napi_key = "x"\n[models]\ndefault = "grok-4.7"\n`);
  const sh = async (name, body) => { const p = path.join(bin, name); await writeFile(p, `#!/bin/bash\n${body}\n`); await chmod(p, 0o755); };
  await sh('claude', `if [ "$1" = auth ]; then echo '{"loggedIn":true,"subscriptionType":"max"}'; exit; fi\nexport HOME=${home} ANTHROPIC_BASE_URL=${base} ANTHROPIC_API_KEY=k CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1\nexec ${DIR}/claude "$@"`);
  await sh('codex', `if [ "$1" = login ]; then echo "Logged in using ChatGPT"; exit; fi\nexport HOME=${home} CODEX_HOME=${home}/.codex OPENAI_API_KEY=k; mkdir -p $CODEX_HOME\nshift; exec ${DIR}/codex exec -c 'model_provider="mock"' -c 'model_providers.mock={name="mock",base_url="${base}/v1",wire_api="responses",env_key="OPENAI_API_KEY"}' "$@"`);
  await sh('grok', `if [ "$1" = models ]; then echo "Available models:"; echo "  * grok-4.7 (default)"; exit; fi\nexport HOME=${home} XAI_API_KEY=x\nexec ${DIR}/grok "$@"`);
  const host = createHost({ dataDir: path.join(root, 'data'), outDir: path.join(root, 'out'), env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '', XAI_API_KEY: '', GEMINI_API_KEY: '' } });
  await host.store.set('settings', { autoRank: false, describe: false });
  const engine = new Engine(host); await engine.start(); await engine.checking;
  return { engine, calls, end: () => { server.closeAllConnections(); server.close(); }, async go(req) { const { sessionId, runId } = await engine.run(req); await engine.wait(runId); const s = await engine.session(sessionId); return { s, run: s.runs.at(-1) }; } };
}

test('all three plans together: split, run, and joined, using the real tools', { skip, timeout: 90000 }, async () => {
  const w = await world();
  assert.deepEqual(w.engine.connections.filter((c) => c.status === 'ready').map((c) => c.id), ['claude-code', 'codex', 'grok-cli']);
  assert.match(w.engine.conn('claude-code').detail, /max plan/);
  const code = await w.go({ prompt: 'Fix this bug in my python script' }); assert.equal(code.run.status, 'done', code.run.error); assert.equal(code.run.parts[0].via, 'claude-code'); assert.match(code.run.result.text, /Hello from claude-opus-5-6/);
  const claude = w.calls.find((c) => c.url.includes('/v1/messages')); assert.equal((claude.b.tools || []).length, 0, 'Claude Code was started without any tools'); assert.match(JSON.stringify(claude.b.system), /Do the whole request/);
  const write = await w.go({ prompt: 'write a poem about rain' }); assert.equal(write.run.status, 'done', write.run.error); assert.equal(write.run.parts[0].via, 'codex'); assert.match(write.run.result.text, /Hello from gpt-6.3-astra/);
  const social = await w.go({ prompt: 'what are people saying about chai on X' }); assert.equal(social.run.status, 'done', social.run.error); assert.equal(social.run.parts[0].via, 'grok-cli'); assert.match(social.run.result.text, /Hello from grok-4.7/);
  const pic = await w.go({ prompt: 'draw a picture of a kite' }); assert.equal(pic.run.status, 'done', pic.run.error);
  const p = pic.run.parts[0]; assert.equal(p.via, 'grok-cli', `made through ${p.via}`); assert.equal(pic.s.files[p.files[0]].mime, 'image/png');
  w.end();
});

test('a picture sent to Claude Code arrives as a picture', { skip, timeout: 60000 }, async () => {
  const w = await world();
  const { run } = await w.go({ prompt: 'What does this error mean?', attachments: [{ name: 'shot.png', mime: 'image/png', base64: png().toString('base64') }] });
  assert.equal(run.status, 'done', run.error);
  const all = w.calls.map((c) => c.raw).join('\n'); assert.match(all, /"type":"image"|input_image/); w.end();
});

test('stopping a run ends the tool too', { skip, timeout: 60000 }, async () => {
  const w = await world(); const { runId, sessionId } = await w.engine.run({ prompt: 'Fix this bug in my python script HANG_NOW' });
  await new Promise((r) => setTimeout(r, 1500)); const running = () => execSync('ps -eo args').toString().split('\n').filter((l) => l.includes('--input-format stream-json') && !l.includes('grep')).length; assert.ok(running() > 0, 'the tool is running'); const done = w.engine.wait(runId); w.engine.stop(runId); await done; assert.equal((await w.engine.session(sessionId)).runs[0].status, 'stopped'); await new Promise((r) => setTimeout(r, 1200)); assert.equal(running(), 0, 'nothing is left running'); w.end();
});
