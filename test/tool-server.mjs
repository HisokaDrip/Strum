// A stand-in server for the companies' REAL tools, which are less strict than our own requests. tests/real_tools.rs
// starts it. First it prints its address, then it answers every line on its input with all requests so far.

import http from 'node:http';
import { createInterface } from 'node:readline';
import { answer, png } from './mock-providers.mjs';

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
console.log(JSON.stringify({ base, png: png().toString('base64') }));
for await (const line of createInterface({ input: process.stdin })) if (line) console.log(JSON.stringify(calls.map(({ url, b, raw }) => ({ url, body: b, raw }))));
process.exit(0);
