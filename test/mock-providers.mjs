// Stand-ins for the five companies' servers. They are strict about the request format, so a wrong
// field fails here the way it would fail for real, and they answer in each company's real stream format.

import http from 'node:http';
import { deflateSync } from 'node:zlib';

export function png(w = 64, h = 48, [r, g, b] = [200, 80, 40]) {
  const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const x of buf) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const t = Buffer.concat([Buffer.from(type), data]); const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const c = Buffer.alloc(4); c.writeUInt32BE(crc(t)); return Buffer.concat([len, t, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.concat(Array.from({ length: w }, () => Buffer.from([r, g, b])))]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: h }, () => row)))), chunk('IEND', Buffer.alloc(0))]);
}

const PLAN = { solo: false, why: 'Code, a picture and writing are different jobs.', brief: 'Show name: Rooftop Friday\nColours: deep blue and amber\nPicture file: poster.png, 3:4', finish: 'join', parts: [
  { id: 'a', title: 'Fix the countdown', job: 'code', quote: 'Fix my countdown script', ask: 'Fix the countdown script so it never shows negative numbers.', needs: [] },
  { id: 'b', title: 'Paint the poster', job: 'image', quote: 'paint a poster', ask: 'A rooftop gig poster at dusk.', needs: [], file: 'poster.png', shape: '3:4' },
  { id: 'c', title: 'Write the invite', job: 'write', quote: 'write the invite', ask: 'A short invite message.', needs: [] },
  { id: 'd', title: 'Build the page', job: 'web', quote: 'Put it all on one page', ask: 'One page with the poster, countdown and invite.', needs: ['a', 'c'] } ] };

/** Decides what a model says from what it was asked. */
export function answer(model, prompt, system = '') {
  if (/You plan work for a team/.test(prompt)) return /capital of france/i.test(prompt) ? '{"solo":true,"why":"A short question.","parts":[{"id":"a","title":"Answer","job":"chat"}]}' : /BLEND_ME/.test(prompt) ? JSON.stringify({ solo: false, why: 'Facts and writing.', brief: '', finish: 'blend', parts: [{ id: 'a', title: 'Look it up', job: 'research', ask: 'Find facts.' }, { id: 'b', title: 'Think it over', job: 'think', ask: 'Weigh them.' }] }) : `Here is the plan:\n\`\`\`json\n${JSON.stringify(PLAN)}\n\`\`\``;
  if (/Several AI models each did a part/.test(prompt)) return `Joined by ${model}. Everything in one place.`;
  if (/Another AI model made the result below/.test(prompt)) return /FIND_WORDS/.test(prompt) ? 'Fixed: a wrong name.\n\n```answer\nThe better words.\n```' : /FIND_BUG/.test(prompt) ? 'Fixed: the page had no title.\n\n```html file=index.html\n<!doctype html><title>Fixed</title><h1>Fixed page</h1>\n```' : 'OK';
  if (/describe pictures for people/.test(system)) return 'A rooftop at dusk with string lights. The words read "Rooftop Friday".';
  if (/Your part: Build the page/.test(prompt)) return 'The page is ready.\n\n```html file=index.html\n<!doctype html><html lang="en"><title>Rooftop Friday</title><img src="poster.png" alt="Poster"><p>Come up on Friday.</p><script src="countdown.js"></script></html>\n```';
  if (/countdown/i.test(prompt)) return 'The timer went below zero because nothing stopped it. Now it stops at 0.\n\n```js file=countdown.js\nconst left = Math.max(0, end - Date.now());\n```';
  if (/invite/i.test(prompt)) return 'Friday, 7 pm, on the roof. Bring a friend.';
  if (/DRAW_ME/.test(prompt)) return 'Here it is:\n<svg viewBox="0 0 9 9" onload="x()"><script>1</script><circle r="4"/></svg>\nEnjoy.';
  if (/SAY_NOTHING/.test(prompt)) return ' ';
  return `Hello from ${model}.`;
}

export async function startMock({ delay = 4 } = {}) {
  const calls = []; const rules = [];
  const bad = (res, status, message, shape = 'openai') => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(shape === 'anthropic' ? { type: 'error', error: { type: 'invalid_request_error', message } } : shape === 'google' ? { error: { code: status, message, status: 'X' } } : { error: { message, code: 'x' } })); };
  const need = (cond, msg) => { if (!cond) throw new Error(msg); };
  const pieces = (t) => t.match(/[\s\S]{1,18}/g) || [''];
  const stream = async (res, events, gone) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); for (const [e, d] of events) { if (gone()) return; res.write(`${e ? `event: ${e}\n` : ''}data: ${typeof d === 'string' ? d : JSON.stringify(d)}\n\n`); if (delay) await new Promise((r) => setTimeout(r, delay)); } res.end(); };

  const server = http.createServer((req, res) => {
    const bufs = []; let closed = false; res.on('close', () => { closed = true; });
    req.on('data', (c) => bufs.push(c)).on('end', async () => {
      const raw = Buffer.concat(bufs); const url = new URL(req.url, 'http://x'); const p = url.pathname; const h = req.headers;
      let b = {}; if ((h['content-type'] || '').includes('json')) { try { b = JSON.parse(raw); } catch { return bad(res, 400, 'bad json'); } }
      const who = p.split('/')[1]; const model = b.model || p.match(/models\/([^:/]+):/)?.[1] || '';
      const call = { who, path: p, model: decodeURIComponent(model), headers: h, body: b, raw }; calls.push(call);
      const rule = rules.find((r) => (!r.who || r.who === who) && (!r.model || r.model === call.model) && (!r.path || p.includes(r.path)) && r.times !== 0);
      if (rule) { if (rule.times) rule.times--; if (rule.hang) return; return bad(res, rule.status, rule.message || 'no', who === 'anthropic' ? 'anthropic' : who === 'gemini' ? 'google' : 'openai'); }
      const gone = () => closed;
      try {
        if (p === '/feed') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(server.feed || { data: [] })); }
        if (p.startsWith('/aa/')) { need(h['x-api-key'], 'no key'); res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ tier: 'free', data: server.aa || [] })); }

        if (who === 'anthropic') {
          need(h['x-api-key'] === 'good', 'invalid x-api-key'); need(h['anthropic-version'], 'no version');
          if (p.endsWith('/models')) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ data: ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-fable-5-2', 'claude-haiku-5-5'].map((id) => ({ id, type: 'model' })) })); }
          need(p === '/anthropic/v1/messages', `bad path ${p}`); need(b.max_tokens > 0, 'max_tokens'); need(b.stream === true, 'stream'); need(typeof b.system === 'string', 'system'); need(b.temperature === undefined && b.top_p === undefined, 'sampling is not supported on this model');
          need(!b.thinking || b.thinking.type === 'adaptive', 'thinking'); need(['low', 'medium', 'high', 'xhigh', 'max'].includes(b.output_config?.effort), 'effort');
          for (const c of b.messages[0].content) need(['text', 'image', 'document'].includes(c.type), 'content type');
          for (const t of b.tools || []) need(/^web_search_\d+$/.test(t.type) && t.name === 'web_search', 'tool');
          const text = answer(model, b.messages[0].content.map((c) => c.text || '').join('\n'), b.system);
          return stream(res, [['message_start', { type: 'message_start', message: { id: 'm', role: 'assistant', model, content: [], usage: { input_tokens: 100, output_tokens: 1 } } }], ['ping', { type: 'ping' }],
            ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } }], ['content_block_stop', { type: 'content_block_stop', index: 0 }],
            ['content_block_start', { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } }], ...pieces(text).map((t) => ['content_block_delta', { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: t } }]),
            ['content_block_stop', { type: 'content_block_stop', index: 1 }], ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 50 } }], ['message_stop', { type: 'message_stop' }]], gone);
        }
        if (who === 'openai' || who === 'xai') {
          need(h.authorization === 'Bearer good', 'Incorrect API key provided');
          const list = who === 'openai' ? ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6-luna', 'gpt-image-2.6-sunburst', 'gpt-image-2.6-flare'] : ['grok-4.7', 'grok-4.6', 'grok-imagine-image-2.0'];
          if (p.endsWith('/models')) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ object: 'list', data: list.map((id) => ({ id, object: 'model' })) })); }
          if (p.endsWith('/images/generations') || p.endsWith('/images/edits')) {
            const form = !Object.keys(b).length;
            if (form) { need(who === 'openai' && p.endsWith('/edits'), 'form only for OpenAI edits'); const t = raw.toString('latin1'); need(/name="model"\r\n\r\ngpt-image/.test(t) && /name="image\[\]"; filename=/.test(t) && t.includes('\x89PNG'), 'form fields'); call.model = t.match(/name="model"\r\n\r\n([^\r]+)/)[1]; } else {
              need(b.prompt && b.n === 1, 'prompt'); if (who === 'openai') { need(/^(auto|\d+x\d+)$/.test(b.size), 'size'); if (b.size !== 'auto') { const [w, hh] = b.size.split('x').map(Number); need(w % 16 === 0 && hh % 16 === 0 && w * hh >= 655360 && w * hh <= 8294400, `size ${b.size}`); } need(!b.response_format && !b.aspect_ratio, 'unknown field'); } else { need(b.response_format === 'b64_json' && /^(auto|\d+:\d+)$/.test(b.aspect_ratio), 'xai fields'); need(!b.size, 'size is not supported'); }
            }
            if (delay) await new Promise((r) => setTimeout(r, delay * 20));
            res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ created: 1, data: [{ b64_json: png(90, 120).toString('base64') }], usage: { input_tokens: 20, output_tokens: 1000 } }));
          }
          need(p.endsWith('/v1/responses'), `bad path ${p}`); need(b.stream === true && Array.isArray(b.input), 'input'); need(['none', 'low', 'medium', 'high', 'xhigh', 'max'].includes(b.reasoning?.effort), 'effort'); need(b.temperature === undefined, 'temperature is not supported');
          if (who === 'xai') { need(b.instructions === undefined, 'instructions is not supported'); need(b.input[0].role === 'system', 'system message'); }
          for (const t of b.tools || []) need(['web_search', 'x_search'].includes(t.type) && (t.type !== 'x_search' || who === 'xai'), `tool ${t.type}`);
          const user = b.input[b.input.length - 1]; for (const c of user.content) need(['input_text', 'input_image', 'input_file'].includes(c.type), 'content type');
          const text = answer(model, user.content.map((c) => c.text || '').join('\n'), b.instructions || b.input[0].content);
          return stream(res, [['response.created', { type: 'response.created', response: { id: 'r' } }], ...pieces(text).map((t) => ['response.output_text.delta', { type: 'response.output_text.delta', delta: t }]),
            ...(b.tools?.length ? [['response.output_text.annotation.added', { type: 'response.output_text.annotation.added', annotation: { type: 'url_citation', url: 'https://example.com/a', title: 'Example A' } }]] : []),
            ['response.completed', { type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 200, output_tokens: 80 } } }]], gone);
        }
        if (who === 'gemini') {
          need(h['x-goog-api-key'] === 'good', 'API key not valid. Please pass a valid API key.');
          if (p.endsWith('/models')) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ models: ['gemini-4-neon', 'gemini-helium', 'gemini-3.8-flash', 'gemini-nano-banana-3', 'gemini-nano-banana-2.1'].map((n) => ({ name: `models/${n}` })) })); }
          need(p.endsWith(':streamGenerateContent') && url.searchParams.get('alt') === 'sse', 'path'); need(b.contents?.[0]?.parts?.length, 'contents');
          const pic = b.generationConfig?.responseModalities?.includes('IMAGE');
          if (pic) { need(/nano-banana/.test(call.model), 'this model cannot make pictures'); need(!b.systemInstruction, 'system instruction'); return stream(res, [[null, { candidates: [{ content: { parts: [{ text: 'Here it is' }] } }] }], [null, { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: png(80, 80, [40, 90, 200]).toString('base64') } }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 1200 } }]], gone); }
          need(['minimal', 'low', 'medium', 'high', 'xhigh'].includes(b.generationConfig?.thinkingConfig?.thinkingLevel), 'thinkingLevel');
          const text = answer(call.model, b.contents[0].parts.map((x) => x.text || '').join('\n'), b.systemInstruction?.parts?.[0]?.text || '');
          return stream(res, [...pieces(text).map((t) => [null, { candidates: [{ content: { role: 'model', parts: [{ text: t }] } }] }]), [null, { candidates: [{ content: { parts: [{ text: '' }] }, finishReason: 'STOP', groundingMetadata: b.tools ? { groundingChunks: [{ web: { uri: 'https://example.com/g', title: 'Example G' } }] } : undefined }], usageMetadata: { promptTokenCount: 30, candidatesTokenCount: 40, thoughtsTokenCount: 5 } }]], gone);
        }
        if (who === 'openrouter') {
          need(h.authorization === 'Bearer good', 'No auth credentials found');
          if (p.endsWith('/key')) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"data":{"label":"x"}}'); }
          need(/^(anthropic|openai|google|x-ai)\//.test(model), `model ${model}`);
          if (p.endsWith('/images')) { need(b.prompt, 'prompt'); res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ created: 1, data: [{ b64_json: png().toString('base64'), media_type: 'image/png' }], usage: { cost: 0.04 } })); }
          need(p.endsWith('/chat/completions') && b.stream, 'path'); const u = b.messages[1].content;
          const text = answer(model, u.map((c) => c.text || '').join('\n'), b.messages[0].content);
          return stream(res, [[null, ': keep'], ...pieces(text).map((t) => [null, { choices: [{ delta: { content: t } }] }]), [null, { choices: [], usage: { prompt_tokens: 10, completion_tokens: 20, cost: 0.0123 } }], [null, '[DONE]']], gone);
        }
        bad(res, 404, `no such address ${p}`);
      } catch (e) { bad(res, /key|auth/i.test(e.message) ? 401 : 400, e.message, who === 'anthropic' ? 'anthropic' : who === 'gemini' ? 'google' : 'openai'); }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base, calls, rules, server,
    env: { STRUM_BASE_ANTHROPIC: `${base}/anthropic`, STRUM_BASE_OPENAI: `${base}/openai/v1`, STRUM_BASE_GEMINI: `${base}/gemini/v1beta`, STRUM_BASE_XAI: `${base}/xai/v1`, STRUM_BASE_OPENROUTER: `${base}/openrouter/api/v1` },
    close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }),
  };
}
