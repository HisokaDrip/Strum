// Bits that every provider needs.

/** An error the app can act on. kind: auth, credit, limit, model, refused, network, busy, missing, stopped, other */
export class ModelError extends Error {
  constructor(kind, message, extra = {}) { super(message); this.name = 'ModelError'; this.kind = kind; Object.assign(this, extra); }
}

/** Reads a server-sent event stream. Yields {event, data} with data already parsed when it is JSON. */
export async function* readEvents(chunks) {
  let buf = '', event = '', data = [];
  const flush = () => {
    if (!data.length) { event = ''; return null; }
    const raw = data.join('\n'); const e = { event, data: raw }; event = ''; data = [];
    if (raw === '[DONE]') return { ...e, done: true };
    try { e.data = JSON.parse(raw); } catch { /* leave as text */ }
    return e;
  };
  for await (const c of chunks) {
    buf += c;
    let nl;
    while ((nl = buf.search(/\r?\n/)) >= 0) {
      const line = buf.slice(0, nl); buf = buf.slice(nl + (buf[nl] === '\r' ? 2 : 1));
      if (!line) { const e = flush(); if (e) yield e; continue; }
      if (line[0] === ':') continue;
      const k = line.indexOf(':'); const field = k < 0 ? line : line.slice(0, k); const value = k < 0 ? '' : line.slice(k + 1).replace(/^ /, '');
      if (field === 'event') event = value; else if (field === 'data') data.push(value);
    }
  }
  if (buf.startsWith('data:')) data.push(buf.slice(5).trim());
  const e = flush(); if (e) yield e;
}

const pickMessage = (body) => {
  let j; try { j = JSON.parse(body); } catch { return body.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240); }
  if (Array.isArray(j)) j = j[0];
  const e = j?.error ?? j;
  return String(typeof e === 'string' ? e : e?.message || e?.metadata?.raw || j?.message || JSON.stringify(e)).slice(0, 400);
};

/** Turns an HTTP failure into something the app understands. */
export function httpError(status, body, who) {
  const msg = pickMessage(body || '');
  const low = msg.toLowerCase();
  if (status === 401 || (status === 403 && /key|auth|permission|token/.test(low)) || (status === 400 && /api key not valid|api_key_invalid|incorrect api key/.test(low))) return new ModelError('auth', `${who} did not accept the key. ${msg}`, { status });
  if (status === 402 || /insufficient|quota|billing|credit|balance|prepay/.test(low)) return new ModelError('credit', `${who} says there is no credit or quota left. ${msg}`, { status });
  if (status === 429) return new ModelError('limit', `${who} is asking for a pause (too many requests). ${msg}`, { status });
  if (status === 404 || /model.{0,40}(not found|does not exist|not available|no access|not supported)|does not have access to model/.test(low)) return new ModelError('model', `${who} does not offer this model to you. ${msg}`, { status });
  if (/safety|policy|moderation|prohibited|blocked|content_policy/.test(low)) return new ModelError('refused', `${who} declined this request. ${msg}`, { status });
  if (status >= 500) return new ModelError('busy', `${who} is having trouble right now (${status}). ${msg}`, { status });
  return new ModelError('other', `${who} answered with an error (${status}). ${msg}`, { status });
}

/** Opens a streaming request and hands back its text chunks, or throws a ModelError. */
export async function openStream(host, url, { headers, body, signal, who, timeout = 180000 }) {
  let res;
  try { res = await host.http(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' || body?.multipart ? body : JSON.stringify(body), signal, timeout }); } catch (e) {
    if (signal?.aborted) throw new ModelError('stopped', 'Stopped.');
    throw new ModelError('network', `Could not reach ${who}. Check your internet connection. (${e.message})`);
  }
  if (res.status < 200 || res.status > 299) throw httpError(res.status, await res.text().catch(() => ''), who);
  return res;
}
export async function postJson(host, url, opts) {
  const res = await openStream(host, url, opts);
  const text = await res.text();
  try { return JSON.parse(text); } catch { throw new ModelError('other', `${opts.who} sent an answer that could not be read.`); }
}

export const dataUrl = (f) => `data:${f.mime};base64,${f.base64}`;
export const isPic = (f) => /^image\/(png|jpe?g|webp|gif)$/.test(f.mime);
export const isPdf = (f) => f.mime === 'application/pdf';
export const isAV = (f) => /^(audio|video)\//.test(f.mime);

/** Same picture size for every company, from a simple shape. */
export const SIZES = { '1:1': '1024x1024', '3:4': '1024x1360', '4:3': '1360x1024', '9:16': '1008x1792', '16:9': '1792x1008' };
