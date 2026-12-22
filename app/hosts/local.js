// The preview: the same screen without the engine behind it. It shows who would do what, and plays the sample.
// Real runs need the app on a computer, because a web page may not talk to the models' own servers.
import { CONNECTIONS } from '../engine/catalog.js';
import { buildRankings } from '../engine/rankings.js';
import { team } from '../engine/router.js';

const SHOWN = ['claude-code', 'codex', 'gemini', 'grok-cli'];

export function localClient() {
  const fns = new Set(), rankings = buildRankings();
  const connections = Object.values(CONNECTIONS).map((c) => (SHOWN.includes(c.id) ? { id: c.id, status: 'ready', detail: 'Shown as connected in this preview', hint: 'demo', source: 'env' } : { id: c.id, status: 'missing' }));
  let settings = { prefer: 'plan', mode: 'auto', priority: 'best', pins: {}, off: [], describe: true, check: false, sound: true, speak: false, look: 'dark', autoRank: true, saveTo: '' };
  try { const l = localStorage.getItem('strum-look'); if (l === 'contrast') settings.look = l; } catch { /* no storage here */ }
  const state = () => ({ settings, connections, rankings, team: team({ rankings, connections, settings, priority: settings.priority }), sessions: [], folder: '', aaKey: false });
  const tell = () => fns.forEach((f) => f({ t: 'state', state: state() }));
  const no = async () => { throw new Error('This is a preview page, so it cannot reach your models. The app on your computer can. Play the sample to see a full run.'); };
  return {
    kind: 'preview', canOpenFolder: false, canSave: false, canListen: false,
    limits: 'This is a preview page. The models below are shown as if they were connected. In the app on your computer you connect your own.',
    on(fn) { fns.add(fn); return () => fns.delete(fn); },
    async start() { tell(); return state(); },
    run: no, stop: async () => {}, redo: no, session: no, others: async () => [], rename: no, remove: no, setKey: no, check: no, openFolder: no, fileUrl: no, bytes: no,
    async settings(patch) {
      settings = { ...settings, ...patch }; for (const c of connections) if (SHOWN.includes(c.id)) c.status = settings.off.includes(c.id) ? 'off' : 'ready';
      try { localStorage.setItem('strum-look', settings.look); } catch { /* fine */ } tell();
    },
  };
}
