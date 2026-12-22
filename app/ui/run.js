// One conversation: what was asked, the models at work, and the finished result.
import { html, useEffect, useLayoutEffect, useRef, useState, useMemo } from '../vendor/ui.js';
import { Markdown, CodeBlock, CopyButton } from './markdown.js';
import { talk, client, act, tell, fail, open, page, send, settings, names, engine } from './store.js';
import { JOBS, CONNECTIONS } from '../engine/catalog.js';
import { isOver, sayTime, seconds, sayRun } from '../engine/runstate.js';
import { zip, readFiles, isText, isPicture, langOf, selfContained, toBase64, mimeOf, utf8 } from '../engine/files.js';
import { sketch } from '../engine/plan.js';
import { feel } from './field.js';
import { speak, hush, say } from './say.js';

const texts = new Map();
async function readText(s, path) { const k = `${s.id}/${path}/${s.files[path]?.at}`; if (!texts.has(k)) texts.set(k, client.bytes(s, path).then((b) => new TextDecoder().decode(b))); return texts.get(k); }
export function saveBlob(blob, name) { if (client.save) return client.save(blob, name); const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 20000); return Promise.resolve(); }
const saveOne = async (s, path) => { try { await saveBlob(new Blob([await client.bytes(s, path)], { type: s.files[path].mime }), path.split('/').pop()); say(`Saved ${path}.`); } catch (e) { fail(e); } };

/* ---------- The request, with each model's words underlined in its colour ---------- */
function spans(run) {
  const work = run.parts.filter((p) => p.role === 'work'), text = run.prompt; if (!work.length) return [{ t: text }];
  if (work.length === 1) return [{ t: text, p: work[0] }];
  const low = text.toLowerCase(), hits = [];
  for (const p of work) { const q = p.quote.toLowerCase().trim(); const at = q.length > 2 ? low.indexOf(q) : -1; if (at >= 0 && !hits.some((h) => at < h.b && at + q.length > h.a)) hits.push({ a: at, b: at + q.length, p }); }
  if (hits.length < work.length / 2) { hits.length = 0; for (const s of sketch(text).segments) { const p = work.find((x) => x.job === s.job); if (p) hits.push({ a: s.start, b: s.end, p }); } }
  hits.sort((x, y) => x.a - y.a); const out = []; let at = 0; for (const h of hits) { if (h.a > at) out.push({ t: text.slice(at, h.a) }); out.push({ t: text.slice(h.a, h.b), p: h.p }); at = h.b; } if (at < text.length) out.push({ t: text.slice(at) }); return out;
}

export function Talk() {
  const t = talk.value; const end = useRef(null), count = t?.runs.length || 0;
  useEffect(() => { if (count > 1) end.current?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); }, [count]);
  if (!t) return html`<div class="wait"><p>Getting ready.</p></div>`;
  return html`${t.runs.map((b, i) => html`<div key=${b.run.id} ref=${i === count - 1 ? end : null}><${Run} b=${b} t=${t} last=${i === count - 1} /></div>`)}`;
}

function Run({ b, t, last }) {
  b.v.value; const run = b.run, over = isOver(run), work = run.parts.filter((p) => p.role === 'work'), alone = work.length === 1;
  const lengths = useRef({}); for (const p of run.parts) { const was = lengths.current[p.id] || 0; if (p.text.length > was) feel(p.id, p.text.length - was); lengths.current[p.id] = p.text.length; }
  const [all, setAll] = useState(false), root = useRef(null), was = useRef(over); const long = run.prompt.length > 420;
  useLayoutEffect(() => { if (over && !was.current) { const s = root.current.closest('.scroller'); if (!s.dataset.mine) root.current.scrollIntoView({ block: 'start' }); } was.current = over; }, [over]);
  // The finished page, or the pictures, get their own place next to the words.
  const shown = over && run.status !== 'failed' ? run.result.files.filter((f) => t.files[f]) : [], first = shown.find((f) => /\.html?$/i.test(f)), stage = first ? [first] : shown.filter((f) => /^image\//.test(t.files[f].mime));
  return html`<article class="run" ref=${root} data-stage=${stage.length ? '' : undefined} data-live=${!over && !alone && work.length ? '' : undefined} aria-labelledby=${`q-${run.id}`} data-last=${last ? '' : undefined}><div class="words">
    <header><h2 id=${`q-${run.id}`} class=${`asked ${long && !all ? 'cut' : ''} ${run.prompt.length > 160 ? 'long' : ''}`}>${spans(run).map((x) => (x.p ? html`<span class="seg" data-f=${x.p.family}>${x.t}</span>` : x.t))}</h2>
      ${long ? html`<button type="button" class="quiet" aria-expanded=${all} onClick=${() => setAll(!all)}>${all ? 'Show less' : 'Show all of it'}</button>` : null}
      ${run.attachments.length ? html`<ul class="clips" aria-label="Attached">${run.attachments.map((f) => html`<li><${Thumb} t=${t} path=${f} /><span>${f}</span></li>`)}</ul>` : null}
      ${run.sample ? html`<p class="sample">This is a sample. The answers were written in advance, no model was asked, and it runs faster than real models do.</p>` : null}
    </header>
    ${run.status === 'planning' ? html`<p class="why">Working out who should do what.</p>` : null}
    ${!over && !alone && work.length ? html`<${Voices} run=${run} t=${t} />` : null}
    ${run.status !== 'planning' ? html`<${Result} run=${run} t=${t} alone=${alone} over=${over} stage=${stage} />` : null}
    ${over ? html`<${Credits} run=${run} t=${t} />` : null}</div>
    ${stage.length ? html`<section class="show-off" aria-label=${first ? 'The finished page' : stage.length > 1 ? 'The finished pictures' : 'The finished picture'}>${stage.map((f) => html`<${FileView} key=${f} t=${t} path=${f} />`)}</section>` : null}
  </article>`;
}
function Thumb({ t, path }) { const [u, setU] = useState(null); useEffect(() => { if (/^image\//.test(t.files[path]?.mime || '')) client.fileUrl(t, path).then(setU); }, [path]); return u ? html`<img src=${u} alt="" />` : html`<span class="doc" aria-hidden="true"></span>`; }

/* ---------- While they work: every model side by side ---------- */
const and = (l) => (l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} and ${l.at(-1)}`);
const peek = (p) => { const x = p.text.replace(/^```.*$\n?/gm, ''); return p.status === 'done' ? x.trimStart().slice(0, 1800) : x.slice(-1800); };
function Voices({ run, t }) {
  const box = useRef(null), live = run.parts.filter((p) => p.status === 'running').map((p) => p.id).join();
  // When the work moves on to a part that is out of sight, bring it in. If you scrolled somewhere yourself, stay there.
  useEffect(() => { const s = box.current?.closest('.scroller'); if (!s || !live) return; const f = s.getBoundingClientRect(), on = [...box.current.querySelectorAll('[data-s="running"]')]; const seen = on.some((n) => { const r = n.getBoundingClientRect(); return r.top < f.bottom - 90 && r.bottom > f.top + 40; }); if (!seen && on[0] && !s.dataset.mine) on[0].scrollIntoView({ block: 'end', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); }, [live]);
  const work = run.parts.filter((p) => p.role === 'work'), no = (id) => work.findIndex((p) => p.id === id) + 1;
  return html`<section class="voices" ref=${box} aria-label="Models at work" data-n=${work.length}>${work.map((p, i) => html`<section class="voice" key=${p.id} data-f=${p.family} data-s=${p.status} aria-labelledby=${`v-${run.id}-${p.id}`}>
    <h3 id=${`v-${run.id}-${p.id}`}><i class="no">${i + 1}</i><span><strong>${p.title}</strong><small>${p.modelName}</small></span></h3>
    <div class="body">${p.status === 'waiting' ? html`<p class="hint">Starts when ${and(p.needs.map(no).filter(Boolean))} ${p.needs.length > 1 ? 'are' : 'is'} done.</p>`
      : p.status === 'failed' ? html`<p class="hint">${p.error}</p>`
      : JOBS[p.job].kind === 'image' ? (p.files.length ? html`<${Thumb} t=${t} path=${p.files[0]} />` : html`<div class="easel" aria-hidden="true"><span></span><span></span><span></span><span></span></div><p class="hint">Making the picture.</p>`)
      : p.status === 'done' && /^(code|web)$/.test(p.job) ? html`<div class="tail" data-long=${p.text.length > 420 ? '' : undefined}><div><${Markdown} text=${readFiles(p.text, { nameLoose: true }).text} />${p.files.length ? html`<p class="hint">Made ${and(p.files)}</p>` : null}</div></div>`
      : p.text ? html`<div class="tail" data-code=${/^(code|web)$/.test(p.job) ? '' : undefined} data-long=${p.text.length > 420 ? '' : undefined}><div>${/^(code|web)$/.test(p.job) || p.text.length > 6000 ? peek(p) : html`<${Markdown} text=${p.text} keyed=${p.id} />`}</div></div>` : html`<p class="hint">Thinking.</p>`}</div>
    ${p.notes.length ? html`<p class="hint note">${p.notes.at(-1)}</p>` : null}
  </section>`)}</section>`;
}

/* ---------- The result ---------- */
function Result({ run, t, alone, over, stage }) {
  const join = run.parts.find((p) => p.role === 'join'), one = run.parts.find((p) => p.role === 'work');
  const text = over ? run.result.text : join?.text || (alone ? one.text : '');
  const [reading, setReading] = useState(false); useEffect(() => () => hush(), []);
  if (!text && !over) return alone ? html`<section class="result" aria-label="Result"><p class="why">${JOBS[one.job].kind === 'image' ? `${one.modelName} is making the picture.` : `${one.modelName} is thinking.`}</p>${JOBS[one.job].kind === 'image' ? html`<div class="easel wide" aria-hidden="true"><span></span><span></span><span></span><span></span></div>` : null}</section>` : null;
  if (run.status === 'failed') return html`<section class="result trouble" tabindex="-1" data-result><h3>It did not work</h3><p>${run.error}</p><p class="row"><button type="button" class="solid" onClick=${() => again(run)}>Try again</button><button type="button" class="line" onClick=${() => { page.value = 'models'; }}>Open Models</button></p></section>`;
  const files = run.result.files.filter((f) => t.files[f]), hasPage = files.some((f) => /\.html?$/i.test(f));
  const listen = () => { if (reading) { hush(); setReading(false); return; } setReading(speak(text, () => setReading(false))); };
  const saveAll = async () => { try { const list = await Promise.all(files.map(async (path) => ({ path, bytes: await client.bytes(t, path) }))); const words = text.replace(/\{\{file:([^}]+)\}\}/g, '($1)').trim(); if (words) list.push({ path: 'answer.md', bytes: utf8(words) }); await saveBlob(new Blob([zip(list)], { type: 'application/zip' }), `${t.title.replace(/[^\p{L}\p{N} _-]+/gu, '').trim().slice(0, 40) || 'strum'}.zip`); say('Saved everything as one zip file.'); } catch (e) { fail(e); } };
  return html`<section class="result" tabindex="-1" data-result aria-labelledby=${`r-${run.id}`}>
    <h3 id=${`r-${run.id}`} class="sr">${over ? `Result. ${sayRun(run)}` : 'Result so far'}</h3>
    <${Markdown} text=${text} keyed=${run.id} file=${(f) => (t.files[f] && !stage.includes(f) ? html`<${FileView} key=${f} t=${t} path=${f} folded=${hasPage && isText(f) && !/\.html?$/i.test(f)} />` : null)} />
    ${run.status === 'stopped' ? html`<p class="why">You stopped this one. <button type="button" class="line" onClick=${() => again(run)}>Run it again</button></p>` : null}
    ${over && text ? html`<div class="row acts"><${CopyButton} text=${() => text.replace(/\{\{file:([^}]+)\}\}/g, '[$1]')} what="answer" />${files.length && client.canSave !== false ? html`<button type="button" class="quiet" onClick=${saveAll}>${files.length > 1 ? 'Save everything' : 'Save'}</button>` : null}${files.length && client.canOpenFolder && !run.sample ? html`<button type="button" class="quiet" onClick=${() => act(client.openFolder(t.id), (r) => `Opened ${r.dir}`)}>Open folder</button>` : null}${'speechSynthesis' in window ? html`<button type="button" class="quiet" aria-pressed=${reading} onClick=${listen}>${reading ? 'Stop reading' : 'Read aloud'}</button>` : null}</div>` : null}
  </section>`;
}
const again = (run) => send({ prompt: run.prompt, attachments: [], mode: run.mode, priority: run.priority }).catch(() => {});

/* ---------- One file ---------- */
function Save({ t, path }) { return client.canSave === false ? null : html`<button type="button" class="quiet" aria-label=${`Save ${path}`} onClick=${() => saveOne(t, path)}>Save</button>`; }
function FileView({ t, path, folded }) {
  const f = t.files[path]; if (!f) return null;
  if (/\.html?$/i.test(path)) return html`<${PageView} t=${t} path=${path} />`;
  if (/^image\//.test(f.mime)) return html`<${PictureView} t=${t} path=${path} f=${f} />`;
  if (isText(path)) return html`<${TextView} t=${t} path=${path} f=${f} folded=${folded} />`;
  return html`<p><button type="button" class="line" onClick=${() => saveOne(t, path)}>Save ${path}</button></p>`;
}
function PictureView({ t, path, f }) {
  const [u, setU] = useState(null); useEffect(() => { let on = true; client.fileUrl(t, path).then((x) => on && setU(x)); return () => { on = false; }; }, [path, f.at]);
  return html`<figure class="picture">${u ? html`<img src=${u} alt=${f.alt || path} />` : null}<figcaption>${f.described ? html`<p><strong>In words:</strong> ${f.alt}</p>` : null}<p class="row"><span>${path}${f.by ? `, by ${f.by}` : ''}</span><span class="grow"></span><${Save} t=${t} path=${path} /></p></figcaption></figure>`;
}
function TextView({ t, path, f, folded }) {
  const [code, setCode] = useState(null), [openIt, setOpen] = useState(!folded), [full, setFull] = useState(false); useEffect(() => { let on = true; readText(t, path).then((x) => on && setCode(x)); return () => { on = false; }; }, [path, f.at]);
  if (code === null) return null; const lines = code.trimEnd().split('\n'); const short = !full && lines.length > 34;
  const save = html`<${Save} t=${t} path=${path} />`;
  if (!openIt) return html`<p class="folded"><button type="button" class="line" aria-expanded="false" onClick=${() => setOpen(true)}>Show ${path}</button><span>${lines.length} ${lines.length === 1 ? "line" : "lines"}${f.by ? `, by ${f.by}` : ''}</span></p>`;
  return html`<div class="file"><${CodeBlock} name=${path} lang=${langOf(path)} code=${short ? lines.slice(0, 30).join('\n') : code.trimEnd()} actions=${save} />${short ? html`<button type="button" class="line" onClick=${() => setFull(true)}>Show all ${lines.length} lines</button>` : null}</div>`;
}
function PageView({ t, path }) {
  const [frame, setFrame] = useState(null), [tab, setTab] = useState('page'), box = useRef(null); const stamp = Math.max(0, ...Object.values(t.files).map((f) => f.at || 0));
  useEffect(() => { let on = true; (async () => {
    if (client.preview) { const p = await client.preview(t, path); if (p) { on && setFrame(p); return; } }
    const names = Object.keys(t.files), got = {}; const page = await readText(t, path);
    for (const n of names) if (page.includes(n) || /\.(css|m?js)$/i.test(n)) got[n] = isPicture(n) || !isText(n) ? { dataUrl: `data:${t.files[n].mime || mimeOf(n)};base64,${toBase64(await client.bytes(t, n))}` } : { text: await readText(t, n) };
    on && setFrame({ srcdoc: selfContained(page, Object.keys(got), (n) => got[n]) });
  })().catch(fail); return () => { on = false; }; }, [path, stamp, t.preview]);
  const big = () => { box.current.requestFullscreen?.().catch(() => {}); };
  return html`<figure class="page" ref=${box}><figcaption class="row"><span>${path}${t.files[path].by ? `, by ${t.files[path].by}` : ''}</span><span class="grow"></span>
      <button type="button" class="quiet" aria-pressed=${tab === 'page'} onClick=${() => setTab('page')}>Page</button><button type="button" class="quiet" aria-pressed=${tab === 'code'} onClick=${() => setTab('code')}>Code</button><button type="button" class="quiet" onClick=${big}>Full screen</button><${Save} t=${t} path=${path} /></figcaption>
    ${tab === 'page' ? (frame ? html`<iframe title=${`The finished page, ${path}`} sandbox="allow-scripts allow-forms allow-modals allow-popups allow-pointer-lock" ...${frame}></iframe>` : html`<div class="hold"></div>`) : html`<${TextView} t=${t} path=${path} f=${t.files[path]} />`}
  </figure>`;
}

/* ---------- Who did what ---------- */
function Credits({ run, t }) {
  if (!run.parts.length) return null; const work = run.parts.filter((p) => p.role === 'work');
  const paid = run.parts.filter((p) => p.paidBy === 'key'), known = paid.filter((p) => p.cost != null), sum = known.reduce((a, p) => a + p.cost, 0), plan = run.parts.some((p) => p.paidBy === 'plan');
  const money = [known.length ? `about $${sum < 0.01 ? sum.toFixed(4) : sum.toFixed(2)} on your keys` : '', paid.length > known.length ? 'some cost not reported' : '', plan ? 'the rest is on your plans' : ''].filter(Boolean);
  if (plan && !paid.length) money.splice(0, 9, 'no extra cost, it used your plans');
  return html`<section class="credits" aria-labelledby=${`c-${run.id}`}><h3 id=${`c-${run.id}`}>Who did what</h3><p class="why">${run.plan?.why} ${run.endedAt ? `It took ${sayTime(seconds(run.startedAt, run.endedAt))}` : ''}${!run.sample && money.length ? `, ${money.join(', ')}` : ''}.</p>
    <ol>${run.parts.map((p) => html`<${Credit} key=${p.id} p=${p} no=${p.role === 'join' ? '=' : p.role === 'check' ? '?' : work.indexOf(p) + 1} run=${run} t=${t} />`)}</ol></section>`;
}
function Credit({ p, no, run, t }) {
  const [openIt, setOpen] = useState(false), [list, setList] = useState(null), [pick, setPick] = useState('');
  const show = async () => { setOpen(!openIt); if (!openIt && !list && p.role === 'work' && !run.sample) { const l = await client.others(p.job).catch(() => []); setList(l); setPick((l.find((x) => x.id !== p.model) || l[0])?.id || ''); } };
  const c = CONNECTIONS[p.via], how = c ? (c.pays === 'plan' ? `through ${c.plan}` : `through your ${c.name}`) : '';
  const state = { done: `${sayTime(seconds(p.startedAt, p.endedAt))}`, failed: 'did not work', stopped: 'stopped', waiting: 'did not start' }[p.status] || p.status;
  return html`<li data-f=${p.family} data-s=${p.status}><i class="no" aria-hidden="true">${no}</i><div><p><strong>${p.title}</strong> <span>${p.modelName}${run.sample ? '' : ` ${how}`}, ${state}</span></p>
    ${p.notes.map((n) => html`<p class="note">${n}</p>`)}${p.error ? html`<p class="note">${p.error}</p>` : null}
    ${openIt ? html`<div class="more">${p.ask && run.plan && !run.plan.solo ? html`<p><strong>It was asked:</strong> ${p.ask}</p>` : null}
      ${p.sources.length || p.found.length ? html`<p><strong>${p.sources.length ? 'Sources' : 'Pages it looked at'}:</strong></p><ul>${(p.sources.length ? p.sources : p.found.slice(0, 8)).map((s) => html`<li><a href=${s.url} target="_blank" rel="noopener noreferrer">${s.title || s.url}</a></li>`)}</ul>` : null}
      ${p.text ? html`<div class="raw" tabindex="0" role="region" aria-label=${`Everything ${p.modelName} wrote`}><${Markdown} text=${p.text} /></div>` : null}
      ${list?.length ? html`<form class="row" onSubmit=${(e) => { e.preventDefault(); act(client.redo({ sessionId: t.id, runId: run.id, partId: p.id, model: pick })); }}><label>Do this part again with <select value=${pick} onChange=${(e) => setPick(e.currentTarget.value)}>${list.map((m) => html`<option value=${m.id}>${m.name}</option>`)}</select></label><button class="solid">Do it again</button></form>` : null}</div>` : null}
    </div><button type="button" class="quiet" aria-expanded=${openIt} aria-label=${`${openIt ? 'Hide' : 'Show'} details: ${p.title}`} onClick=${show}>${openIt ? 'Hide' : 'Details'}</button></li>`;
}
export { open, tell, settings, names, engine, useMemo };
