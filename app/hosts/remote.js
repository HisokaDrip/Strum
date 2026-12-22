// Talks to the engine when it runs in the local server (server/server.mjs).
const esc = (p) => p.split('/').map(encodeURIComponent).join('/');
async function call(cmd, body) {
  let res;
  try { res = await fetch(`/api/${cmd}`, body === undefined ? undefined : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); } catch { throw new Error('Strum is not running any more. Start it again from its icon or with npm start.'); }
  const j = await res.json().catch(() => ({})); if (!res.ok) throw new Error(j.error || `Error ${res.status}`); return j;
}
export function remoteClient() {
  const fns = new Set(); let lost = false;
  return {
    kind: 'server', canOpenFolder: true,
    on(fn) { fns.add(fn); return () => fns.delete(fn); },
    start() {
      const es = new EventSource('/api/events'); const tell = (e) => fns.forEach((f) => f(e));
      es.onmessage = (m) => { const e = JSON.parse(m.data); if (lost && e.t === 'state') { lost = false; tell({ t: 'back' }); } tell(e); };
      es.onerror = () => { if (!lost) { lost = true; tell({ t: 'lost' }); } };
    },
    run: (r) => call('run', r), stop: (runId) => call('stop', { runId }), redo: (r) => call('redo', r), session: (id) => call(`session?id=${encodeURIComponent(id)}`), others: (job) => call(`others?job=${job}`),
    rename: (id, title) => call('rename', { id, title }), remove: (id) => call('remove', { id }), setKey: async (id, key) => (await call('key', { id, key })).status, check: async (id) => (await call('check', { id })).status,
    setup: (id, step) => call('setup', { id, step }), settings: (p) => call('settings', p), refreshRankings: () => call('rankings', {}), openFolder: (id) => call('reveal', { id }),
    fileUrl: async (s, path) => `/files/${s.id}/${esc(path)}?v=${s.files[path]?.at || 0}`,
    preview: async (s, path) => ({ src: `${s.preview}${esc(path)}?v=${Math.max(...Object.values(s.files).map((f) => f.at || 0), 0)}` }),
    bytes: async (s, path) => new Uint8Array(await (await fetch(`/files/${s.id}/${esc(path)}?v=${s.files[path]?.at || 0}`)).arrayBuffer()),
  };
}
