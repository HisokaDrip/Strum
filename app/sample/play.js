// Adds the sample run to any client. It sends the same events a real run sends.
import { PROMPT, PARTS, WHY, RESULT, POSTER_WORDS } from './script.js';
import { newRun, newPart, reduce } from '../engine/runstate.js';
import { mimeOf } from '../engine/files.js';

const here = (f) => new URL(`./result/${f}`, import.meta.url).href;
export const isSample = (id) => id === 'sample';

export function withSample(client, { expect }) {
  const fns = new Set(); let run = null, timers = [], files = {}; const bytes = new Map();
  const tell = (e) => fns.forEach((f) => f(e));
  const fire = (e) => { reduce(run, e); tell({ t: 'event', sessionId: 'sample', runId: run.id, e: structuredClone(e) }); };
  const clear = () => { timers.forEach(clearTimeout); timers = []; };
  const get = async (f) => { if (!bytes.has(f)) bytes.set(f, fetch(here(f)).then(async (r) => { if (!r.ok) throw new Error('The sample files are missing.'); return new Uint8Array(await r.arrayBuffer()); })); return bytes.get(f); };
  const words = async (f) => new TextDecoder().decode(await get(f));

  async function playSample() {
    clear(); const id = `sample-${Date.now().toString(36)}`;
    // Everything is loaded before the clock starts.
    const texts = Object.fromEntries(await Promise.all(PARTS.map(async (p) => [p.id, p.file ? `${p.lead}${await words(p.file)}${p.tail}` : p.text || ''])));
    new Image().src = here('poster.webp');
    const zero = Date.now(); files = { 'band.pdf': { mime: 'application/pdf', size: 48200, at: zero, given: true }, 'countdown.js': { mime: 'text/javascript', size: 640, at: zero, given: true } };
    run = newRun({ id, prompt: PROMPT, attachments: ['band.pdf', 'countdown.js'], mode: 'auto', priority: 'best', at: zero }); run.sample = true;
    expect(); tell({ t: 'run', sessionId: 'sample', title: 'Rooftop gig', files: { ...files }, run: structuredClone(run) });
    const steps = [], at = (ms, fn) => steps.push([ms, fn]);
    const put = (path, extra) => { files[path] = { mime: mimeOf(path), size: 0, at: Date.now(), ...extra }; tell({ t: 'file', sessionId: 'sample', path, file: files[path] }); };
    const credit = ({ model, modelName, family }) => ({ model, modelName, family, via: null, paidBy: null });

    at(900, () => fire({ k: 'plan', plan: { solo: false, why: WHY, finish: 'join', by: 'sample' }, parts: PARTS.map((p) => ({ ...newPart(p), ...credit(p) })) }));
    for (const p of PARTS) {
      at(p.from, () => fire({ k: 'part', id: p.id, set: { status: 'running', startedAt: zero + p.from, thinking: true } }));
      const t = texts[p.id], think = p.from + Math.min(700, (p.to - p.from) * 0.25), n = Math.max(1, Math.floor((p.to - think) / 45)); let sent = 0;
      for (let i = 1; t && i <= n; i++) at(think + (i / n) * (p.to - think - 60), () => { const to = Math.round((i / n) * t.length); if (to > sent) { fire({ k: 'text', id: p.id, text: t.slice(sent, to) }); sent = to; } });
      at(p.to, () => {
        for (const f of p.files || []) put(f, { by: p.modelName, family: p.family, alt: p.title });
        if (p.files) fire({ k: 'files', id: p.id, files: p.files });
        fire({ k: 'part', id: p.id, set: { status: 'done', endedAt: zero + p.to, thinking: false } });
      });
    }
    at(8900, () => put('poster.webp', { ...files['poster.webp'], alt: POSTER_WORDS, described: true }));
    const end = Math.max(...PARTS.map((p) => p.to)) + 60;
    at(end, () => { fire({ k: 'result', result: { text: RESULT, files: ['countdown.js', 'poster.webp', 'index.html'] } }); fire({ k: 'status', status: 'done', at: zero + end }); });
    steps.sort((a, b) => a[0] - b[0]); let i = 0;
    const next = () => { const now = Date.now() - zero; while (i < steps.length && steps[i][0] <= now) steps[i++][1](); if (i < steps.length) timers = [setTimeout(next, Math.max(8, steps[i][0] - now))]; };
    next();
  }

  return {
    ...client, playSample,
    on(fn) { fns.add(fn); const off = client.on(fn); return () => { fns.delete(fn); off?.(); }; },
    stop: (runId) => { if (!run || runId !== run.id) return client.stop(runId); clear(); const now = Date.now(); for (const p of run.parts) if (p.status === 'running' || p.status === 'waiting') fire({ k: 'part', id: p.id, set: { status: 'stopped', endedAt: now } }); fire({ k: 'status', status: 'stopped', at: now }); return Promise.resolve(); },
    fileUrl: async (s, path) => (isSample(s.id) ? here(path) : client.fileUrl(s, path)),
    bytes: async (s, path) => (isSample(s.id) ? get(path) : client.bytes(s, path)),
    // The local server can show the finished page from its own sealed address. Elsewhere it is packed into one document.
    preview: async (s, path) => (isSample(s.id) ? (client.kind === 'server' ? { src: here(path) } : null) : client.preview?.(s, path) ?? null),
  };
}
