// Models (what is connected, who is best today, preferences), Library (old conversations), and the quick search.
import { html, useEffect, useMemo, useRef, useState } from '../vendor/ui.js';
import { engine, settings, change, client, act, tell, fail, open, fresh, page, names, families, ready } from './store.js';
import { CONNECTIONS, JOBS } from '../engine/catalog.js';
import { choices } from '../engine/router.js';
import { CopyButton } from './markdown.js';
import { say } from './say.js';

const day = (t) => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
const when = (t) => { const d = (Date.now() - t) / 60000; if (d < 1) return 'just now'; if (d < 60) return `${Math.round(d)} min ago`; if (d < 24 * 60 && new Date(t).getDate() === new Date().getDate()) return `today, ${new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`; if (d < 48 * 60) return 'yesterday'; return day(t); };

/* ---------- A switch ---------- */
export function Switch({ on, onChange, label, children }) {
  return html`<label class="switch"><input type="checkbox" role="switch" checked=${on} onChange=${(e) => onChange(e.currentTarget.checked)} aria-label=${label} /><span class="track" aria-hidden="true"><i></i></span>${children ? html`<span>${children}</span>` : null}</label>`;
}

/* ---------- Models ---------- */
export function Models() {
  const e = engine.value, s = settings.value, set = change; const waiting = useRef(new Set());
  // Coming back from the sign-in window: look again by itself.
  useEffect(() => { const f = () => { for (const id of waiting.current) client.check(id).then((st) => { if (st === 'ready') { waiting.current.delete(id); tell(`${CONNECTIONS[id].name} is ready.`); } }).catch(() => {}); }; addEventListener('focus', f); return () => removeEventListener('focus', f); }, []);
  if (!e) return null;
  return html`<div class="sheet"><h1 tabindex="-1" data-start>Models and settings</h1>
    <p class="lead">${ready.value.length ? 'Strum gives each part of your request to the model that is best at it today, out of the ones you have connected.' : 'Connect at least one model to start. A plan you already pay for costs nothing extra.'}</p>
    ${client.limits ? html`<p class="boxed">${client.limits}</p>` : null}
    <div class="families">${families.map((id) => html`<section class="family" data-f=${id} aria-labelledby=${`f-${id}`}><h2 id=${`f-${id}`}><i class="wind" aria-hidden="true"></i>${names[id]}</h2>
      ${e.connections.filter((c) => CONNECTIONS[c.id].family === id).map((c) => html`<${Connection} key=${c.id} c=${c} waiting=${waiting} />`)}</section>`)}</div>
    <section class="family all" aria-labelledby="f-all"><h2 id="f-all"><i class="wind" aria-hidden="true"></i>One key for all of them</h2>${e.connections.filter((c) => CONNECTIONS[c.id].family === '*').map((c) => html`<${Connection} key=${c.id} c=${c} waiting=${waiting} />`)}</section>
    <${Best} e=${e} s=${s} />
    <section class="prefs" aria-labelledby="prefs"><h2 id="prefs">Preferences</h2>
      <p><label>When I have both a plan and a key, use <select value=${s.prefer} onChange=${(ev) => set({ prefer: ev.currentTarget.value })}><option value="plan">my plan first</option><option value="key">my key first</option></select></label></p>
      <p><label>Look <select value=${LOOKS.some((l) => l.id === s.look) ? s.look : 'dark'} onChange=${(ev) => set({ look: ev.currentTarget.value })}>${LOOKS.map((l) => html`<option value=${l.id}>${l.name}</option>`)}</select></label></p>
      <${Switch} on=${s.check} onChange=${(v) => set({ check: v })}>A second model checks the result before I see it. Slower, and it uses a little more.<//>
      <${Switch} on=${s.describe} onChange=${(v) => set({ describe: v })}>Describe every new picture in words.<//>
      <${Switch} on=${s.speak} onChange=${(v) => set({ speak: v })}>Say out loud what is happening.<//>
      <${Switch} on=${s.sound} onChange=${(v) => set({ sound: v })}>Play a note when a model starts and finishes.<//>
      ${client.canOpenFolder ? html`<${Folder} e=${e} s=${s} />` : null}
    </section></div>`;
}
function Folder({ e, s }) {
  const [v, setV] = useState(s.saveTo || ''); useEffect(() => setV(s.saveTo || ''), [s.saveTo]);
  return html`<form class="row" onSubmit=${(ev) => { ev.preventDefault(); act(client.settings({ saveTo: v.trim() }), 'Saved.'); }}><label class="grow">Save finished files in <input type="text" value=${v} placeholder=${e.folder} spellcheck="false" onInput=${(ev) => setV(ev.currentTarget.value)} /></label>${v.trim() !== (s.saveTo || '') ? html`<button class="solid">Save</button>` : null}</form>`;
}

const STATE = { ready: 'Ready', off: 'Turned off', missing: 'Not set up', checking: 'Checking', signin: 'Not signed in', problem: 'Needs attention' };
function Connection({ c, waiting }) {
  const about = CONNECTIONS[c.id], plan = about.pays === 'plan', s = settings.value; const [key, setKey] = useState(''), [asked, setAsked] = useState(null);
  const demo = client.kind === 'preview'; const title = plan ? about.plan[0].toUpperCase() + about.plan.slice(1) : about.name; const on = c.status === 'ready' || c.status === 'off';
  const how = plan ? `through ${about.name}${about.beta ? ', new and lightly tested' : ''}` : 'you pay for what you use';
  const detail = c.status === 'ready' || c.status === 'off' ? (plan || demo ? c.detail : `${c.source === 'env' ? 'Found on this computer' : 'Saved'}, ends in ${c.hint}`) : c.status === 'problem' ? c.detail : '';
  const step = c.status === 'signin' ? 'login' : 'install', cmd = plan ? (typeof about[step] === 'object' ? about[step].win32 : about[step]) : '';
  const start = () => { waiting.current.add(c.id); setAsked(step); act(client.setup(c.id, step), step === 'login' ? 'A window has opened. Sign in there, then come back.' : 'A window has opened and is installing it. Come back when it is done.'); };
  const save = (ev) => { ev.preventDefault(); if (!key.trim()) return; act(client.setKey(c.id, key.trim()).then((st) => { setKey(''); if (st !== 'ready') throw new Error('That key did not work. See the message next to it.'); return st; }), `${about.name} is ready.`); };
  const again = () => act(client.check(c.id).then((st) => { say(`${title}: ${STATE[st] || st}.`); return st; }));
  return html`<div class="conn" data-status=${c.status} role="group" aria-label=${title}>
    <div class="what"><p><strong>${title}</strong> <span class="how">${how}</span></p><p class="state"><i class="lamp" aria-hidden="true"></i>${STATE[c.status] || c.status}${detail ? html`<span>. ${detail.replace(/\.$/, '')}.</span>` : '.'}</p></div>
    <div class="do">${on ? html`<${Switch} on=${c.status === 'ready'} label=${`Use ${title}`} onChange=${(v) => change({ off: v ? s.off.filter((x) => x !== c.id) : [...s.off, c.id] })} />${!plan && c.source !== 'env' ? html`<button type="button" class="quiet" aria-label=${`Remove ${about.name}`} onClick=${() => act(client.setKey(c.id, ''), `${about.name} removed from this computer.`)}>Remove</button>` : null}`
      : plan && c.status !== 'checking' && !demo ? html`${client.setup ? html`<button type="button" class=${c.status === 'signin' ? 'solid' : 'line'} onClick=${start}>${step === 'login' ? 'Sign in' : 'Install'}</button>` : null}<button type="button" class="quiet" aria-label=${`Check ${title} again`} onClick=${again}>Check again</button>` : null}</div>
    ${plan && !demo && (c.status === 'missing' || c.status === 'signin') && (asked || !client.setup) ? html`<p class="cmd">${step === 'login' ? 'Or sign in yourself:' : 'Or run this yourself:'} <code>${cmd}</code> <${CopyButton} text=${cmd} what="command" /></p>` : null}
    ${!plan && !on && !demo && c.status !== 'checking' ? html`<form class="row key" onSubmit=${save}><label class="grow"><span class="sr">${about.name}</span><input type="password" autocomplete="off" spellcheck="false" placeholder="Paste a key" value=${key} onInput=${(ev) => setKey(ev.currentTarget.value)} /></label>${key.trim() ? html`<button class="solid">Save</button>` : null}<a href=${about.page} target="_blank" rel="noopener noreferrer">Get a key<span class="sr"> for ${about.name}</span></a></form>` : null}
  </div>`;
}

function Best({ e, s }) {
  const [busy, setBusy] = useState(false), [aa, setAa] = useState(''); const model = useMemo(() => new Map(e.rankings.models.map((m) => [m.id, m])), [e.rankings]);
  const check = async () => { setBusy(true); try { const r = await client.refreshRankings(); tell(r.added?.length ? `Up to date. New: ${r.added.join(', ')}.` : 'Up to date.'); } catch (x) { fail(x); } setBusy(false); };
  return html`<section class="best" aria-labelledby="best"><h2 id="best">Best at each job today</h2>
    <p class="row"><span>${e.rankings.live ? `Scores from ${when(Date.parse(e.rankings.checked))}.` : `Scores from ${day(Date.parse(e.rankings.checked))}.`}</span>${client.refreshRankings ? html`<button type="button" class="line" disabled=${busy} onClick=${check}>${busy ? 'Checking' : 'Check now'}</button><${Switch} on=${s.autoRank} onChange=${(v) => change({ autoRank: v })}>Check every day by itself<//>` : null}</p>
    <div class="scroll" tabindex="0" role="region" aria-label="Best at each job"><table><thead><tr><th scope="col">Job</th><th scope="col">Best today</th><th scope="col">Who does it for you</th></tr></thead><tbody>${Object.values(JOBS).map((j) => {
      const row = e.rankings.jobs[j.id], top = row.order[0], m = model.get(top.id); const seen = new Set();
      const mine = choices(j.id, { rankings: e.rankings, connections: e.connections, settings: { ...s, pins: {} }, priority: 'best', fallback: false }).filter((c) => !seen.has(c.model.id) && seen.add(c.model.id));
      return html`<tr><th scope="row">${j.name}<small>${j.about}</small></th>
        <td data-f=${m?.family}><strong class="tint">${m?.name || top.id}</strong><small>${top.score != null ? `${top.score}${row.unit.startsWith('%') ? '' : ' '}${row.unit}. ` : ''}<a href=${row.source.url} target="_blank" rel="noopener noreferrer">${row.source.name}</a></small></td>
        <td>${mine.length ? html`<select aria-label=${`Who does ${j.name.toLowerCase()}`} value=${s.pins[j.id] && mine.some((c) => c.model.id === s.pins[j.id]) ? s.pins[j.id] : ''} onChange=${(ev) => { const pins = { ...s.pins }; if (ev.currentTarget.value) pins[j.id] = ev.currentTarget.value; else delete pins[j.id]; change({ pins }); }}><option value="">The best I have: ${mine[0].model.name}</option>${mine.map((c) => html`<option value=${c.model.id}>Always ${c.model.name}</option>`)}</select>` : html`<span class="soft">${ready.value.length ? 'None of your models can do this' : 'Nothing connected yet'}</span>`}</td></tr>`; })}</tbody></table></div>
    ${client.refreshRankings ? html`<details><summary>Live picture scores</summary><p>The scores for pictures come from Artificial Analysis. A free key from them keeps those up to date too. Without it, Strum uses the last scores it knows.</p>
      ${e.aaKey ? html`<p class="row"><span>A key is saved.</span><button type="button" class="quiet" onClick=${() => act(client.setKey('artificialanalysis', ''), 'Key removed.')}>Remove</button></p>` : html`<form class="row" onSubmit=${(ev) => { ev.preventDefault(); if (aa.trim()) act(client.setKey('artificialanalysis', aa.trim()).then(() => setAa('')), 'Saved.'); }}><label class="grow"><span class="sr">Artificial Analysis key</span><input type="password" autocomplete="off" placeholder="Paste a free key" value=${aa} onInput=${(ev) => setAa(ev.currentTarget.value)} /></label>${aa.trim() ? html`<button class="solid">Save</button>` : null}<a href="https://artificialanalysis.ai/" target="_blank" rel="noopener noreferrer">Get one</a></form>`}</details>` : null}
  </section>`;
}

/* ---------- Library ---------- */
export function Library() {
  const e = engine.value; const [q, setQ] = useState(''), [edit, setEdit] = useState(null), [name, setName] = useState(''), ask = useRef(null), [gone, setGone] = useState(null);
  const words = q.toLowerCase().split(/\s+/).filter(Boolean); const list = (e?.sessions || []).filter((s) => words.every((w) => s.title.toLowerCase().includes(w)));
  const drop = (s) => { setGone(s); ask.current.showModal(); };
  return html`<div class="sheet"><h1 tabindex="-1" data-start>Library</h1>
    ${e?.sessions.length ? html`<label class="find"><span class="sr">Search your library</span><input type="search" placeholder="Search" value=${q} onInput=${(ev) => setQ(ev.currentTarget.value)} /></label><p class="sr" role="status">${q ? `${list.length} found` : ''}</p>` : html`<p class="lead">Everything you make is kept here, on this computer. Nothing yet.</p><p class="after"><button type="button" class="solid" onClick=${fresh}>Make something</button></p>`}
    <ul class="shelf">${list.map((s) => html`<li key=${s.id}>${edit === s.id ? html`<form class="row" onSubmit=${(ev) => { ev.preventDefault(); setEdit(null); act(client.rename(s.id, name), 'Renamed.'); }}><label class="grow"><span class="sr">New name</span><input type="text" value=${name} onInput=${(ev) => setName(ev.currentTarget.value)} ref=${(n) => n && document.activeElement !== n && !n.dataset.seen && ((n.dataset.seen = 1), n.focus())} onKeyDown=${(ev) => ev.key === 'Escape' && setEdit(null)} /></label><button class="solid">Save</button><button type="button" class="quiet" onClick=${() => setEdit(null)}>Cancel</button></form>`
      : html`<button type="button" class="go" onClick=${() => open(s.id)}><span class="winds" aria-hidden="true">${s.families.map((f) => html`<i class="wind" data-f=${f}></i>`)}</span><span><strong>${s.title}</strong><small>${when(s.updatedAt)}${s.files ? `, ${s.files} ${s.files === 1 ? 'file' : 'files'}` : ''}${s.families.length ? `, ${s.families.map((f) => names[f]).join(' and ')}` : ''}</small></span></button><button type="button" class="quiet" aria-label=${`Rename ${s.title}`} onClick=${() => { setName(s.title); setEdit(s.id); }}>Rename</button><button type="button" class="quiet" aria-label=${`Delete ${s.title}`} onClick=${() => drop(s)}>Delete</button>`}</li>`)}</ul>
    ${words.length && !list.length ? html`<p>Nothing matches “${q}”.</p>` : null}
    <dialog ref=${ask} aria-labelledby="del"><h2 id="del">Delete this?</h2><p>“${gone?.title}” and its files will be removed from Strum. Copies that were already saved in your folder stay there.</p><form method="dialog" class="row"><button class="line" value="no">Keep it</button><button class="solid" value="yes" onClick=${() => act(client.remove(gone.id), 'Deleted.')}>Delete</button></form></dialog>
  </div>`;
}

/* ---------- Go to anything: Ctrl+K ---------- */
export function GoTo() {
  const box = useRef(null), field = useRef(null), [q, setQ] = useState(''), [at, setAt] = useState(0); const e = engine.value, s = settings.value;
  useEffect(() => { const k = (ev) => { if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && !ev.altKey && ev.key.toLowerCase() === 'k') { ev.preventDefault(); if (box.current.open) box.current.close(); else { setQ(''); setAt(0); box.current.showModal(); field.current.focus(); } } }; const g = () => k({ ctrlKey: true, key: 'k', preventDefault() {} }); addEventListener('keydown', k); addEventListener('goto', g); return () => { removeEventListener('keydown', k); removeEventListener('goto', g); }; }, []);
  const all = [
    { t: 'Start something new', go: fresh }, { t: 'Models', go: () => { page.value = 'models'; } }, { t: 'Library', go: () => { page.value = 'library'; } },
    { t: s.sound ? 'Turn sound off' : 'Turn sound on', go: () => change({ sound: !s.sound }) }, { t: s.speak ? 'Stop saying updates out loud' : 'Say updates out loud', go: () => change({ speak: !s.speak }) },
    ...LOOKS.filter((l) => l.id !== (LOOKS.some((x) => x.id === s.look) ? s.look : 'dark')).map((l) => ({ t: `Look: ${l.name}`, go: () => change({ look: l.id }) })),
    ...(e?.sessions || []).map((x) => ({ t: x.title, sub: when(x.updatedAt), go: () => open(x.id) })),
  ];
  const words = q.toLowerCase().split(/\s+/).filter(Boolean); const list = all.filter((x) => words.every((w) => x.t.toLowerCase().includes(w))).slice(0, 9); const i = Math.min(at, list.length - 1);
  const go = (x) => { box.current.close(); x?.go(); };
  const key = (ev) => { if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') { ev.preventDefault(); setAt((i + (ev.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length); } else if (ev.key === 'Enter') { ev.preventDefault(); go(list[i]); } };
  return html`<dialog ref=${box} class="goto" aria-label="Go to" onClick=${(ev) => ev.target === box.current && box.current.close()}>
    <input ref=${field} type="text" role="combobox" aria-expanded="true" aria-controls="goto-list" aria-activedescendant=${list.length ? `goto-${i}` : undefined} aria-label="Go to" placeholder="Go to" autocomplete="off" value=${q} onInput=${(ev) => { setQ(ev.currentTarget.value); setAt(0); }} onKeyDown=${key} />
    <ul id="goto-list" role="listbox" aria-label="Places">${list.map((x, n) => html`<li id=${`goto-${n}`} role="option" aria-selected=${n === i} onClick=${() => go(x)} onPointerMove=${() => setAt(n)}><span>${x.t}</span>${x.sub ? html`<small>${x.sub}</small>` : null}</li>`)}</ul>${!list.length ? html`<p>Nothing matches.</p>` : null}</dialog>`;
}
export const LOOKS = [{ id: 'dark', name: 'Dark' }, { id: 'contrast', name: 'High contrast' }];
