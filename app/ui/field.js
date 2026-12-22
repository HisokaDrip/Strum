// Puts the light to use. At home it shows how a request would split; during a run it is the timeline.
import { html, signal, computed, effect, useEffect, useRef } from '../vendor/ui.js';
import { Light } from './light.js';
import { page, current, families, names, routeNow, settings, events, ready, talk } from './store.js';
import { CONNECTIONS, JOBS } from '../engine/catalog.js';
import { isOver, sayTime } from '../engine/runstate.js';
import { sound } from './sound.js';

export const unfolded = signal(false); // the person asked to see the timeline of a finished run
const size = signal({ w: innerWidth, h: innerHeight });
addEventListener('resize', () => { size.value = { w: innerWidth, h: innerHeight }; });
export const narrow = computed(() => size.value.w < 900);
const SIDE = 272, TOP = 56;

/** Two parts of one family at the same time get a lane each. */
export function lanes(run) {
  const of = new Map(), ends = {}, name = (f, i) => (i ? `${f}:${i + 1}` : f);
  for (const p of run.parts.filter((x) => x.startedAt && x.family).sort((a, b) => a.startedAt - b.startedAt)) { const l = (ends[p.family] ||= []); let i = l.findIndex((e) => e <= p.startedAt); if (i < 0) i = l.length; l[i] = p.endedAt || (isOver(run) ? run.endedAt : Infinity); of.set(p.id, name(p.family, i)); }
  const need = Object.fromEntries(families.map((f) => [f, ends[f]?.length || 0]));
  if (!isOver(run)) { // leave room now for parts that will overlap later, so nothing jumps
    const by = new Map(run.parts.map((p) => [p.id, p])), after = (p, q, d = 0) => d < 9 && p.needs.some((n) => n === q.id || (by.get(n) && after(by.get(n), q, d + 1)));
    for (const f of families) { const rows = []; for (const p of run.parts.filter((x) => x.family === f && x.role === 'work')) { const r = rows.find((l) => l.every((q) => after(p, q))); if (r) r.push(p); else rows.push([p]); } need[f] = Math.max(need[f], rows.length); }
  } else for (const p of run.parts) if (p.family) need[p.family] ||= 1;
  return { of, ids: families.flatMap((f) => Array.from({ length: Math.min(3, need[f]) }, (_, i) => name(f, i))) };
}
const familyOf = (id) => id.split(':')[0];


/** Where everything sits, measured from the left edge of the main area. One place, so the light and the words can never drift apart. */
export const layout = computed(() => {
  const { h } = size.value, w = size.value.w - (narrow.value ? 0 : SIDE), tiny = w < 640, p = page.value;
  if (p === 'home') {
    const who = [...new Set(routeNow.value.who.map((x) => x.family))], head = narrow.value ? TOP : 0, z = Math.max(150, Math.min(380, h * 0.39)), mid = head + z * 0.55, gap = Math.min(tiny ? 50 : 62, (z - 62) / Math.max(2.4, who.length - 1 || 1));
    const ys = Object.fromEntries(who.map((f, i) => [f, mid + (i - (who.length - 1) / 2) * gap]));
    return { mode: 'home', w, tiny, who, ys, mid, bottom: head + z, gate: tiny ? [w * 0.02, w * 0.15, w * 0.86, w] : [w * 0.08, w * 0.27, w * 0.75, w * 0.94] };
  }
  const c = current.value; c?.v.value; const run = p === 'talk' ? c?.run : null;
  if (p !== 'talk') return { mode: 'rest', w, tiny, ids: [], mid: -80, bottom: 0, gate: [0, 1, w, w + 1] };
  const L = run?.parts.length ? lanes(run) : { ids: [], of: null }, ids = L.ids, n = Math.max(1, ids.length), done = !!run && isOver(run), fold = done && !unfolded.value, low = h < 760;
  const gap = fold ? 9 : done ? 38 : low || tiny ? 46 : 54, first = TOP + (fold ? 13 : done ? 38 : 46), x0 = tiny ? 40 : 132, x1 = w - (tiny ? 34 : 132), ys = Object.fromEntries(ids.map((id, i) => [id, first + i * gap]));
  return { mode: 'run', w, tiny, ids, of: L.of, ys, mid: first + ((n - 1) * gap) / 2, x0, x1, bottom: first + (n - 1) * gap + (fold ? 13 : 38), done, fold, gate: [tiny ? 0 : 14, x0 - 8, x1 + 10, w - (tiny ? 0 : 14)] };
});
effect(() => { const L = layout.value, el = document.documentElement; el.style.setProperty('--band', `${Math.round(L.bottom)}px`); el.toggleAttribute('data-fold', !!L.fold); el.toggleAttribute('data-narrow', narrow.value); });

const rate = new Map();
/** Called for every piece of text that arrives, so a lane moves more when its model writes faster. */
export const feel = (id, n) => { const r = rate.get(id) || { v: 0 }; r.v = Math.min(1, r.v + n / 420); rate.set(id, r); };

const STEPS = [1, 2, 5, 10, 20, 30, 60, 120, 300, 600, 1800];
export function Beam() {
  const canvas = useRef(null), marks = useRef(null), ticks = useRef(null);
  useEffect(() => {
    const f = new Light(canvas.current), el = document.documentElement; el.dataset.gl = f.ok ? 'on' : 'off'; let span = 10, step = 1, last = null, before = null;
    events.pluck = (id, force) => f.pluck(id, force);
    const stops = [
      effect(() => { f.resize(layout.value.w, Math.min(size.value.h, 520)); }), effect(() => { f.setLook(settings.value.look); }),
      effect(() => {
        const L = layout.value, home = L.mode === 'home', n = home ? L.who.length : 0, [a, b, c, d] = L.gate;
        const ids = L.mode === 'run' ? [...families, ...L.ids.filter((x) => !families.includes(x))].slice(0, 8) : families;
        f.set(ids.map((id) => {
          const ink = familyOf(id), kind = families.indexOf(ink), used = home ? L.who.includes(id) : L.ids.includes(id);
          return { id, ink, kind, y: L.ys?.[id] ?? L.mid, split: used ? 1 : 0, tint: used ? 1 : 0, light: home ? (n ? (used ? 0.95 : 0) : 0.25) : used ? 0.2 : L.ids.length ? 0 : 0.25, on: home && used,
            x0: home ? (n ? (L.tiny ? b : b + 190) : a) : L.w * 0.04, x1: home ? (n ? c : d) : L.w * 0.96, size: L.fold ? 0.4 : L.tiny ? 0.7 : 1 };
        }), { y: L.mid, light: L.mode === 'rest' ? 0 : home ? 0.95 : 1, join: home || L.done || !L.ids?.length ? 1 : 0, soft: home ? Math.min(220, L.w * 0.2) : 34, gate: L.gate });
        f.low = L.bottom; if (before && before !== L.mode) f.all = true; before = L.mode; f.grid.top = TOP; f.wake();
      }),
      effect(() => { const c = current.value; c?.v.value; if (page.value === 'talk') f.wake(); }),
    ];
    setTimeout(() => page.peek() === 'home' && f.pluck('claude', 0.9), 250);
    let hum = 0;
    f.onFrame = (dt) => {
      const L = layout.peek(), c = current.peek(), run = page.peek() === 'talk' ? c?.run : null;
      for (const r of rate.values()) r.v *= Math.exp(-dt * 2.2);
      if (!run || L.mode !== 'run') { if (f.parts.length) f.parts = []; f.grid.on = 0; clear(marks.current, ticks.current); return; }
      if (last !== run.id) { last = run.id; span = 10; f.parts = []; }
      const over = isOver(run), now = ((run.endedAt || Date.now()) - run.startedAt) / 1000, want = Math.max(6, now * (over ? 1 : 1.16));
      span += (want - span) * (f.calm ? 1 : 1 - Math.exp(-dt * 5)); const per = (L.x1 - L.x0) / span, x = (t) => L.x0 + t * per;
      const best = STEPS.find((s) => s * per >= (L.tiny ? 44 : 58)) || 3600, show = !L.fold && L.ids.length;
      if (best !== step || !show) { f.grid.on = Math.max(0, f.grid.on - dt * 7); if (f.grid.on <= 0.02 || f.calm) step = best; } else f.grid.on = Math.min(1, f.grid.on + dt * 5);
      f.grid.x = L.x0; f.grid.step = step * per;
      const list = run.parts.filter((p) => p.startedAt && L.of?.has(p.id)); f.parts.length = Math.min(f.parts.length, list.length);
      list.forEach((p, i) => {
        const a = (p.startedAt - run.startedAt) / 1000, b = p.endedAt ? (p.endedAt - run.startedAt) / 1000 : now, o = f.parts[i] || (f.parts[i] = { wrap: over ? 1 : 0, amp: 0 });
        Object.assign(o, { strand: L.of.get(p.id), x0: x(Math.max(0, a)), x1: Math.max(x(Math.max(0, a)) + 6, x(b)), done: p.status !== 'running', level: p.status === 'running' ? (JOBS[p.job]?.kind === 'image' ? 0.55 : Math.max(p.thinking ? 0.28 : 0.4, rate.get(p.id)?.v || 0)) : 0 });
      });
      if (run.status === 'planning') { hum += dt; if (hum > 0.8) { hum = 0; f.pluck('claude', 0.4); } }
      place(marks.current, ticks.current, { run, L, f, x, step, per, list });
      if (!over) f.strands.forEach((s) => { if (s.ring < 0.31) s.ring = 0.31; }); // keeps the clock moving while something runs
    };
    // You can touch the light: moving across it makes it swing, pressing while you move also sounds it.
    let py = null, heard = 0;
    const move = (ev) => {
      const L = layout.peek(); if (L.mode === 'home' && py !== null && !ev.target.closest?.('form, dialog, .examples, .side')) {
        const at = L.who.length ? L.who.map((id) => ({ id, y: L.ys[id] })) : [{ id: 'claude', y: L.mid }];
        for (const s of at) if ((py - s.y) * (ev.clientY - s.y) < 0 && performance.now() - heard > 90) { heard = performance.now(); const force = Math.min(1, 0.25 + Math.abs(ev.movementY || 0) / 40); f.pluck(s.id, 0.3 + force * 0.6); if (ev.buttons) sound.touch(s.id, force); }
      } py = ev.clientY;
    };
    addEventListener('pointermove', move, { passive: true }); document.addEventListener('visibilitychange', () => { if (!document.hidden) f.wake(); }); window.__light = f;
    return () => { stops.forEach((s) => s()); removeEventListener('pointermove', move); };
  }, []);
  return html`<div class="stage" aria-hidden="true"><canvas ref=${canvas}></canvas><div class="ticks" ref=${ticks}></div><div class="marks" ref=${marks}></div><${Labels} /></div>`;
}

/** Who gets which colour, on the light itself. The same words are in the plan line, so screen readers get them there. */
function Labels() {
  const L = layout.value, r = routeNow.value; if (L.mode !== 'home') return null;
  return html`<div class="labels">${L.who.map((f) => html`<p key=${f} data-f=${f} style=${{ transform: `translate(${L.gate[1]}px, ${L.ys[f] - 33}px)` }}><b>${names[f]}</b> <span>${r.who.filter((w) => w.family === f).map((w) => JOBS[w.job].does).join(', ')}</span></p>`)}</div>`;
}

function clear(marks, ticks) { if (marks?.childElementCount) marks.replaceChildren(); if (ticks?.childElementCount) ticks.replaceChildren(); }
/** Moves the numbers, names and times that sit on the lanes. They follow every frame, so this skips the framework. */
function place(marks, ticks, { L, x, step, per, list, run, f }) {
  if (!marks) return; const work = run.parts.filter((p) => p.role === 'work'), seen = new Set();
  for (const p of list) {
    seen.add(p.id); let n = marks.querySelector(`[data-part="${p.id}"]`);
    if (!n) { n = document.createElement('span'); n.className = 'mark'; n.dataset.part = p.id; n.innerHTML = '<i></i><em><b></b> <span></span> <u></u></em>'; marks.append(n); }
    n.dataset.f = p.family; n.dataset.s = p.status;
    const no = p.role === 'join' ? '=' : p.role === 'check' ? '?' : String(work.indexOf(p) + 1), x0 = x((p.startedAt - run.startedAt) / 1000), x1 = x(((p.endedAt || run.endedAt || Date.now()) - run.startedAt) / 1000), y = f.yOf(L.of.get(p.id));
    const [i, em] = n.children, [b, t, u] = em.children, time = p.endedAt ? sayTime((p.endedAt - p.startedAt) / 1000) : ''; for (const [node, v] of [[i, no], [b, names[p.family]], [t, p.title], [u, time]]) if (node.textContent !== v) node.textContent = v;
    const later = Math.min(...list.filter((q) => q !== p && L.of.get(q.id) === L.of.get(p.id) && q.startedAt > p.startedAt).map((q) => x((q.startedAt - run.startedAt) / 1000)), L.w - 12);
    n.style.transform = `translate(${x0}px, ${y}px)`; em.style.maxWidth = `${Math.max(0, later - x0 - 16)}px`; if (!f.ok) n.style.setProperty('--len', `${x1 - x0}px`);
  }
  marks.querySelectorAll('[data-part]').forEach((n) => { if (!seen.has(n.dataset.part)) n.remove(); });
  const count = L.ids.length ? Math.min(40, Math.floor((L.x1 - L.x0) / (step * per) + 0.001)) : 0;
  while (ticks.childElementCount > count) ticks.lastChild.remove(); while (ticks.childElementCount < count) ticks.append(document.createElement('span'));
  [...ticks.children].forEach((t, i) => { const s = (i + 1) * step, txt = s < 60 ? `${s} s` : `${s / 60 % 1 ? (s / 60).toFixed(1) : s / 60} min`; if (t.textContent !== txt) t.textContent = txt; t.style.transform = `translate(${x(s)}px, ${L.bottom - 19}px) translateX(-50%)`; t.style.opacity = f.grid.on; });
}
export { talk };
