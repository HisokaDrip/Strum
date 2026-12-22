// The shape of one run, and how it changes as events arrive.
// The engine and the screen both use reduce(), so they can never disagree.

export const newRun = ({ id, prompt, attachments = [], mode, priority, at }) => ({
  id, prompt, attachments, mode, priority, startedAt: at, endedAt: null,
  status: 'planning', plan: null, parts: [], result: { text: '', files: [] }, error: null, sample: false,
});

export const newPart = (p) => ({
  id: p.id, role: p.role || 'work', job: p.job, title: p.title, quote: p.quote || '', ask: p.ask || '', needs: p.needs || [], file: p.file, shape: p.shape,
  model: null, modelName: '', family: null, via: null, paidBy: null, status: 'waiting', startedAt: null, endedAt: null,
  text: '', files: [], sources: [], found: [], usage: null, cost: null, notes: [], error: null, thinking: false,
});

export function reduce(run, e) {
  const part = e.id ? run.parts.find((p) => p.id === e.id) : null;
  switch (e.k) {
    case 'plan': run.plan = e.plan; run.parts = e.parts.map((p) => ({ ...p })); run.status = 'running'; break;
    case 'add': run.parts.push({ ...e.part }); break;
    case 'part': if (part) Object.assign(part, e.set); break;
    case 'text': if (part) { part.text += e.text; part.thinking = false; } break;
    case 'note': if (part) part.notes.push(e.text); break;
    case 'source': if (part) { const list = e.cited ? part.sources : part.found; if (!list.some((s) => s.url === e.source.url) && list.length < 40) list.push(e.source); } break;
    case 'files': if (part) part.files = e.files; break;
    case 'result': run.result = e.result; break;
    case 'reset': for (const p of run.parts) if (e.ids.includes(p.id)) Object.assign(p, newPart(p), { model: p.model }); run.status = 'running'; run.endedAt = null; run.error = null; break;
    case 'status': run.status = e.status; if (e.at) run.endedAt = e.at; if (e.error !== undefined) run.error = e.error; break;
    default: break;
  }
  return run;
}

export const isOver = (run) => ['done', 'stopped', 'failed'].includes(run.status);
export const seconds = (a, b) => Math.max(0, ((b || Date.now()) - a) / 1000);
export const sayTime = (s) => (s < 9.95 ? `${s.toFixed(1)} s` : s < 90 ? `${Math.round(s)} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`);

/** One plain sentence about how a run is going, for the status line and for screen readers. */
export function sayRun(run) {
  const work = run.parts.filter((p) => p.role === 'work');
  if (run.status === 'planning') return 'Working out who should do what.';
  if (run.status === 'failed') return `It did not work. ${run.error || ''}`.trim();
  if (run.status === 'stopped') return 'Stopped.';
  if (run.status === 'done') {
    const files = run.result.files.length;
    return `Done in ${sayTime(seconds(run.startedAt, run.endedAt))}.${files ? ` ${files} ${files === 1 ? 'file' : 'files'}.` : ''}`;
  }
  const busy = run.parts.filter((p) => p.status === 'running');
  const done = work.filter((p) => p.status === 'done').length;
  if (work.length === 1 && busy.length) return `${busy[0].modelName} is working.`;
  const who = [...new Set(busy.map((p) => p.modelName))], names = who.length > 1 ? `${who.slice(0, -1).join(', ')} and ${who.at(-1)}` : who[0];
  return `${done} of ${work.length} parts done.${busy.length ? ` ${names} ${who.length === 1 ? 'is' : 'are'} working.` : ''}`;
}
