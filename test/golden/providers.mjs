// Records what the JavaScript connections send to each company and what they make of the answer, also when
// things go wrong. Nothing leaves the computer: the "host" below only hands back canned answers.
// Run: node test/golden/providers.mjs

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as api from '../../app/engine/providers/api.js';

const PNG = 'iVBORw0KGgo=', JPG = '/9j/4AAQ', PDF = 'JVBERi0=';
const FILES = [{ name: 'a "b".png', mime: 'image/png', base64: PNG }, { name: 'c.pdf', mime: 'application/pdf', base64: PDF }, { name: 'd.mp3', mime: 'audio/mpeg', base64: 'SUQz' }, { name: 'e.jpg', mime: 'image/jpeg', base64: JPG }];
const sse = (...events) => events.map((e) => (typeof e === 'string' ? e : `data: ${JSON.stringify(e)}\n\n`)).join('');
const T = { system: 'Be kind.', prompt: 'Hi é 🎸' }, P = { prompt: 'a kite', shape: '3:4' };
const FAILS = [[401, '{"error":{"message":"bad key"}}'], [429, '{"error":{"message":"slow down"}}'], [402, '{"error":{"message":"no credits"}}'], [404, '{"error":{"message":"no such model"}}'], [503, 'oops']];

const claude = (type, x = {}) => ({ type, ...x }), delta = (d) => claude('content_block_delta', { delta: d });
const CASES = [
  // Anthropic
  ['anthropicText', { ...T, files: FILES, tools: ['web'], effort: 'deep' }, 200, sse(claude('message_start', { message: { usage: { input_tokens: 5, cache_read_input_tokens: 7, cache_creation_input_tokens: 1 } } }), 'event: ping\ndata: {"type":"ping"}\n\n', claude('content_block_start', { content_block: { type: 'thinking' } }), delta({ type: 'thinking_delta', thinking: 'x' }),
    claude('content_block_start', { content_block: { type: 'web_search_tool_result', content: [{ url: 'https://a.b/1', title: 'One' }, { title: 'no address' }, { url: 'https://a.b/2' }] } }), claude('content_block_start', { content_block: { type: 'web_search_tool_result', content: { error_code: 'x' } } }), delta({ type: 'text_delta', text: 'Hello ' }), delta({ type: 'citations_delta', citation: { url: 'https://a.b/1', title: 'One' } }), delta({ type: 'text_delta', text: '🎸' }), claude('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 9 } }))],
  ['anthropicText', T, 200, sse(delta({ type: 'text_delta', text: 'Half' }), claude('message_delta', { delta: { stop_reason: 'max_tokens' }, usage: { output_tokens: 3 } }))], ['anthropicText', { ...T, effort: 'quick' }, 200, sse(claude('message_delta', { delta: { stop_reason: 'refusal' } }))],
  ['anthropicText', T, 200, sse(delta({ type: 'text_delta', text: 'a' }), claude('error', { error: { type: 'overloaded_error', message: 'Overloaded' } }))], ['anthropicText', T, 200, sse(claude('error', { error: { type: 'api_error' } }))], ['anthropicText', T, 200, ''],
  // OpenAI and xAI
  ...['openaiText', 'xaiText'].flatMap((f) => [
    [f, { ...T, files: FILES, tools: ['web'] }, 200, sse({ type: 'response.created' }, { type: 'response.reasoning_summary_text.delta', delta: 'x' }, { type: 'response.web_search_call.searching' }, { type: 'response.output_text.delta', delta: 'Hi' }, { type: 'response.output_text.annotation.added', annotation: { url: 'https://a.b', title: 'A' } }, { type: 'response.output_text.annotation.added', annotation: { type: 'file' } }, { type: 'response.completed', response: { usage: { input_tokens: 3, output_tokens: 4, cost_in_usd_ticks: 25000000 } } }, 'data: [DONE]\n\n', { type: 'response.output_text.delta', delta: 'never' })],
    [f, { ...T, tools: ['x'], effort: 'deep' }, 200, sse({ type: 'response.x_search_call.done' }, { type: 'response.incomplete', response: { usage: { input_tokens: 1 } } })], [f, T, 200, sse({ type: 'response.refusal.done', refusal: 'I will not.' })], [f, T, 200, sse({ type: 'response.refusal.done' })],
    [f, T, 200, sse({ type: 'response.failed', response: { error: { code: 'rate_limit_exceeded', message: 'Slow' } } })], [f, T, 200, sse({ type: 'error', code: 'server_error', message: 'Down' })], [f, T, 200, sse({ type: 'error', error: { message: 'Odd' } })], [f, T, 200, sse({ type: 'response.done', response: {} })],
  ]),
  ['openaiImage', { ...P, effort: 'quick' }, 200, JSON.stringify({ data: [{ b64_json: PNG }], usage: { input_tokens: 2, output_tokens: 3 } })], ['openaiImage', { ...P, shape: 'auto', files: FILES }, 200, JSON.stringify({ data: [{ b64_json: JPG }] })], ['openaiImage', P, 200, '{"data":[]}'], ['openaiImage', P, 200, 'not json'], ['openaiImage', { ...P, shape: '16:9', effort: 'deep' }, 400, '{"error":{"message":"Your request was blocked by our safety system"}}'],
  ['xaiImage', P, 200, JSON.stringify({ data: [{ b64_json: 'UklGRg==' }], usage: { cost_in_usd_ticks: 700000000 } })], ['xaiImage', { ...P, files: FILES.slice(0, 1) }, 200, JSON.stringify({ data: [{ b64_json: 'AAAA', mime_type: 'image/gif' }] })], ['xaiImage', { ...P, files: FILES }, 200, '{}'],
  // Google
  ['geminiAny', { ...T, files: FILES, tools: ['web'], effort: 'quick' }, 200, sse({ candidates: [{ content: { parts: [{ text: 'thinking', thought: true }, { text: 'Hi' }, { text: '' }] } }] }, { candidates: [{ content: { parts: [{ text: ' there' }] }, finishReason: 'STOP', groundingMetadata: { groundingChunks: [{ web: { uri: 'https://g.h', title: 'G' } }, {}] } }], usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 5, thoughtsTokenCount: 6 } })],
  ['geminiAny', T, 200, sse({ candidates: [{ finishReason: 'MAX_TOKENS' }] })], ['geminiAny', T, 200, sse({ candidates: [{ finishReason: 'SAFETY' }] })], ['geminiAny', T, 200, sse({ promptFeedback: { blockReason: 'OTHER' } })], ['geminiAny', T, 200, sse({ error: { code: 429, message: 'Quota' } })], ['geminiAny', T, 200, sse({ error: { code: 500, message: 'Bad' } })],
  ['geminiAny', { ...P, files: FILES, picture: true }, 200, sse({ candidates: [{ content: { parts: [{ text: 'Here' }, { inlineData: { data: PNG } }] } }] }, { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/webp', data: 'UklG' } }] }, finishReason: 'STOP' }] })], ['geminiAny', { ...P, shape: 'auto', picture: true, effort: 'deep', model: 'a/b c' }, 200, sse({ candidates: [{ finishReason: 'IMAGE_SAFETY' }] })], ['geminiAny', { ...P, picture: true }, 200, sse({ candidates: [{ finishReason: 'NO_IMAGE' }] })], ['geminiAny', { ...P, picture: true }, 200, ''],
  // OpenRouter
  ['openrouterText', { ...T, files: FILES, tools: ['web'] }, 200, sse(': keep\n\n', { choices: [{ delta: { reasoning: 'x' } }] }, { choices: [{ delta: { reasoning_details: [] } }] }, { choices: [{ delta: { content: 'Hi', annotations: [{ url_citation: { url: 'https://o.r', title: 'O' } }, {}] } }] }, { choices: [], usage: { prompt_tokens: 1, completion_tokens: 2, cost: 0.5 } }, 'data: [DONE]\n\n', { choices: [{ delta: { content: 'never' } }] })],
  ['openrouterText', { ...T, effort: 'deep' }, 200, sse({ error: { code: 429, message: 'Slow' } })], ['openrouterText', T, 200, sse({ error: { code: 'x', message: 'Odd' } })], ['openrouterImage', { ...P, files: FILES }, 200, JSON.stringify({ data: [{ b64_json: 'AAAA', media_type: 'image/gif' }], usage: { cost: 0.04 } })], ['openrouterImage', { ...P, shape: 'auto' }, 200, '{"data":[{}]}'],
  ...['anthropicText', 'openaiText', 'xaiText', 'geminiAny', 'openrouterText', 'openaiImage'].flatMap((f) => FAILS.map(([status, body]) => [f, { ...T, ...P }, status, body])),
];
const KEYS = [['anthropic', 200, '{"data":[{"id":"claude-a"},{"id":""}]}'], ['openai', 200, '{"data":[{"id":"gpt-a"}]}'], ['gemini', 200, '{"models":[{"name":"models/gemini-a"}]}'], ['xai', 200, '{"data":[]}'], ['openrouter', 200, '{"data":{"label":"x"}}'], ['openai', 200, 'not json'], ['anthropic', 401, '{"error":{"message":"invalid x-api-key"}}'], ['gemini', 400, '{"error":{"message":"API key not valid. Please pass a valid API key."}}'], ['xai', 503, ''], ['openrouter', 429, '{"error":{"message":"Too many"}}']];

const hostFor = (status, answer, sent) => ({
  async http(url, { method = 'GET', headers = {}, body } = {}) {
    const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])); const edge = h['content-type']?.match(/boundary=(.+)/)?.[1];
    const text = body?.multipart ? Buffer.concat(body.multipart.map((p) => (typeof p === 'string' ? Buffer.from(p) : Buffer.from(p.base64, 'base64')))).toString('latin1') : body;
    if (edge) h['content-type'] = h['content-type'].replace(edge, 'EDGE');
    Object.assign(sent, { method, url: url.replace('http://base', ''), headers: h, body: edge ? text.split(edge).join('EDGE') : text ? JSON.parse(text) : null });
    return { status, text: async () => answer, chunks: async function* () { for (let i = 0; i < answer.length; i += 50) yield answer.slice(i, i + 50); } };
  },
});
const plain = (e) => (e ? { kind: e.kind ?? null, message: e.message } : null);
const rows = [];
for (const [fn, options, status, answer] of CASES) {
  const sent = {}, out = []; let error = null;
  try { for await (const x of api[fn]({ host: hostFor(status, answer, sent), key: 'k', base: 'http://base', model: 'm-1', ...options })) out.push(x); } catch (e) { error = plain(e); }
  rows.push({ fn, options, status, answer, sent, out, error });
}
const keys = [];
for (const [id, status, answer] of KEYS) { const sent = {}; let got = null, error = null; try { got = await api.checkKey(id, { host: hostFor(status, answer, sent), key: 'k', base: 'http://base' }); } catch (e) { error = plain(e); } keys.push({ id, status, answer, sent, got, error }); }
writeFileSync(fileURLToPath(new URL('providers.json', import.meta.url)), `${JSON.stringify({ cases: rows, keys }, null, 1)}\n`);
console.log(`${rows.length} calls and ${keys.length} key checks saved, ${rows.filter((r) => r.error).length} of them with an error.`);
