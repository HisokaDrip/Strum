// What the screen knows, and the few things it can do. All real work happens in the engine.
import { signal, computed, batch } from '../vendor/ui.js';
import { reduce, sayRun, sayTime, seconds, isOver } from '../engine/runstate.js';
import { sound } from './sound.js';
import { say, setAloud } from './say.js';

export const engine = signal(null);            // settings, connections, rankings, team, sessions
export const page = signal('home');            // home, talk, models, library
export const talk = signal(null);              // the open conversation: { id, title, files, runs: [{ run, v }] }
export const notice = signal(null);            // { text, kind, action }
export const lost = signal(false);
export const routeNow = signal({ who: [], segments: [] }); // who would do what with the text typed so far
export const settings = computed(() => engine.value?.settings || {});
export const ready = computed(() => (engine.value?.connections || []).filter((c) => c.status === 'ready'));
export const names = { claude: 'Claude', gpt: 'GPT', gemini: 'Gemini', grok: 'Grok' };
export const families = ['claude', 'gpt', 'gemini', 'grok'];
export let client = null;

const box = (run) => ({ run, v: signal(0) });
const loadedRuns = new Map();
let raf = null; const dirty = new Set();
const touch = (b) => { dirty.add(b); raf ||= requestAnimationFrame(() => { raf = null; batch(() => { for (const x of dirty) x.v.value++; dirty.clear(); }); }); };
export const current = computed(() => { const t = talk.value; if (!t?.runs.length) return null; return t.runs[t.runs.length - 1]; });

export function connect(c) {
  client = c;
  c.on((e) => {
    if (e.t === 'state') { engine.value = e.state; sound.set(!!e.state.settings.sound); setAloud(!!e.state.settings.speak); document.documentElement.dataset.look = e.state.settings.look; }
    else if (e.t === 'lost') { lost.value = true; say('Strum lost its connection. Trying again.'); } else if (e.t === 'back') { lost.value = false; say('Connected again.'); if (talk.value && talk.value.id !== 'sample') open(talk.value.id, { quiet: true }); }
    else if (e.t === 'run') begin(e); else if (e.t === 'event') onEvent(e); else if (e.t === 'file') onFile(e);
  });
  return c.start();
}

function begin(e) {
  const old = loadedRuns.get(e.run.id);
  if (old) { old.run = e.run; touch(old); return; }
  const b = box(e.run); loadedRuns.set(e.run.id, b);
  const t = talk.value;
  if (t && t.id === e.sessionId) { talk.value = { ...t, files: { ...t.files, ...e.files }, runs: [...t.runs, b] }; } else if (expecting === 'new' || expecting === e.sessionId) { talk.value = { id: e.sessionId, title: e.title, files: e.files, runs: [b], preview: passes.get(e.sessionId) }; expecting = null; }
}
// A new conversation can reach the screen before or after the engine's answer to "run", so both orders are handled.
let expecting = null; const passes = new Map();

function onEvent({ sessionId, runId, e }) {
  const b = loadedRuns.get(runId); if (!b) return;
  const t = talk.value; const here = t?.id === sessionId; const run = b.run;
  const was = e.k === 'part' ? run.parts.find((p) => p.id === e.id)?.status : null;
  reduce(run, e); touch(b);
  if (!here) return;
  if (e.k === 'plan') {
    const work = run.parts.filter((p) => p.role === 'work');
    say(work.length === 1 ? `${work[0].modelName} will do this. ${run.plan.why}` : `${work.length} parts. ${work.map((p, i) => `${i + 1}, ${p.modelName}: ${p.title}.`).join(' ')}`);
    [...new Set(work.filter((p) => !p.needs.length).map((p) => p.family))].forEach((id, i) => { sound.start(id, i * 0.07); events.pluck?.(id, 1); });
  } else if (e.k === 'part' && e.set.status && e.set.status !== was) {
    const p = run.parts.find((x) => x.id === e.id);
    if (e.set.status === 'running' && p.needs.length) { sound.start(p.family); events.pluck?.(p.family, 0.8); }
    if (e.set.status === 'done' && run.parts.length > 1) { sound.finish(p.family); say(`${p.modelName} finished: ${p.title}, ${sayTime(seconds(p.startedAt, p.endedAt))}.`); }
    if (e.set.status === 'failed') { sound.thud(); say(`${p.title} did not work. ${p.error || ''}`); }
  } else if (e.k === 'note') say(e.text);
  else if (e.k === 'status') {
    if (e.status === 'done') { const ids = [...new Set(run.parts.map((p) => p.family).filter(Boolean))]; sound.chord(ids); ids.forEach((id, i) => setTimeout(() => events.pluck?.(id, 1.1), i * 45)); say(sayRun(run)); } else if (e.status === 'failed') { sound.thud(); say(sayRun(run)); } else if (e.status === 'stopped') say('Stopped.');
  }
}
/** Small hooks that the strings listen to. */
export const events = { pluck: null };

function onFile({ sessionId, path, file }) {
  const t = talk.value; if (!t || t.id !== sessionId) return;
  const news = file.described && !t.files[path]?.described;
  talk.value = { ...t, files: { ...t.files, [path]: file } };
  if (news) say(`Picture ${path}: ${file.alt}`);
}

export function fail(e, action) { notice.value = { text: e.message || String(e), kind: 'bad', action }; say(notice.value.text); }
export function tell(text) { notice.value = { text, kind: 'ok' }; say(text); setTimeout(() => { if (notice.value?.text === text) notice.value = null; }, 5000); }

/** Moves between home and a conversation. The box you type in glides to its new place instead of jumping. */
function glide(fn) {
  if (!document.startViewTransition || document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) { fn(); return; }
  const t = document.startViewTransition(async () => { fn(); await new Promise((r) => { setTimeout(r); }); }); t.finished.catch(() => {}); t.ready.catch(() => {});
}
/** The sample starts by itself, so the screen only has to be ready for it. */
export function expect() { notice.value = null; expecting = 'new'; talk.value = null; glide(() => { page.value = 'talk'; }); }

export async function send(req) {
  const t = talk.value; const inTalk = page.value === 'talk' && t && t.id !== 'sample';
  notice.value = null; expecting = inTalk ? null : 'new';
  if (!inTalk) { talk.value = null; glide(() => { if (expecting || talk.value) page.value = 'talk'; }); }
  try {
    const r = await client.run({ ...req, sessionId: inTalk ? t.id : undefined });
    if (r.preview) passes.set(r.sessionId, r.preview);
    if (talk.value?.id === r.sessionId) { if (r.preview) talk.value = { ...talk.value, preview: r.preview }; } else if (!inTalk) expecting = r.sessionId;
    return r;
  } catch (e) { expecting = null; if (!inTalk) page.value = 'home'; fail(e); throw e; }
}
export async function open(id, { quiet } = {}) {
  try {
    const s = await client.session(id);
    const runs = s.runs.map((r) => { const b = loadedRuns.get(r.id) || box(r); b.run = r; loadedRuns.set(r.id, b); return b; });
    talk.value = { ...s, runs }; runs.forEach(touch); page.value = 'talk'; if (!quiet) say(`Opened: ${s.title}.`);
  } catch (e) { fail(e); }
}
export function fresh() { notice.value = null; glide(() => { talk.value = null; page.value = 'home'; }); setTimeout(() => document.getElementById('ask')?.focus(), 60); }
export const act = (p, ok) => p.then((r) => { if (ok) tell(typeof ok === 'function' ? ok(r) : ok); return r; }, (e) => { fail(e); });
export const change = (patch) => { engine.value = { ...engine.value, settings: { ...settings.value, ...patch } }; if ('look' in patch) document.documentElement.dataset.look = patch.look; if ('sound' in patch) sound.set(patch.sound); return act(client.settings(patch)); };
export const busy = computed(() => { const c = current.value; if (!c) return false; c.v.value; return !isOver(c.run); });
