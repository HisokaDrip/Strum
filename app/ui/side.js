// The sidebar: start something, find something, and see your models.
import { html, signal, useEffect, useRef } from '../vendor/ui.js';
import { engine, page, talk, busy, families, names, ready, routeNow, fresh, open } from './store.js';
import { CONNECTIONS, JOBS } from '../engine/catalog.js';
import { Icon } from './icons.js';
import { narrow } from './field.js';

export const menu = signal(false);
export const openGoTo = () => dispatchEvent(new CustomEvent('goto'));
const DAY = 864e5, start = () => new Date().setHours(0, 0, 0, 0);
const GROUPS = [['Today', (t) => t >= start()], ['Yesterday', (t) => t >= start() - DAY], ['Last 7 days', (t) => t >= start() - 6 * DAY], ['Older', () => true]];

export function Side() {
  const e = engine.value, r = routeNow.value, p = page.value, box = useRef(null), small = narrow.value, shut = small && !menu.value;
  useEffect(() => { if (!small || !menu.value) return undefined; const was = document.activeElement; box.current.querySelector('button')?.focus(); const k = (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); menu.value = false; } }; addEventListener('keydown', k); return () => { removeEventListener('keydown', k); was?.focus?.(); }; }, [small, menu.value]);
  const go = (x) => { page.value = x; menu.value = false; requestAnimationFrame(() => document.querySelector('[data-start]')?.focus()); };
  const groups = GROUPS.map(([n]) => [n, []]); for (const x of (e?.sessions || []).slice(0, 40)) groups[GROUPS.findIndex(([, f]) => f(x.updatedAt))][1].push(x);
  const mine = (f) => ready.value.filter((c) => [f, '*'].includes(CONNECTIONS[c.id].family));
  return html`${small && menu.value ? html`<div class="veil" onClick=${() => { menu.value = false; }}></div>` : null}<aside class="side" ref=${box} aria-label="Sidebar" inert=${shut} data-open=${menu.value ? '' : undefined}>
    <div class="brand"><button type="button" class="word" onClick=${() => { menu.value = false; fresh(); }} aria-label="Strum, start something new"><${Logo} />strum</button>${small ? html`<button type="button" class="icon" aria-label="Close the menu" onClick=${() => { menu.value = false; }}><${Icon} name="close" /></button>` : null}</div>
    <button type="button" class="item" aria-current=${p === 'home' ? 'page' : undefined} onClick=${() => { menu.value = false; fresh(); }}><${Icon} name="plus" />New</button>
    <button type="button" class="item" onClick=${() => { menu.value = false; openGoTo(); }}><${Icon} name="search" />Search<kbd aria-hidden="true">Ctrl K</kbd></button>
    <button type="button" class="item" aria-current=${p === 'library' ? 'page' : undefined} onClick=${() => go('library')}><${Icon} name="library" />Library</button>
    <nav class="past" aria-label="Recent">${groups.map(([n, l]) => (l.length ? html`<h2>${n}</h2><ul>${l.map((s) => html`<li key=${s.id}><button type="button" class="item" title=${s.title} aria-current=${p === 'talk' && talk.value?.id === s.id ? 'page' : undefined} onClick=${() => { menu.value = false; open(s.id); }}><span>${s.title}</span>${busy.value && talk.value?.id === s.id ? html`<i class="live"><span class="sr">, working</span></i>` : html`<span class="winds" aria-hidden="true">${s.families.map((f) => html`<i class="wind" data-f=${f}></i>`)}</span>`}</button></li>`)}</ul>` : null))}</nav>
    <section class="mine" aria-labelledby="mine"><h2 id="mine">Your models</h2><ul>${families.map((f) => {
      const on = mine(f), jobs = e?.team.filter((t) => t.family === f) || [], main = jobs[0]?.model || e?.rankings.models.find((m) => m.family === f)?.name || '', want = p === 'home' ? r.who.filter((w) => w.family === f) : [];
      return html`<li data-f=${f} data-off=${on.length ? undefined : ''} data-want=${want.length ? '' : undefined}><button type="button" class="item" onClick=${() => go('models')}><i class="wind"></i><b>${names[f]}</b><small>${on.length ? (want.length ? want.map((w) => JOBS[w.job].short).join(', ') : main.replace(/^(Claude|Gemini|Grok|GPT)[ -]/, '')) : html`Connect<span class="sr">, not connected yet</span>`}</small></button></li>`; })}</ul>
      <button type="button" class="item" aria-current=${p === 'models' ? 'page' : undefined} onClick=${() => go('models')}><${Icon} name="models" />Models and settings</button></section></aside>`;
}
export const Logo = () => html`<svg class="logo" viewBox="92 40 328 432" aria-hidden="true"><g fill="none" stroke-width="29" stroke-linecap="round"><path d="M384 55.5H256A123.5 123.5 0 0 0 256 302.5A30.5 30.5 0 0 1 256 363.5H118" stroke="var(--claude)" /><path d="M348 86.5H256A92.5 92.5 0 0 0 256 271.5A61.5 61.5 0 0 1 256 394.5H154" stroke="var(--gpt)" /><path d="M404 117.5H256A61.5 61.5 0 0 0 256 240.5A92.5 92.5 0 0 1 256 425.5H108" stroke="var(--gemini)" /><path d="M362 148.5H256A30.5 30.5 0 0 0 256 209.5A123.5 123.5 0 0 1 256 456.5H142" stroke="var(--grok)" /></g></svg>`;
