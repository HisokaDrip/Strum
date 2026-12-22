// Direct connections with an API key. Formats follow each company's own published SDK, December 2026.
// Every function is an async generator that yields:
//   {text} {thinking:true} {source:{url,title}} {picture:{mime,base64}} {usage:{in,out,cost}} {note}

import { readEvents, openStream, postJson, dataUrl, isPic, isPdf, isAV, SIZES, ModelError } from './shared.js';

const EFFORT = { quick: 'low', normal: 'medium', deep: 'high' };

/* ---------- Anthropic ---------- */
export async function* anthropicText({ host, key, base, model, system, prompt, files = [], tools = [], effort = 'normal', signal }) {
  const content = files.filter((f) => isPic(f) || isPdf(f)).map((f) => ({ type: isPdf(f) ? 'document' : 'image', source: { type: 'base64', media_type: f.mime, data: f.base64 } }));
  content.push({ type: 'text', text: prompt });
  const body = { model, max_tokens: 64000, stream: true, system, messages: [{ role: 'user', content }], output_config: { effort: EFFORT[effort] } };
  if (tools.includes('web')) body.tools = [{ type: 'web_search_20250305', name: 'web_search', max_uses: 6 }];
  const res = await openStream(host, `${base}/v1/messages`, { headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' }, body, signal, who: 'Anthropic' });
  const use = { in: 0, out: 0 };
  let ended = null;
  for await (const { data: d } of readEvents(res.chunks())) {
    if (d.type === 'message_start') { const u = d.message?.usage || {}; use.in = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0); }
    else if (d.type === 'content_block_start' && d.content_block?.type === 'thinking') yield { thinking: true };
    else if (d.type === 'content_block_start' && d.content_block?.type === 'web_search_tool_result') { for (const r of Array.isArray(d.content_block.content) ? d.content_block.content : []) if (r.url) yield { found: { url: r.url, title: r.title } }; }
    else if (d.type === 'content_block_delta') {
      if (d.delta?.type === 'text_delta') yield { text: d.delta.text };
      else if (d.delta?.type === 'thinking_delta') yield { thinking: true };
      else if (d.delta?.type === 'citations_delta' && d.delta.citation?.url) yield { source: { url: d.delta.citation.url, title: d.delta.citation.title } };
    } else if (d.type === 'message_delta') { use.out = d.usage?.output_tokens ?? use.out; ended = d.delta?.stop_reason || ended; }
    else if (d.type === 'error') throw new ModelError(d.error?.type === 'overloaded_error' ? 'busy' : 'other', `Anthropic: ${d.error?.message || 'error'}`);
  }
  yield { usage: use };
  if (ended === 'refusal') throw new ModelError('refused', 'Claude declined this request.');
  if (ended === 'max_tokens') yield { note: 'The answer hit the length limit and may be cut off.' };
}

/* ---------- OpenAI and xAI share the Responses format ---------- */
async function* responses({ host, key, url, who, model, system, prompt, files = [], tools, effort = 'normal', signal, systemAsMessage = false }) {
  const content = [];
  for (const f of files) {
    if (isPic(f)) content.push({ type: 'input_image', image_url: dataUrl(f) });
    else if (isPdf(f)) content.push({ type: 'input_file', filename: f.name, file_data: dataUrl(f) });
  }
  content.push({ type: 'input_text', text: prompt });
  const user = { role: 'user', content };
  const body = { model, stream: true, store: false, reasoning: { effort: EFFORT[effort] }, ...(systemAsMessage ? { input: [{ role: 'system', content: system }, user] } : { instructions: system, input: [user] }) };
  if (tools.length) body.tools = tools;
  const res = await openStream(host, url, { headers: { authorization: `Bearer ${key}` }, body, signal, who });
  for await (const { data: d, done } of readEvents(res.chunks())) {
    if (done) break;
    if (d.type === 'response.output_text.delta') yield { text: d.delta };
    else if (d.type === 'response.output_text.annotation.added' && d.annotation?.url) yield { source: { url: d.annotation.url, title: d.annotation.title } };
    else if (/^response\.(reasoning|web_search_call|x_search_call)/.test(d.type || '')) yield { thinking: true };
    else if (d.type === 'response.refusal.done') throw new ModelError('refused', `${who} declined this request. ${d.refusal || ''}`.trim());
    else if (d.type === 'response.completed' || d.type === 'response.incomplete' || d.type === 'response.done') {
      const u = d.response?.usage; if (u) yield { usage: { in: u.input_tokens || 0, out: u.output_tokens || 0, cost: u.cost_in_usd_ticks ? u.cost_in_usd_ticks / 1e10 : undefined } };
      if (d.type === 'response.incomplete') yield { note: 'The answer hit a limit and may be cut off.' };
    } else if (d.type === 'response.failed' || d.type === 'error') {
      const e = d.response?.error || d.error || d;
      throw new ModelError(/rate|limit/i.test(e.code || '') ? 'limit' : /server|overload/i.test(e.code || '') ? 'busy' : 'other', `${who}: ${e.message || 'error'}`);
    }
  }
}
export const openaiText = (o) => responses({ ...o, url: `${o.base}/responses`, who: 'OpenAI', tools: (o.tools || []).includes('web') ? [{ type: 'web_search' }] : [] });
export const xaiText = (o) => responses({ ...o, url: `${o.base}/responses`, who: 'xAI', systemAsMessage: true, tools: [...((o.tools || []).includes('x') ? [{ type: 'x_search' }] : []), ...((o.tools || []).includes('web') || (o.tools || []).includes('x') ? [{ type: 'web_search' }] : [])] });

const imageMime = (b64, said) => (b64.startsWith('/9j/') ? 'image/jpeg' : b64.startsWith('iVBOR') ? 'image/png' : b64.startsWith('UklGR') ? 'image/webp' : said || 'image/png');

export async function* openaiImage({ host, key, base, model, prompt, files = [], shape = 'auto', effort = 'normal', signal }) {
  const pics = files.filter(isPic);
  const size = SIZES[shape] || 'auto';
  const quality = { quick: 'low', normal: 'medium', deep: 'high' }[effort];
  let j;
  if (pics.length) {
    // The edit address wants a form with real files in it.
    const edge = `----strum${Math.random().toString(36).slice(2)}`;
    const field = (n, v) => `--${edge}\r\nContent-Disposition: form-data; name="${n}"\r\n\r\n${v}\r\n`;
    const parts = [field('model', model), field('prompt', prompt), field('size', size), field('quality', quality), field('output_format', 'png')];
    j = await postJson(host, `${base}/images/edits`, {
      headers: { authorization: `Bearer ${key}`, 'content-type': `multipart/form-data; boundary=${edge}` }, signal, who: 'OpenAI', timeout: 420000,
      body: { multipart: [...parts, ...pics.flatMap((f) => [`--${edge}\r\nContent-Disposition: form-data; name="image[]"; filename="${f.name.replace(/"/g, '')}"\r\nContent-Type: ${f.mime}\r\n\r\n`, { base64: f.base64 }, '\r\n']), `--${edge}--\r\n`] },
    });
  } else {
    j = await postJson(host, `${base}/images/generations`, { headers: { authorization: `Bearer ${key}` }, signal, who: 'OpenAI', timeout: 420000, body: { model, prompt, size, quality, n: 1, output_format: 'png' } });
  }
  const b64 = j.data?.[0]?.b64_json;
  if (!b64) throw new ModelError('other', 'OpenAI did not return a picture.');
  yield { picture: { base64: b64, mime: imageMime(b64) } };
  if (j.usage) yield { usage: { in: j.usage.input_tokens || 0, out: j.usage.output_tokens || 0 } };
}

export async function* xaiImage({ host, key, base, model, prompt, files = [], shape = 'auto', signal }) {
  const pics = files.filter(isPic);
  const body = { model, prompt, n: 1, response_format: 'b64_json', aspect_ratio: shape };
  if (pics.length === 1) body.image = { url: dataUrl(pics[0]), type: 'image_url' };
  else if (pics.length) body.images = pics.map((f) => ({ url: dataUrl(f), type: 'image_url' }));
  const j = await postJson(host, `${base}/images/${pics.length ? 'edits' : 'generations'}`, { headers: { authorization: `Bearer ${key}` }, signal, who: 'xAI', timeout: 420000, body });
  const d = j.data?.[0]; if (!d?.b64_json) throw new ModelError('other', 'xAI did not return a picture.');
  yield { picture: { base64: d.b64_json, mime: imageMime(d.b64_json, d.mime_type) } };
  const ticks = j.usage?.cost_in_usd_ticks; if (ticks) yield { usage: { in: 0, out: 0, cost: ticks / 1e10 } };
}

/* ---------- Google ---------- */
export async function* geminiAny({ host, key, base, model, system, prompt, files = [], tools = [], effort = 'normal', shape, picture = false, signal }) {
  const parts = files.filter((f) => isPic(f) || isPdf(f) || isAV(f)).map((f) => ({ inlineData: { mimeType: f.mime, data: f.base64 } }));
  parts.push({ text: prompt });
  const body = { contents: [{ role: 'user', parts }] };
  if (system && !picture) body.systemInstruction = { parts: [{ text: system }] };
  if (picture) body.generationConfig = { responseModalities: ['TEXT', 'IMAGE'], imageConfig: { ...(shape && shape !== 'auto' ? { aspectRatio: shape } : {}), imageSize: effort === 'deep' ? '2K' : '1K' } };
  else body.generationConfig = { thinkingConfig: { thinkingLevel: EFFORT[effort] } };
  if (tools.includes('web')) body.tools = [{ googleSearch: {} }];
  const res = await openStream(host, `${base}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`, { headers: { 'x-goog-api-key': key }, body, signal, who: 'Google', timeout: 420000 });
  let use = null, got = false, why = null;
  for await (const { data: d } of readEvents(res.chunks())) {
    if (d.error) throw new ModelError(d.error.code === 429 ? 'limit' : 'other', `Google: ${d.error.message}`);
    if (d.promptFeedback?.blockReason) throw new ModelError('refused', `Google declined this request (${d.promptFeedback.blockReason}).`);
    const c = d.candidates?.[0];
    for (const p of c?.content?.parts || []) {
      if (p.thought) { yield { thinking: true }; continue; }
      if (p.inlineData?.data) { got = true; yield { picture: { base64: p.inlineData.data, mime: p.inlineData.mimeType || 'image/png' } }; }
      else if (p.text && !picture) yield { text: p.text };
    }
    for (const g of c?.groundingMetadata?.groundingChunks || []) if (g.web?.uri) yield { source: { url: g.web.uri, title: g.web.title } };
    if (c?.finishReason) why = c.finishReason;
    if (d.usageMetadata) use = { in: d.usageMetadata.promptTokenCount || 0, out: (d.usageMetadata.candidatesTokenCount || 0) + (d.usageMetadata.thoughtsTokenCount || 0) };
  }
  if (use) yield { usage: use };
  if (picture && !got) throw new ModelError(/SAFETY|PROHIBITED|BLOCK|RECITATION/.test(why || '') ? 'refused' : 'other', `Google did not return a picture${why ? ` (${why.toLowerCase().replace(/_/g, ' ')})` : ''}.`);
  if (!picture && /SAFETY|PROHIBITED|BLOCKLIST/.test(why || '')) throw new ModelError('refused', 'Google stopped this answer for safety reasons.');
  if (why === 'MAX_TOKENS') yield { note: 'The answer hit the length limit and may be cut off.' };
}

/* ---------- OpenRouter: every model through one key ---------- */
export async function* openrouterText({ host, key, base, model, system, prompt, files = [], tools = [], effort = 'normal', signal }) {
  const content = files.filter((f) => isPic(f) || isPdf(f)).map((f) => (isPdf(f) ? { type: 'file', file: { filename: f.name, file_data: dataUrl(f) } } : { type: 'image_url', image_url: { url: dataUrl(f) } }));
  content.push({ type: 'text', text: prompt });
  const body = { model, stream: true, messages: [{ role: 'system', content: system }, { role: 'user', content }], reasoning: { effort: EFFORT[effort] }, usage: { include: true } };
  if (tools.length) body.plugins = [{ id: 'web' }];
  const res = await openStream(host, `${base}/chat/completions`, { headers: { authorization: `Bearer ${key}`, 'x-title': 'Strum' }, body, signal, who: 'OpenRouter' });
  for await (const { data: d, done } of readEvents(res.chunks())) {
    if (done) break;
    if (d.error) throw new ModelError(d.error.code === 429 ? 'limit' : 'other', `OpenRouter: ${d.error.message}`);
    const x = d.choices?.[0]?.delta;
    if (x?.content) yield { text: x.content }; else if (x?.reasoning || x?.reasoning_details) yield { thinking: true };
    for (const a of x?.annotations || []) if (a.url_citation?.url) yield { source: { url: a.url_citation.url, title: a.url_citation.title } };
    if (d.usage) yield { usage: { in: d.usage.prompt_tokens || 0, out: d.usage.completion_tokens || 0, cost: d.usage.cost } };
  }
}
export async function* openrouterImage({ host, key, base, model, prompt, files = [], shape = 'auto', signal }) {
  const pics = files.filter(isPic);
  const body = { model, prompt, n: 1, ...(shape !== 'auto' ? { aspect_ratio: shape } : {}) };
  if (pics.length) body.input_references = pics.map((f) => ({ type: 'image_url', image_url: { url: dataUrl(f) } }));
  const j = await postJson(host, `${base}/images`, { headers: { authorization: `Bearer ${key}`, 'x-title': 'Strum' }, signal, who: 'OpenRouter', timeout: 420000, body });
  const d = j.data?.[0]; if (!d?.b64_json) throw new ModelError('other', 'OpenRouter did not return a picture.');
  yield { picture: { base64: d.b64_json, mime: imageMime(d.b64_json, d.media_type) } };
  if (j.usage) yield { usage: { in: j.usage.prompt_tokens || 0, out: j.usage.completion_tokens || 0, cost: j.usage.cost } };
}

/* ---------- Is this key good? ---------- */
export async function checkKey(id, { host, key, base }) {
  const ask = {
    anthropic: [`${base}/v1/models?limit=100`, { 'x-api-key': key, 'anthropic-version': '2023-06-01' }],
    openai: [`${base}/models`, { authorization: `Bearer ${key}` }],
    gemini: [`${base}/models?pageSize=1000`, { 'x-goog-api-key': key }],
    xai: [`${base}/models`, { authorization: `Bearer ${key}` }],
    openrouter: [`${base}/key`, { authorization: `Bearer ${key}` }],
  }[id];
  let res;
  try { res = await host.http(ask[0], { headers: ask[1], timeout: 20000 }); } catch (e) { throw new ModelError('network', `Could not reach the server. Check your internet connection. (${e.message})`); }
  const body = await res.text();
  if (res.status !== 200) { const { httpError } = await import('./shared.js'); throw httpError(res.status, body, { anthropic: 'Anthropic', openai: 'OpenAI', gemini: 'Google', xai: 'xAI', openrouter: 'OpenRouter' }[id]); }
  let j = {}; try { j = JSON.parse(body); } catch { /* a good status is enough */ }
  const list = (j.data || j.models || []);
  return { models: Array.isArray(list) && id !== 'openrouter' ? list.map((x) => String(x.id || x.name || '').replace(/^models\//, '')).filter(Boolean) : null };
}
