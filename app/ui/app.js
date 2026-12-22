// The window: sidebar, light, and whichever page is open.
import { html, render, useEffect, useRef, useState } from '../vendor/ui.js';
import { engine, page, talk, current, busy, notice, lost, settings, change, connect, fresh, client, ready, routeNow, fail, expect } from './store.js';
import { Beam, layout, narrow, unfolded } from './field.js';
import { Side, menu } from './side.js';
import { Icon } from './icons.js';
import { Composer, fillAsk, route, draft } from './composer.js';
import { Talk } from './run.js';
import { Models, Library, GoTo } from './pages.js';
import { mountSay, say } from './say.js';
import { sayRun, isOver } from '../engine/runstate.js';

const TRY = [
  'Build a one page site for a night market. Paint the hero picture and write the menu.',
  'What are people on X saying about electric bikes? Turn it into a 30 second video script.',
  'Compare the three biggest cloud providers for a small app, then draw the decision as a flow chart.',
];

const Menu = () => (narrow.value ? html`<button type="button" class="icon" aria-label="Open the menu" aria-expanded=${menu.value} onClick=${() => { menu.value = true; }}><${Icon} name="menu" /></button>` : null);

function Top() {
  const c = current.value; c?.v.value; const run = c?.run, [, tick] = useState(0), over = run && isOver(run), title = talk.value?.title || 'Getting ready';
  useEffect(() => { delete document.querySelector('.scroller')?.dataset.mine; unfolded.value = false; }, [run?.id]);
  useEffect(() => { if (!run || over) return undefined; const t = setInterval(() => tick((x) => x + 1), 1000); return () => clearInterval(t); }, [run?.id, over]);
  const read = () => { const r = [...document.querySelectorAll('[data-result]')].at(-1); r?.scrollIntoView({ block: 'start' }); r?.focus({ preventScroll: true }); };
  return html`<header class="top"><${Menu} /><h1 title=${title}>${title}</h1><p class="now" data-s=${run?.status}>${run ? sayRun(run) : ''}</p>
    ${over ? html`<button type="button" class="quiet skip" onClick=${read}>Go to the result</button>${run.parts.length ? html`<button type="button" class="quiet" aria-pressed=${unfolded.value} onClick=${() => { unfolded.value = !unfolded.value; }}>Timeline</button>` : null}` : run ? html`<button type="button" class="line" onClick=${stop}><${Icon} name="stop" />Stop<kbd aria-hidden="true">Esc</kbd></button>` : null}</header>`;
}
const stop = () => { const r = current.value?.run; if (r && !isOver(r)) client.stop(r.id)?.catch?.(fail); };

function Home() {
  const L = layout.value, e = engine.value, s = settings.value; const sample = () => client.playSample().catch(fail);
  const show = (r) => { routeNow.value = r; }, back = () => { routeNow.value = route(draft.text, draft.files, e, s, false); };
  return html`<main class="home" style=${{ '--zone': `${Math.round(L.bottom)}px` }}>${narrow.value ? html`<header class="top"><${Menu} /><p class="word">strum</p></header>` : null}<h1 class="sr">Strum. One request, the best model for each part.</h1>
    <div class="desk"><${Composer} onRoute=${(r) => { routeNow.value = r; }} />
      <ul class="examples" aria-label="Examples">${TRY.map((t) => { const r = route(t, [], e, s, false); return html`<li><button type="button" onClick=${() => { fillAsk(t); say('Example filled in.'); }} onPointerEnter=${() => show(r)} onPointerLeave=${back} onFocus=${() => show(r)} onBlur=${back}><span class="winds" aria-hidden="true">${[...new Set(r.who.map((w) => w.family))].map((f) => html`<i class="wind" data-f=${f}></i>`)}</span><span>${t}</span></button></li>`; })}</ul>
      ${client?.playSample ? html`<p class="show"><button type="button" class=${client.limits ? 'solid' : 'quiet'} onClick=${sample}><${Icon} name="play" />Play a sample run</button>${client.limits ? html`<span>This is a preview page. Type to see who would do what, or play the sample. Real runs need the app on your computer.</span>` : null}${e && !ready.value.length ? html`<span>Nothing connected yet? See how it works first.</span>` : null}</p>` : null}</div></main>`;
}

function Notice() {
  const n = notice.value; if (!n && !lost.value) return null; if (lost.value) return html`<aside class="notice bad" aria-label="Message"><p>Strum is not answering. Start it again from its icon, and this window will catch up by itself.</p></aside>`;
  return html`<aside class=${`notice ${n.kind}`} aria-label="Message"><p>${n.text}</p>${n.action ? html`<button type="button" class="solid" onClick=${n.action.go}>${n.action.label}</button>` : null}<button type="button" class="quiet" onClick=${() => { notice.value = null; }}>Close</button></aside>`;
}

function App() {
  const p = page.value, scroll = useRef(null);
  useEffect(() => { document.title = p === 'talk' && talk.value ? `${busy.value ? 'Working: ' : ''}${talk.value.title}` : p === 'home' ? 'Strum' : `${p === 'models' ? 'Models' : 'Library'}, Strum`; });
  useEffect(() => { menu.value = false; if (p === 'home') { routeNow.value = { who: [], segments: [] }; } if (scroll.current) scroll.current.scrollTop = 0; if (p === 'talk' && document.activeElement === document.body) document.getElementById('ask')?.focus({ preventScroll: true }); }, [p]);
  return html`<${Side} /><${Beam} />
    ${p === 'home' ? html`<${Home} />` : p === 'talk' ? html`<main class="panel talk"><${Top} /><div class="scroller" ref=${scroll} onWheel=${(e) => { e.currentTarget.dataset.mine = ''; }} onTouchMove=${(e) => { e.currentTarget.dataset.mine = ''; }}><${Talk} /></div><div class="dock"><${Composer} compact=${true} /></div></main>`
      : html`<main class="panel page">${narrow.value ? html`<header class="top"><${Menu} /><p class="word">strum</p></header>` : null}<div class="scroller" ref=${scroll}>${p === 'models' ? html`<${Models} />` : html`<${Library} />`}</div></main>`}
    <${Notice} /><${GoTo} />`;
}

addEventListener('keydown', (e) => { if (e.key === 'Escape' && !e.defaultPrevented && busy.value && page.value === 'talk' && !document.querySelector('dialog[open]') && !document.fullscreenElement && !menu.value) { e.preventDefault(); stop(); } });
// Typing anywhere goes to the box where you ask.
addEventListener('keydown', (e) => { if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && e.key !== ' ' && (document.activeElement === document.body || !document.activeElement) && !document.querySelector('dialog[open]')) document.getElementById('ask')?.focus(); });

const host = document.documentElement.dataset.host === 'server' ? (await import('../hosts/remote.js')).remoteClient() : await (await import('../hosts/local.js')).localClient();
const { withSample } = await import('../sample/play.js');
mountSay(); connect(withSample(host, { expect }));
render(html`<${App} />`, document.getElementById('app'));
document.getElementById('app').dataset.ready = '';
