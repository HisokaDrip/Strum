// The engine: takes one request, decides who does what, runs the parts at the same time,
// joins them, and keeps everything saved. It knows nothing about the screen, and it reaches the
// computer only through "host" (see server/host-node.mjs for what a host must offer).

import { CONNECTIONS, JOBS, MODELS } from './catalog.js';
import { buildRankings, fetchRankings, DAY } from './rankings.js';
import { sketch, planFromSketch, plannerPrompt, readJson, checkPlan, solo } from './plan.js';
import { choices, team, modelNameFor } from './router.js';
import { newRun, newPart, reduce, isOver } from './runstate.js';
import { readFiles, mimeOf, isText, isPicture, langOf, safePath, utf8, toBase64, fromBase64, sniffPicture, extOf } from './files.js';
import { ModelError } from './providers/shared.js';
import * as api from './providers/api.js';
import * as cli from './providers/cli.js';

const DEFAULTS = { prefer: 'plan', mode: 'auto', priority: 'best', pins: {}, off: [], describe: true, check: false, sound: true, speak: false, look: 'dark', autoRank: true, saveTo: '' };
const RUNNERS = {
  'claude-code': { text: cli.claudeCode }, codex: { text: cli.codexText, image: cli.codexImage }, 'grok-cli': { text: cli.grokText, image: cli.grokImage }, antigravity: { text: cli.antigravityText },
  anthropic: { text: api.anthropicText }, openai: { text: api.openaiText, image: api.openaiImage }, gemini: { text: api.geminiAny, image: (o) => api.geminiAny({ ...o, picture: true }) },
  xai: { text: api.xaiText, image: api.xaiImage }, openrouter: { text: api.openrouterText, image: api.openrouterImage },
};
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const clip = (s, n) => (s.length <= n ? s : `${s.slice(0, Math.floor(n * 0.7))}\n\n[... ${s.length - n} characters left out ...]\n\n${s.slice(-Math.floor(n * 0.3))}`);
const fence = (path, text) => { const f = text.includes('```') ? '````' : '```'; return `${f}${langOf(path)} file=${path}\n${text.replace(/\s+$/, '')}\n${f}`; };

export class Engine {
  constructor(host) {
    this.host = host; this.listeners = new Set(); this.live = new Map(); this.cache = new Map();
    this.settings = { ...DEFAULTS }; this.keys = {}; this.connections = []; this.sessions = [];
    this.rankings = buildRankings(); this.extra = new Map();
  }

  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(e) { for (const fn of this.listeners) { try { fn(e); } catch (err) { console.error(err); } } }
  changed() { this.emit({ t: 'state', state: this.state() }); }

  /** Everything the screen needs to draw itself, without secrets. */
  state() {
    return {
      settings: this.settings, connections: this.connections.map(({ key, path, ...c }) => c), rankings: this.rankings,
      team: this.team(), sessions: this.sessions, folder: this.host.outputHome?.(this.settings.saveTo) || '', aaKey: !!this.keys.artificialanalysis,
    };
  }
  opts(more = {}) { return { rankings: this.rankings, connections: this.connections, settings: this.settings, priority: this.settings.priority, ...more }; }
  team(more) { return team(this.opts(more)); }

  /* ---------- Starting up ---------- */

  async start() {
    const { store } = this.host;
    this.settings = { ...DEFAULTS, ...(await store.get('settings') || {}) }; if (!['dark', 'contrast'].includes(this.settings.look)) this.settings.look = 'dark';
    this.keys = await store.get('keys') || {};
    this.sessions = await store.get('sessions') || [];
    const saved = await store.get('rankings');
    if (saved?.jobs && saved.models) this.rankings = saved;
    this.connections = Object.values(CONNECTIONS).map((c) => {
      if (c.pays === 'plan') return { id: c.id, status: 'checking', detail: 'Looking for it' };
      const fromEnv = c.env.map((n) => this.host.env(n)).find(Boolean);
      const key = this.keys[c.id] || fromEnv;
      return key ? { id: c.id, key, status: 'ready', source: this.keys[c.id] ? 'saved' : 'env', hint: key.slice(-4), models: null } : { id: c.id, status: 'missing' };
    });
    this.applyOff();
    this.changed();
    this.checking = Promise.all([
      ...this.connections.filter((c) => CONNECTIONS[c.id].pays === 'plan').map((c) => this.checkConnection(c.id)),
      ...this.connections.filter((c) => c.key).map((c) => this.checkConnection(c.id, { quiet: true })),
    ]).then(() => this.changed());
    if (this.settings.autoRank && Date.now() - Date.parse(this.rankings.live ? this.rankings.checked : 0) > DAY) this.refreshRankings().catch(() => {});
    return this;
  }
  applyOff() { for (const c of this.connections) if (this.settings.off.includes(c.id) && c.status === 'ready') c.status = 'off'; else if (!this.settings.off.includes(c.id) && c.status === 'off') c.status = 'ready'; }
  conn(id) { return this.connections.find((c) => c.id === id); }

  async checkConnection(id, { quiet = false } = {}) {
    const c = this.conn(id), about = CONNECTIONS[id];
    if (!quiet) { c.status = 'checking'; c.detail = 'Checking'; this.changed(); }
    if (about.pays === 'plan') {
      const r = await cli.checkTool(id, this.host);
      Object.assign(c, { path: r.path, installed: r.installed, models: r.models || null, detail: r.detail || (r.installed ? '' : 'Not installed'), status: !r.installed ? 'missing' : r.ready ? 'ready' : 'signin' });
    } else if (c.key) {
      try { const r = await api.checkKey(id, { host: this.host, key: c.key, base: this.base(id) }); Object.assign(c, { status: 'ready', models: r.models, detail: 'The key works' }); } catch (e) {
        // No internet is not the key's fault: leave it on.
        Object.assign(c, e.kind === 'network' || e.kind === 'busy' || e.kind === 'limit' ? { status: 'ready', detail: e.message } : { status: 'problem', detail: e.message });
      }
    } else c.status = 'missing';
    this.applyOff(); this.changed();
    return c.status;
  }
  base(id) { return this.host.env(`STRUM_BASE_${id.toUpperCase()}`) || CONNECTIONS[id].base; }

  /** Opens a normal terminal window with the company's own install or sign-in command. Only commands from the catalogue can run. */
  async setup(id, step) {
    const c = CONNECTIONS[id]; if (!c || c.pays !== 'plan' || !['install', 'login'].includes(step)) throw new Error('Unknown step.');
    const cmd = typeof c[step] === 'object' ? c[step][this.host.platform] : c[step];
    if (!cmd) throw new Error(`Install ${c.name} from ${c.site}, then press Check again.`);
    await this.host.terminal(cmd); return { cmd };
  }

  async setKey(id, key) {
    key = String(key || '').trim();
    if (id === 'artificialanalysis') { if (key) this.keys[id] = key; else delete this.keys[id]; await this.host.store.set('keys', this.keys, { secret: true }); this.changed(); if (key) await this.refreshRankings(); return 'ready'; }
    const c = this.conn(id); if (!c || CONNECTIONS[id].pays !== 'key') throw new Error('Unknown connection.');
    if (key) this.keys[id] = key; else delete this.keys[id];
    await this.host.store.set('keys', this.keys, { secret: true });
    const env = CONNECTIONS[id].env.map((n) => this.host.env(n)).find(Boolean);
    const use = key || env;
    Object.keys(c).forEach((k) => k !== 'id' && delete c[k]);
    Object.assign(c, use ? { key: use, status: 'checking', source: key ? 'saved' : 'env', hint: use.slice(-4) } : { status: 'missing' });
    return use ? this.checkConnection(id) : (this.changed(), 'missing');
  }
  async setSettings(patch) {
    for (const k of Object.keys(patch)) if (!(k in DEFAULTS)) delete patch[k];
    this.settings = { ...this.settings, ...patch }; await this.host.store.set('settings', this.settings); this.applyOff(); this.changed();
  }
  async refreshRankings() {
    const r = await fetchRankings(this.host, { aaKey: this.keys.artificialanalysis });
    if (r.live || r.jobs.image.source.url !== this.rankings.jobs.image?.source?.url) { this.rankings = r; await this.host.store.set('rankings', r); }
    this.changed();
    if (!r.live) throw new Error(`Could not get today's scores. ${r.errors[0] || ''}`.trim());
    return { checked: r.checked, added: r.models.filter((m) => m.isNew).map((m) => m.name) };
  }

  /* ---------- Conversations ---------- */

  async session(id) {
    if (this.cache.has(id)) return this.cache.get(id);
    const s = await this.host.store.get(`session-${id}`); if (!s) throw new Error('That conversation is gone.');
    for (const r of s.runs) if (!isOver(r)) { r.status = 'stopped'; r.endedAt ||= r.startedAt; for (const p of r.parts) if (p.status === 'running' || p.status === 'waiting') p.status = 'stopped'; }
    this.cache.set(id, s); return s;
  }
  async save(s) {
    s.updatedAt = Date.now();
    const at = this.sessions.findIndex((x) => x.id === s.id);
    const line = { id: s.id, title: s.title, updatedAt: s.updatedAt, runs: s.runs.length, files: Object.keys(s.files).length, families: [...new Set(s.runs.flatMap((r) => r.parts.map((p) => p.family)).filter(Boolean))] };
    if (at >= 0) this.sessions.splice(at, 1); this.sessions.unshift(line);
    this.sessions = this.sessions.slice(0, 500);
    await this.host.store.set(`session-${s.id}`, s); await this.host.store.set('sessions', this.sessions);
  }
  async rename(id, title) { const s = await this.session(id); s.title = String(title).trim().slice(0, 80) || s.title; await this.save(s); this.changed(); }
  async remove(id) {
    for (const [rid, r] of this.live) if (r.sessionId === id) this.stop(rid);
    this.cache.delete(id); this.sessions = this.sessions.filter((s) => s.id !== id);
    await this.host.store.remove(`session-${id}`); await this.host.files.removeAll(id); await this.host.store.set('sessions', this.sessions); this.changed();
  }
  async putFile(s, path, bytes, extra = {}) {
    await this.host.files.write(s.id, path, bytes);
    s.files[path] = { ...(s.files[path] || {}), mime: extra.mime || mimeOf(path), size: bytes.length, at: Date.now(), ...extra };
    this.emit({ t: 'file', sessionId: s.id, path, file: s.files[path] });
  }
  async readText(s, path) { return new TextDecoder().decode(await this.host.files.read(s.id, path)); }
  freeName(s, name) { let n = safePath(name), i = 2; const [, stem, ext] = n.match(/^(.*?)(\.[^.]*)?$/); while (s.files[n]) n = `${stem}-${i++}${ext || ''}`; return n; }

  /* ---------- Running ---------- */

  /**
   * @param {{sessionId?:string, prompt:string, attachments?:{name,mime,base64}[], mode?:'auto'|'one'|'split', priority?:string}} req
   * @returns {Promise<{sessionId:string, runId:string}>} returns as soon as the run has started
   */
  async run({ sessionId, prompt, attachments = [], mode = this.settings.mode, priority = this.settings.priority }) {
    prompt = String(prompt || '').trim();
    if (!prompt && !attachments.length) throw new Error('Type what you want first.');
    if (!prompt) prompt = 'Look at the attached files and tell me what matters in them.';
    const now = Date.now();
    const s = sessionId ? await this.session(sessionId) : { id: uid(), title: prompt.replace(/\s+/g, ' ').slice(0, 70), createdAt: now, updatedAt: now, runs: [], files: {} };
    if (!sessionId) this.cache.set(s.id, s);
    const given = [];
    for (const a of attachments) { const path = this.freeName(s, a.name || 'file.txt'); const bytes = fromBase64(a.base64); await this.putFile(s, path, bytes, { given: true, mime: a.mime || mimeOf(path) }); given.push(path); }
    const run = newRun({ id: uid(), prompt, attachments: given, mode, priority, at: now });
    s.runs.push(run);
    const job = { sessionId: s.id, abort: new AbortController(), buffer: new Map(), timer: null };
    this.live.set(run.id, job);
    await this.save(s);
    this.emit({ t: 'run', sessionId: s.id, run: structuredClone(run), files: s.files, title: s.title });
    this.changed();
    job.finished = this.work(s, run, job).catch((e) => this.fail(s, run, job, e));
    return { sessionId: s.id, runId: run.id };
  }
  stop(runId) { this.live.get(runId)?.abort.abort(); }
  wait(runId) { return this.live.get(runId)?.finished; }

  /** Applies one event here and tells every screen. Text is sent in small batches so the screen stays smooth. */
  event(s, run, e) {
    const job = this.live.get(run.id);
    if (e.k === 'text' && job) {
      reduce(run, e);
      job.buffer.set(e.id, (job.buffer.get(e.id) || '') + e.text);
      job.timer ||= setTimeout(() => this.flush(s, run), 40);
      return;
    }
    if (job?.timer) this.flush(s, run);
    reduce(run, e);
    this.emit({ t: 'event', sessionId: s.id, runId: run.id, e });
  }
  flush(s, run) {
    const job = this.live.get(run.id); if (!job) return;
    clearTimeout(job.timer); job.timer = null;
    for (const [id, text] of job.buffer) this.emit({ t: 'event', sessionId: s.id, runId: run.id, e: { k: 'text', id, text } });
    job.buffer.clear();
  }
  async fail(s, run, job, e) {
    const stopped = job.abort.signal.aborted || e?.kind === 'stopped';
    for (const p of run.parts) if (p.status === 'running' || p.status === 'waiting') this.event(s, run, { k: 'part', id: p.id, set: { status: stopped ? 'stopped' : 'failed', endedAt: Date.now() } });
    this.event(s, run, { k: 'status', status: stopped ? 'stopped' : 'failed', at: Date.now(), error: stopped ? null : e?.message || String(e) });
    this.live.delete(run.id); await this.save(s).catch(() => {}); this.changed();
  }

  async work(s, run, job) {
    if (this.checking) { let t; await Promise.race([this.checking, new Promise((r) => { t = setTimeout(r, 6000); })]); clearTimeout(t); }
    const signal = job.abort.signal;
    const about = await this.look(s, run);
    const plan = await this.plan(s, run, about, signal);
    if (signal.aborted) throw new ModelError('stopped', 'Stopped.');
    const parts = this.cast(run, plan, about);
    if (!parts.length) throw new Error('No model is connected yet. Open Models and connect one.');
    this.event(s, run, { k: 'plan', plan: { solo: parts.length === 1, why: plan.why, brief: plan.brief, finish: plan.finish, by: plan.by }, parts });
    await this.perform(s, run, about, signal);
  }

  /** What the request comes with: attached files, earlier work, pictures. */
  async look(s, run) {
    const at = run.attachments.map((p) => ({ path: p, ...s.files[p] }));
    const isCode = (f) => isText(f.path) && !/\.(txt|md|csv)$/i.test(f.path);
    const before = s.runs.slice(0, -1).filter((r) => r.status === 'done').slice(-3);
    const madePictures = Object.entries(s.files).filter(([p, f]) => isPicture(p) && !f.given).sort((a, b) => a[1].at - b[1].at).map(([p]) => p);
    return {
      attached: at, names: at.map((f) => f.path), images: at.filter((f) => /^image\//.test(f.mime)).length, code: at.filter(isCode).length, files: at.filter((f) => !/^image\//.test(f.mime)).length,
      av: at.some((f) => /^(audio|video)\//.test(f.mime)), hasPicture: madePictures.length > 0, lastPicture: madePictures[madePictures.length - 1] || null,
      earlier: before.map((r) => `They asked: ${clip(r.prompt, 500)}\nThey got: ${clip(r.result.text.replace(/\{\{file:([^}]+)\}\}/g, '[file $1]'), 1500)}`).join('\n\n'),
      made: Object.keys(s.files).filter((p) => !run.attachments.includes(p)),
    };
  }

  async plan(s, run, about, signal) {
    const text = run.prompt;
    const sk = sketch(text, about);
    const words = text.replace(/```[\s\S]*?(```|$)/g, ' ');
    const roles = this.team({ priority: run.priority, av: about.av });
    if (!roles.length) return { ...solo(sk.jobs[0] || 'chat', text), by: 'instant' };
    // With one company connected and no picture to make, splitting would only add waiting.
    const oneFamily = new Set(roles.filter((r) => JOBS[r.job].kind === 'text').map((r) => r.family)).size < 2;
    const canPicture = sk.jobs.some((j) => JOBS[j].kind === 'image') && roles.some((r) => JOBS[r.job].kind === 'image');
    const oneModel = oneFamily && !canPicture;
    const main = sk.jobs.find((j) => JOBS[j].kind === 'text') || sk.jobs[0] || 'chat';
    if (run.mode === 'one') return { ...solo(sk.mixed ? main : sk.jobs[0], text, 'You asked for one model.'), by: 'instant' };
    if (oneModel && run.mode !== 'split') return { ...solo(main, text, `${JOBS[main].kind === 'text' ? 'One model' : 'It'} can do all of this.`), by: 'instant' };
    const list = (words.match(/^\s*(?:[-*]|\d+[.)])\s+/gm) || []).length;
    if (run.mode === 'auto' && !sk.mixed && words.length < 900 && list < 3) return { ...solo(sk.jobs[0], text), by: 'instant' };

    const planners = choices('chat', this.opts({ priority: 'quick' })).sort((a, b) => (CONNECTIONS[a.conn.id].pays === 'key' ? 0 : 1) - (CONNECTIONS[b.conn.id].pays === 'key' ? 0 : 1)).slice(0, 2);
    let ask = plannerPrompt(words.length < text.length && text.length > 12000 ? clip(text, 12000) : text, { team: roles, given: about, earlier: about.earlier });
    if (run.mode === 'split') ask += '\n\nThe person wants this split between at least two different jobs. Use at least two parts.';
    for (const c of planners) {
      const quick = new AbortController(); const stop = () => quick.abort(); signal.addEventListener('abort', stop);
      const limit = setTimeout(stop, CONNECTIONS[c.conn.id].pays === 'key' ? 20000 : 45000);
      try {
        const reply = await this.collect(c, { system: 'You are a careful planner. You answer with JSON only.', prompt: ask, effort: 'quick', signal: quick.signal });
        const plan = checkPlan(readJson(reply.text), text);
        if (plan) return { ...plan, by: c.model.name };
      } catch (e) { if (signal.aborted) throw new ModelError('stopped', 'Stopped.'); this.mark(c, e); } finally { clearTimeout(limit); signal.removeEventListener('abort', stop); }
    }
    return { ...(sk.mixed ? planFromSketch(text, about) : solo(main, text)), by: 'instant' };
  }

  /** Gives every part a model. If one model ends up with all the writing work and there is no picture, it does the whole thing alone. */
  cast(run, plan, about) {
    const pickFor = (job) => choices(job, this.opts({ priority: run.priority, av: about.av && job === 'media' }))[0];
    let parts = plan.parts.map((p) => {
      let c = pickFor(p.job), drawn = false;
      if (!c && JOBS[p.job].kind === 'image') { c = pickFor('code'); drawn = !!c; }
      return { ...newPart(p), pick: c, drawn };
    }).filter((p) => p.pick);
    if (parts.length > 1 && run.mode !== 'split' && parts.every((p) => JOBS[p.job].kind === 'text' && !JOBS[p.job].tools && p.pick.model.id === parts[0].pick.model.id)) {
      const w = parts.find((p) => p.job === 'web') || parts.find((p) => p.job === 'code') || parts[0];
      Object.assign(plan, { solo: true, brief: '', finish: 'join', why: `${w.pick.model.name} is the best choice for every piece of this, so it does it all.` });
      parts = [{ ...newPart({ id: 'p1', job: w.job, title: w.title, ask: run.prompt }), pick: w.pick }];
    }
    for (const p of parts) {
      Object.assign(p, this.credit(p.pick));
      if (p.drawn) { const svg = p.file ? p.file.replace(/\.png$/, '.svg') : 'picture.svg'; for (const q of parts) q.ask = q.ask.split(p.file).join(svg); plan.brief = (plan.brief || '').split(p.file).join(svg); p.file = svg; p.notes.push(`No picture model is connected, so ${p.modelName} draws it as code.`); }
      if (p.pick.insteadOf && JOBS[p.job].tools) p.notes.push(p.job === 'social' ? 'Only Grok can search X. Connect Grok to get real posts.' : 'No connected model can search the web, so this comes from memory and may be out of date.');
      if (JOBS[p.job].kind === 'image' && !p.file) p.file = 'picture.png';
      delete p.pick;
    }
    const ids = new Set(parts.map((p) => p.id));
    for (const p of parts) p.needs = p.needs.filter((n) => ids.has(n));
    return parts;
  }
  credit(c) { return { model: c.model.id, modelName: c.model.name, family: c.model.family, via: c.conn.id, paidBy: CONNECTIONS[c.conn.id].pays }; }

  /** Runs every waiting part as soon as the parts it needs are done, then finishes the result. */
  async perform(s, run, about, signal, { only = null, forced = null } = {}) {
    const mine = () => run.parts.filter((p) => p.role === 'work' && (!only || only.has(p.id)));
    const going = new Map();
    for (;;) {
      if (signal.aborted) throw new ModelError('stopped', 'Stopped.');
      for (const p of mine()) {
        if (p.status !== 'waiting' || going.has(p.id)) continue;
        const needs = p.needs.map((n) => run.parts.find((q) => q.id === n)).filter(Boolean);
        if (needs.some((q) => q.status === 'waiting' || q.status === 'running')) continue;
        going.set(p.id, this.part(s, run, p, about, signal, forced?.[p.id]).finally(() => going.delete(p.id)));
      }
      if (!going.size) break;
      await Promise.race(going.values());
    }
    const work = run.parts.filter((p) => p.role === 'work');
    if (work.every((p) => p.status !== 'done')) throw new Error(work.map((p) => p.error).find(Boolean) || 'None of the models could do this.');
    await this.finish(s, run, about, signal);
    this.event(s, run, { k: 'status', status: 'done', at: Date.now() });
    this.live.delete(run.id);
    await this.host.files.publish?.(s, run, this.settings.saveTo).catch(() => {});
    await this.save(s); this.changed();
  }

  async part(s, run, p, about, signal, forced) {
    this.event(s, run, { k: 'part', id: p.id, set: { status: 'running', startedAt: Date.now(), thinking: true } });
    const kind = JOBS[p.job].kind, drawn = /\.svg$/.test(p.file || '') && kind === 'image';
    const jobForPick = drawn ? 'code' : p.job;
    const { system, prompt, files } = await this.brief(s, run, p, about, drawn);
    const skip = new Set(); let last = null;
    for (let tries = 0; tries < 4; tries++) {
      let options = choices(jobForPick, this.opts({ priority: run.priority, av: about.av && p.job === 'media', skip }));
      if (tries === 0) { const same = options.filter((o) => o.model.id === (forced || p.model)); options = [...same, ...options.filter((o) => !same.includes(o))]; }
      const c = options[0]; if (!c) break;
      if (tries > 0) { this.event(s, run, { k: 'note', id: p.id, text: `${last.name} could not do it (${this.shortly(last.error)}), so ${c.model.name} took over.` }); }
      this.event(s, run, { k: 'part', id: p.id, set: { ...this.credit(c), text: '', thinking: true } });
      try {
        if (kind === 'image' && !drawn) await this.makePicture(s, run, p, c, { prompt, files, signal }); else await this.makeText(s, run, p, c, { system, prompt, files, signal, drawn });
        this.event(s, run, { k: 'part', id: p.id, set: { status: 'done', endedAt: Date.now(), thinking: false } });
        return;
      } catch (e) {
        if (signal.aborted || e.kind === 'stopped') { this.event(s, run, { k: 'part', id: p.id, set: { status: 'stopped', endedAt: Date.now(), thinking: false } }); throw new ModelError('stopped', 'Stopped.'); }
        this.mark(c, e); last = { name: c.model.name, error: e };
        skip.add(`${c.conn.id}/${c.model.id}`);
        // A plan that is used up, or a tool that is signed out, will fail for its other models too.
        if (['auth', 'credit', 'limit', 'network'].includes(e.kind)) for (const m of this.rankings.models) skip.add(`${c.conn.id}/${m.id}`);
      }
    }
    this.event(s, run, { k: 'part', id: p.id, set: { status: 'failed', endedAt: Date.now(), thinking: false, error: last?.error?.message || 'No connected model can do this part.' } });
  }
  shortly(e) { return { auth: 'not signed in', credit: 'no credit left', limit: 'limit reached', model: 'not on your plan', refused: 'it declined', network: 'no connection', busy: 'too busy' }[e.kind] || 'it had an error'; }
  /** Remembers a broken connection so the next part does not walk into it too. */
  mark(c, e) { if (e?.kind === 'auth') { c.conn.status = CONNECTIONS[c.conn.id].pays === 'plan' ? 'signin' : 'problem'; c.conn.detail = e.message; this.changed(); } }

  async *ask(c, o) {
    const run = RUNNERS[c.conn.id][c.model.kind];
    yield* run({ host: this.host, key: c.conn.key, path: c.conn.path, base: CONNECTIONS[c.conn.id].base ? this.base(c.conn.id) : undefined, model: modelNameFor(c.conn, c.model), ...o });
  }
  async collect(c, o) { let text = ''; for await (const x of this.ask(c, o)) if (x.text) text += x.text; return { text }; }
  cost(c, use) {
    if (!use) return null;
    if (CONNECTIONS[c.conn.id].pays === 'plan') return null;
    if (typeof use.cost === 'number') return use.cost;
    return c.model.price ? (use.in * c.model.price.in + use.out * c.model.price.out) / 1e6 : null;
  }

  async makeText(s, run, p, c, { system, prompt, files, signal, drawn }) {
    const web = JOBS[p.job].tools?.filter((t) => CONNECTIONS[c.conn.id].can.includes(t)) || [];
    const effort = run.priority === 'quick' || p.job === 'chat' ? 'quick' : p.job === 'think' && run.priority === 'best' ? 'deep' : 'normal';
    let use = null;
    for await (const x of this.ask(c, { system, prompt, files, tools: web, effort, signal })) {
      if (x.text) this.event(s, run, { k: 'text', id: p.id, text: x.text });
      else if (x.source) this.event(s, run, { k: 'source', id: p.id, source: x.source, cited: true });
      else if (x.found) this.event(s, run, { k: 'source', id: p.id, source: x.found, cited: false });
      else if (x.usage) use = x.usage;
      else if (x.note) this.event(s, run, { k: 'note', id: p.id, text: x.note });
    }
    if (!p.text.trim()) throw new ModelError('other', `${c.model.name} gave an empty answer.`);
    this.event(s, run, { k: 'part', id: p.id, set: { usage: use, cost: this.cost(c, use) } });
    if (drawn) {
      const svg = p.text.match(/<svg[\s\S]*<\/svg>/i)?.[0]; if (!svg) throw new ModelError('other', `${c.model.name} did not draw anything.`);
      await this.putFile(s, p.file, utf8(cleanSvg(svg)), { by: c.model.name, family: c.model.family, ask: p.ask, alt: p.title });
      this.event(s, run, { k: 'files', id: p.id, files: [p.file] }); this.event(s, run, { k: 'part', id: p.id, set: { text: '' } }); return;
    }
    if (['code', 'web'].includes(p.job)) {
      const got = readFiles(p.text, { nameLoose: true });
      if (got.files.length) {
        for (const f of got.files) await this.putFile(s, f.path, utf8(f.content), { by: c.model.name, family: c.model.family });
        this.event(s, run, { k: 'files', id: p.id, files: got.files.map((f) => f.path) });
      }
    } else {
      const got = readFiles(p.text);
      for (const f of got.files) await this.putFile(s, f.path, utf8(f.content), { by: c.model.name, family: c.model.family });
      if (got.files.length) this.event(s, run, { k: 'files', id: p.id, files: got.files.map((f) => f.path) });
    }
  }

  async makePicture(s, run, p, c, { prompt, files, signal }) {
    let picture = null, use = null;
    for await (const x of this.ask(c, { prompt, files, shape: p.shape, effort: run.priority === 'quick' ? 'quick' : 'normal', signal })) { if (x.picture) picture = x.picture; else if (x.usage) use = x.usage; }
    if (!picture) throw new ModelError('other', `${c.model.name} did not return a picture.`);
    const bytes = fromBase64(picture.base64);
    const mime = sniffPicture(bytes); if (!mime) throw new ModelError('other', `${c.model.name} returned something that is not a picture.`);
    await this.putFile(s, p.file, bytes, { mime, by: c.model.name, family: c.model.family, ask: p.ask, alt: p.title });
    this.event(s, run, { k: 'files', id: p.id, files: [p.file] });
    this.event(s, run, { k: 'part', id: p.id, set: { usage: use, cost: this.cost(c, use) } });
    if (this.settings.describe) { const job = this.live.get(run.id); (job.after ||= []).push(this.describe(s, p.file, mime, picture.base64).catch(() => {})); }
  }

  /** Has a quick model say in words what a picture shows, for people who cannot see it. */
  async describe(s, path, mime, base64) {
    const c = choices('chat', this.opts({ priority: 'quick' })).find((o) => o.model.sees?.includes('image')); if (!c) return;
    const limit = AbortSignal.timeout ? AbortSignal.timeout(60000) : undefined;
    const { text } = await this.collect(c, { system: 'You describe pictures for people who cannot see them.', effort: 'quick', signal: limit, files: [{ name: path.split('/').pop(), mime, base64 }], prompt: 'Describe this picture in one to three plain sentences. Start with the main subject. Read out any words in it exactly. Mention anything that looks wrong or broken. Do not start with "This picture".' });
    if (!text.trim()) return;
    s.files[path] = { ...s.files[path], alt: text.trim().slice(0, 900), described: true };
    this.emit({ t: 'file', sessionId: s.id, path, file: s.files[path] });
    await this.save(s);
  }

  /* ---------- What each model is told ---------- */

  async brief(s, run, p, about, drawn) {
    const today = new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    const split = run.parts.filter((q) => q.role === 'work').length > 1;
    const kind = JOBS[p.job].kind;
    const files = [];
    for (const f of about.attached) {
      const sendable = /^(image\/(png|jpe?g|webp|gif)|application\/pdf|audio\/|video\/)/.test(f.mime);
      if (sendable && (kind === 'text' ? !split || ['media', 'code', 'web', 'think', 'write', 'chat'].includes(p.job) : /^image\//.test(f.mime))) files.push({ name: f.path, mime: f.mime, base64: toBase64(await this.host.files.read(s.id, f.path)) });
    }
    if (kind === 'image' && p.job === 'edit' && !files.length && about.lastPicture) files.push({ name: about.lastPicture, mime: s.files[about.lastPicture].mime, base64: toBase64(await this.host.files.read(s.id, about.lastPicture)) });

    if (kind === 'image' && !drawn) {
      const look = split && run.plan?.brief ? `\n\nShared decisions to respect where they apply:\n${run.plan.brief}` : '';
      return { system: '', prompt: `${p.ask}${look}`, files };
    }

    const rules = [`Today is ${today}.`];
    if (split) rules.push('You are one of several AI models working on the same request at the same time. Do only your part and do it completely. What you return is used exactly as it is, so do not talk about the other parts or ask questions. If something is unclear, choose sensibly.');
    else rules.push('Do the whole request. If something is unclear, choose sensibly and say so in one line.');
    if (['code', 'web'].includes(p.job) && !drawn) rules.push('Give every file in full, each in its own fenced code block. Right after the language write file= and the name, like this: ```html file=index.html . Never shorten code with comments such as "rest stays the same". Outside the files write only a few plain sentences about what you did and how to use it.');
    if (p.job === 'web' && !drawn) rules.push('Unless asked otherwise, build one self-contained index.html that opens by itself with no build step. Make it work on phones, with the keyboard and with screen readers, and give it a clear look of its own instead of a stock template.');
    if (p.job === 'write') rules.push('Return only the finished text, ready to use, with no introduction.');
    if (p.job === 'think') rules.push('Give the answer first, then the reasoning that matters.');
    if (p.job === 'research') rules.push('Search the web. Give facts with links to the pages they come from, written as [title](address). Say clearly what you could not confirm.');
    if (p.job === 'social') rules.push('Search X for recent posts. Say what people are saying, with links to real posts. Never invent a post, a name or a number.');
    if (drawn) rules.push('Draw the picture as one complete SVG with a viewBox. Reply with the SVG only. Do not use scripts or outside files.');
    if (!['code', 'web'].includes(p.job)) rules.push('Write in plain Markdown.');

    const out = [];
    if (about.earlier) out.push(`Earlier in this conversation:\n${about.earlier}`);
    // Files as text: what was attached now, and for code also what was made before.
    const want = [...about.attached.filter((f) => isText(f.path)).map((f) => f.path)];
    if (['code', 'web'].includes(p.job)) want.push(...about.made.filter((f) => isText(f) && !want.includes(f)));
    let room = 160000; const shown = [];
    for (const path of want) { const t = await this.readText(s, path).catch(() => null); if (t === null || room <= 0) continue; const c = clip(t, Math.min(room, 80000)); room -= c.length; shown.push(fence(path, c)); }
    if (shown.length) out.push(`Files so far:\n\n${shown.join('\n\n')}`);
    const pics = about.made.filter((f) => isPicture(f));
    if (pics.length && ['code', 'web'].includes(p.job)) out.push(`Pictures that already exist and can be used by name: ${pics.map((f) => `${f} (${(s.files[f].alt || '').slice(0, 160)})`).join('; ')}`);

    if (!split) { out.push(about.earlier || shown.length ? `The request now:\n${run.prompt}` : run.prompt); return { system: rules.join('\n\n'), prompt: out.join('\n\n'), files }; }

    out.push(`The whole request, so you know the goal:\n<request>\n${clip(run.prompt, 12000)}\n</request>`);
    if (run.plan?.brief) out.push(`Shared decisions that every part follows:\n${run.plan.brief}`);
    const others = run.parts.filter((q) => q.role === 'work' && q !== p && q.file && !p.needs.includes(q.id));
    if (others.length && ['code', 'web'].includes(p.job)) out.push(`Pictures that others are making right now. Use them by file name, they will sit in the same folder:\n${others.map((q) => `- ${q.file}${q.shape !== 'auto' ? ` (${q.shape})` : ''}: ${clip(q.ask, 300)}`).join('\n')}`);
    for (const n of p.needs) {
      const q = run.parts.find((x) => x.id === n); if (!q || q.status !== 'done') continue;
      if (q.file && isPicture(q.file)) out.push(`Finished already, a picture called ${q.file}: ${clip(q.ask, 300)}`); else out.push(`Finished already, "${q.title}" by ${q.modelName}. Build on it:\n<finished>\n${clip(q.text, 40000)}\n</finished>`);
    }
    out.push(`Your part: ${p.title}\n${p.ask}`);
    return { system: rules.join('\n\n'), prompt: out.join('\n\n'), files };
  }

  /* ---------- Putting it together ---------- */

  async finish(s, run, about, signal) {
    const work = run.parts.filter((p) => p.role === 'work'), ok = work.filter((p) => p.status === 'done');
    for (const old of run.parts.filter((p) => p.role !== 'work')) run.parts.splice(run.parts.indexOf(old), 1);
    const texts = ok.filter((p) => p.text.trim());
    const body = (p) => readFiles(p.text, { nameLoose: ['code', 'web'].includes(p.job) }).text;
    const pictures = ok.flatMap((p) => p.files.filter(isPicture));
    const mark = (f) => `{{file:${f}}}`;
    let text = '';

    if (work.length === 1) { text = [body(ok[0]), ...(ok[0].text.trim() ? [] : ok[0].files.map(mark))].join('\n\n').trim(); } else if (run.plan.finish === 'blend' && texts.length > 1) text = await this.blend(s, run, texts, pictures, body, signal);

    if (!text) {
      // The parts fit together by themselves: a finished page comes first, then the rest in the order it was asked for.
      const page = ok.find((p) => p.files.some((f) => /\.html?$/i.test(f)));
      const usedByPage = page ? (await Promise.all(page.files.filter(isText).map((f) => this.readText(s, f).catch(() => '')))).join('\n') : '';
      const blocks = [];
      if (page) blocks.push(body(page));
      const inPage = (p) => page && page.needs.includes(p.id);
      for (const p of ok) {
        if (p === page) continue;
        const pics = p.files.filter(isPicture);
        if (pics.length) { blocks.push(...pics.filter((f) => !usedByPage.includes(f)).map(mark)); if (!p.text.trim()) continue; }
        if (inPage(p) && JOBS[p.job].id !== 'research' && JOBS[p.job].id !== 'social') continue; // its words are already on the page
        blocks.push(texts.length > 1 ? `## ${p.title}\n\n${body(p)}` : body(p));
      }
      text = blocks.filter(Boolean).join('\n\n');
    }

    const failed = work.filter((p) => p.status !== 'done');
    if (failed.length) text += `\n\n> **Missing:** ${failed.map((p) => `${p.title}. ${p.error || ''}`.trim()).join(' ')}`;
    let result = await this.settle(s, run, text);
    if (this.settings.check && !signal.aborted) result = await this.doubleCheck(s, run, result, about, signal) || result;
    this.event(s, run, { k: 'result', result });
    const after = this.live.get(run.id)?.after; if (after) Promise.all(after).catch(() => {});
  }

  /** Lists the files a result uses and adds any that the text forgot to mention. */
  async settle(s, run, text) {
    const made = [...new Set(run.parts.flatMap((p) => p.files))].filter((f) => s.files[f]);
    const named = new Set([...text.matchAll(/\{\{file:([^}]+)\}\}/g)].map((m) => m[1].trim()));
    text = text.replace(/\{\{file:([^}]+)\}\}/g, (all, f) => (s.files[f.trim()] ? all : ''));
    const pageText = (await Promise.all(made.filter((f) => /\.(html?|css|m?js)$/i.test(f)).map((f) => this.readText(s, f).catch(() => '')))).join('\n');
    const lost = made.filter((f) => !named.has(f) && !(isPicture(f) && pageText.includes(f)));
    if (lost.length) text = `${text}\n\n${lost.map((f) => `{{file:${f}}}`).join('\n\n')}`;
    return { text: text.trim(), files: made };
  }

  async blend(s, run, texts, pictures, body, signal) {
    const c = choices('write', this.opts({ priority: run.priority }))[0]; if (!c) return '';
    const p = newPart({ id: 'join', role: 'join', job: 'write', title: 'Put it together', needs: texts.map((t) => t.id) });
    Object.assign(p, this.credit(c), { status: 'running', startedAt: Date.now(), thinking: true });
    this.event(s, run, { k: 'add', part: p });
    const live = run.parts.find((x) => x.id === 'join');
    const files = [...new Set(run.parts.flatMap((x) => x.files))];
    const prompt = `Several AI models each did a part of one request. Write the one finished answer the person gets.

The request:
<request>
${clip(run.prompt, 12000)}
</request>

${texts.map((t) => `<part title="${t.title}" by="${t.modelName}">\n${clip(body(t), 40000)}\n</part>`).join('\n\n')}
${files.length ? `\nFiles that were made: ${files.join(', ')}. To show a file, write {{file:NAME}} on a line of its own. Do not repeat what is inside a file.` : ''}

Rules
- Keep everything useful from the parts. Keep links, numbers and names exactly.
- Remove repetition. If two parts disagree, say so in one plain sentence.
- Do not mention the parts, the models or how this was made.
- Start with what the person asked for most. No introduction.`;
    try {
      let use = null;
      for await (const x of this.ask(c, { system: 'You join finished pieces into one clear answer in plain Markdown.', prompt, effort: 'quick', signal })) { if (x.text) this.event(s, run, { k: 'text', id: 'join', text: x.text }); else if (x.usage) use = x.usage; }
      this.event(s, run, { k: 'part', id: 'join', set: { status: 'done', endedAt: Date.now(), thinking: false, usage: use, cost: this.cost(c, use) } });
      return live.text.trim();
    } catch (e) {
      if (signal.aborted) throw new ModelError('stopped', 'Stopped.');
      this.event(s, run, { k: 'part', id: 'join', set: { status: 'failed', endedAt: Date.now(), thinking: false, error: e.message } });
      return '';
    }
  }

  /** A model from another company looks for mistakes in the result and repairs them. */
  async doubleCheck(s, run, result, about, signal) {
    const main = run.parts.find((p) => p.job === 'web') || run.parts.find((p) => p.job === 'code') || run.parts.find((p) => p.role === 'join') || run.parts.find((p) => p.text);
    if (!main || !result.text) return null;
    const isBuild = result.files.some((f) => isText(f));
    const c = choices(isBuild ? 'code' : 'think', this.opts({ priority: run.priority })).find((o) => o.model.family !== main.family); if (!c) return null;
    const p = newPart({ id: 'check', role: 'check', job: isBuild ? 'code' : 'think', title: 'Check the result', needs: [] });
    Object.assign(p, this.credit(c), { status: 'running', startedAt: Date.now(), thinking: true });
    this.event(s, run, { k: 'add', part: p });
    const live = run.parts.find((x) => x.id === 'check');
    const shown = []; for (const f of result.files.filter(isText)) shown.push(fence(f, clip(await this.readText(s, f), 60000)));
    const prompt = `Another AI model made the result below. Look for real mistakes only: something asked for but missing, wrong facts or sums, code that will not run, files that do not fit together. Ignore taste.

The request:
<request>
${clip(run.prompt, 12000)}
</request>

The result:
<result>
${clip(result.text, 40000)}
</result>
${shown.length ? `\nIts files:\n\n${shown.join('\n\n')}` : ''}

If there is nothing real to fix, reply with exactly: OK
Otherwise write one line that starts with "Fixed:" and says in plain words what was wrong. Then give only what changes: each corrected file in full in a fenced block with file= and its name, and if the text itself changes, the full corrected text in a fenced block that starts with \`\`\`answer`;
    try {
      let use = null;
      for await (const x of this.ask(c, { system: 'You check work carefully and honestly. You do not invent problems.', prompt, effort: run.priority === 'quick' ? 'quick' : 'normal', signal })) { if (x.text) this.event(s, run, { k: 'text', id: 'check', text: x.text }); else if (x.usage) use = x.usage; }
      const reply = live.text.trim(); const got = readFiles(reply); const wrote = reply.match(/```answer\s*\n([\s\S]*?)\n```/);
      const changed = [];
      if (!/^ok\W*$/i.test(reply)) for (const f of got.files) if (result.files.includes(f.path) && isText(f.path)) { await this.putFile(s, f.path, utf8(f.content), { fixedBy: c.model.name }); changed.push(f.path); }
      const said = reply.match(/fixed:\s*(.+)/i)?.[1]?.trim();
      const did = changed.length || wrote;
      this.event(s, run, { k: 'part', id: 'check', set: { status: 'done', endedAt: Date.now(), thinking: false, usage: use, cost: this.cost(c, use), files: changed, notes: [did ? said || 'Fixed small mistakes.' : 'Found nothing to fix.'] } });
      return wrote ? { ...result, text: (await this.settle(s, run, wrote[1])).text } : result;
    } catch (e) {
      if (signal.aborted) throw new ModelError('stopped', 'Stopped.');
      this.event(s, run, { k: 'part', id: 'check', set: { status: 'failed', endedAt: Date.now(), thinking: false, error: e.message } });
      return null;
    }
  }

  /** Does one part again, with a model of the person's choice, then everything that depended on it. */
  async redo({ sessionId, runId, partId, model }) {
    const s = await this.session(sessionId), run = s.runs.find((r) => r.id === runId);
    if (!run || !isOver(run)) throw new Error('Wait until this has finished.');
    const ids = new Set([partId]);
    for (let grew = true; grew;) { grew = false; for (const p of run.parts) if (p.role === 'work' && !ids.has(p.id) && p.needs.some((n) => ids.has(n))) { ids.add(p.id); grew = true; } }
    const job = { sessionId, abort: new AbortController(), buffer: new Map(), timer: null };
    this.live.set(run.id, job);
    run.startedAt = Date.now();
    this.event(s, run, { k: 'reset', ids: [...ids] });
    this.emit({ t: 'run', sessionId, run: structuredClone(run), files: s.files, title: s.title });
    job.finished = (async () => { const about = await this.look(s, run); await this.perform(s, run, about, job.abort.signal, { only: ids, forced: model ? { [partId]: model } : null }); })().catch((e) => this.fail(s, run, job, e));
    return { sessionId, runId };
  }

  /** Models that could do a part instead, for the "try another" list. */
  others(job) { const seen = new Set(); return choices(job, this.opts({ priority: 'best' })).filter((c) => !seen.has(c.model.id) && seen.add(c.model.id)).map((c) => ({ id: c.model.id, name: c.model.name, family: c.model.family, conn: c.conn.id })); }
}

/** Keeps drawings harmless: no scripts, no event handlers, no outside files. */
export function cleanSvg(svg) {
  let out = svg.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '').replace(/\son\w+\s*=\s*("[^"]*"|'[^']*')/gi, '').replace(/(href\s*=\s*["'])\s*(?!#|data:image\/)[^"']*/gi, '$1');
  if (!/xmlns=/.test(out.slice(0, 400))) out = out.replace(/<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  return out;
}

export { MODELS, JOBS, CONNECTIONS, extOf };
