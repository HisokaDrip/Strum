// Where you type. The words light up in the colour of the model that will do them, while you type.
import { html, useRef, useState, useEffect, useLayoutEffect, useMemo } from '../vendor/ui.js';
import { sketch } from '../engine/plan.js';
import { choices } from '../engine/router.js';
import { JOBS } from '../engine/catalog.js';
import { toBase64, mimeOf, isText } from '../engine/files.js';
import { engine, settings, change, send, busy, talk, fail, names, ready, page, client, notice } from './store.js';
import { say } from './say.js';
import { Icon } from './icons.js';

const LIMIT = 45 * 1024 * 1024;
export const draft = { text: '', files: [] };

/** Who would do what if this text were sent now. */
export function route(text, files, e, s, hasPicture) {
  const given = { images: files.filter((f) => /^image\//.test(f.mime)).length, files: files.filter((f) => !/^image\//.test(f.mime)).length, code: files.filter((f) => isText(f.name) && !/\.(txt|md|csv)$/i.test(f.name)).length, hasPicture };
  const sk = sketch(text, given); if (!e || !sk.segments.length) return { segments: [], who: [], sk };
  const opts = { rankings: e.rankings, connections: e.connections, settings: s, priority: s.priority };
  const pick = (job) => choices(job, opts)[0] || (JOBS[job].kind === 'image' ? choices('code', opts)[0] : null);
  let segments = sk.segments.map((x) => ({ ...x, c: pick(x.job) }));
  if (s.mode === 'one' && segments.length) { const j = sk.jobs.find((x) => JOBS[x].kind === 'text') || sk.jobs[0]; segments = [{ start: 0, end: text.length, job: j, c: pick(j) }]; }
  const who = []; for (const x of segments) if (x.c && !who.some((w) => w.family === x.c.model.family && w.job === x.job)) who.push({ job: x.job, family: x.c.model.family, name: x.c.model.name });
  return { segments, who, sk };
}
const and = (l) => (l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} and ${l.at(-1)}`);
export function sayRoute(who) {
  if (!who.length) return ''; const by = new Map(); for (const w of who) by.set(w.name, [...(by.get(w.name) || []), JOBS[w.job].does]);
  return `${and([...by].map(([n, d]) => `${n} ${and(d)}`))}.`;
}

export function Composer({ compact = false, onRoute }) {
  const [text, setText] = useState(draft.text), [files, setFiles] = useState(draft.files), [over, setOver] = useState(false), [listening, setListening] = useState(false);
  const area = useRef(null), ink = useRef(null), picker = useRef(null), ear = useRef(null);
  const e = engine.value, s = settings.value, working = busy.value, none = e && !ready.value.length;
  const hasPicture = page.value === 'talk' && Object.values(talk.value?.files || {}).some((f) => /^image\//.test(f.mime));
  const r = useMemo(() => route(text, files, e, s, hasPicture), [text, files, e, s, hasPicture]);
  useEffect(() => { draft.text = text; draft.files = files; }, [text, files]);
  useEffect(() => { onRoute?.(r); }, [r]);
  useLayoutEffect(() => { const a = area.current; a.style.height = 'auto'; a.style.height = `${Math.min(a.scrollHeight, compact ? 220 : Math.max(180, innerHeight * 0.4))}px`; }, [text, compact]);
  useEffect(() => { const h = (ev) => { setText(ev.detail); requestAnimationFrame(() => { const a = area.current; a?.focus(); a?.setSelectionRange(a.value.length, a.value.length); }); }; addEventListener('fill', h); return () => removeEventListener('fill', h); }, []);

  const add = async (list) => {
    const got = [];
    for (const f of list) {
      if (f.size > LIMIT) { fail(new Error(`${f.name} is too big. The limit is 45 MB for each file.`)); continue; }
      const mime = f.type || mimeOf(f.name); const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }[mime];
      got.push({ name: f.name && f.name !== 'image.png' ? f.name : `pasted-${Date.now().toString(36).slice(-4)}.${ext || 'png'}`, mime, size: f.size, base64: toBase64(new Uint8Array(await f.arrayBuffer())), url: /^image\/(?!svg)/.test(mime) ? URL.createObjectURL(f) : null });
    }
    if (got.length) { setFiles((x) => [...x, ...got]); say(`${got.map((f) => f.name).join(', ')} attached.`); }
  };
  const go = async () => {
    if ((!text.trim() && !files.length) || working) return;
    if (none) { fail(new Error('No model is connected yet. Connect one and your text will still be here.'), { label: 'Open Models', go: () => { notice.value = null; page.value = 'models'; } }); return; }
    const keep = [text, files];
    setText(''); setFiles([]); draft.text = ''; draft.files = [];
    try { await send({ prompt: keep[0], attachments: keep[1].map(({ name, mime, base64 }) => ({ name, mime, base64 })), mode: s.mode, priority: s.priority }); } catch { draft.text = keep[0]; draft.files = keep[1]; setText(keep[0]); setFiles(keep[1]); }
  };
  const Ear = client?.canListen === false ? null : window.SpeechRecognition || window.webkitSpeechRecognition;
  const listen = () => {
    if (listening) { ear.current?.stop(); return; } const x = new Ear(); ear.current = x; x.lang = navigator.language || 'en-IN'; x.continuous = true; x.interimResults = false; const base = text ? `${text.trimEnd()} ` : '';
    let heard = ''; x.onresult = (ev) => { heard = [...ev.results].map((y) => y[0].transcript).join(' ').replace(/\s+/g, ' '); setText(base + heard); };
    x.onend = () => { setListening(false); say(heard ? `Heard: ${heard}` : 'Stopped listening.'); area.current?.focus(); }; x.onerror = (ev) => { if (ev.error !== 'no-speech' && ev.error !== 'aborted') fail(new Error(ev.error === 'not-allowed' ? 'The microphone is blocked. Allow it in the browser settings.' : `Could not listen (${ev.error}).`)); };
    x.start(); setListening(true);
  };
  const key = (ev) => { if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) { ev.preventDefault(); go(); } };

  return html`<form class=${`ask ${compact ? 'small' : 'big'} ${over ? 'over' : ''}`} onSubmit=${(ev) => { ev.preventDefault(); go(); }}
      onDragOver=${(ev) => { ev.preventDefault(); setOver(true); }} onDragLeave=${() => setOver(false)} onDrop=${(ev) => { ev.preventDefault(); setOver(false); add([...ev.dataTransfer.files]); }}>
    <div class="field">
      <div class="ink" aria-hidden="true" ref=${ink}>${r.segments.length ? r.segments.map((x) => html`<span class="seg" data-f=${x.c?.model.family}>${!compact && x.c ? html`<b class="who">${names[x.c.model.family]}</b>` : null}${text.slice(x.start, x.end)}</span>`) : text}${'\u200b'}</div>
      <label class="sr" for="ask">${compact ? 'Ask for a change or something new' : 'What do you want made?'}</label>
      <textarea id="ask" ref=${area} rows=${compact ? 1 : 2} value=${text} placeholder=${compact ? 'Ask for a change' : 'What do you want made?'} aria-describedby="plan-line" spellcheck="true" writingsuggestions="false" autocomplete="off"
        onInput=${(ev) => setText(ev.currentTarget.value)} onKeyDown=${key} onScroll=${(ev) => { ink.current.scrollTop = ev.currentTarget.scrollTop; }}
        onPaste=${(ev) => { const f = [...(ev.clipboardData?.files || [])]; if (f.length) { ev.preventDefault(); add(f); } }}></textarea>
    </div>
    ${files.length ? html`<ul class="clips" aria-label="Attached files">${files.map((f, i) => html`<li>${f.url ? html`<img src=${f.url} alt="" />` : html`<span class="doc" aria-hidden="true"></span>`}<span>${f.name}</span><button type="button" class="quiet" aria-label=${`Remove ${f.name}`} onClick=${() => { setFiles(files.filter((_, k) => k !== i)); say(`${f.name} removed.`); area.current?.focus(); }}>Remove</button></li>`)}</ul>` : null}
    <p id="plan-line" class="plan-line">${none ? 'No model is connected yet. Open Models to connect one.' : text.trim() || files.length ? sayRoute(r.who) : compact ? '' : 'Say everything you want in one go. Each part goes to the model that is best at it today.'}</p>
    <div class="tools">
      <input type="file" multiple hidden ref=${picker} onChange=${(ev) => { add([...ev.currentTarget.files]); ev.currentTarget.value = ''; }} />
      <button type="button" class="quiet" title=${compact ? 'Attach' : undefined} onClick=${() => picker.current.click()}><${Icon} name="clip" /><span class="t">Attach</span></button>
      ${Ear ? html`<button type="button" class="quiet" title=${compact ? 'Speak' : undefined} aria-pressed=${listening} onClick=${listen}><${Icon} name="mic" /><span class="t">${listening ? 'Stop listening' : 'Speak'}</span></button>` : null}
      <span class="pickers"><label><span class="sr">How many models: </span><select value=${s.mode} onChange=${(ev) => change({ mode: ev.currentTarget.value })}><option value="auto">Split if it helps</option><option value="one">One model only</option><option value="split">Always split</option></select></label>
      <label><span class="sr">Which models: </span><select value=${s.priority} onChange=${(ev) => change({ priority: ev.currentTarget.value })}><option value="best">Best models</option><option value="balanced">Balanced</option><option value="quick">Quickest</option></select></label></span>
      <button type="submit" class="solid send" disabled=${working || (!text.trim() && !files.length)} aria-label="Send"><${Icon} name="send" /><span aria-hidden="true">Send</span></button>
    </div>
  </form>`;
}
export const fillAsk = (t) => dispatchEvent(new CustomEvent('fill', { detail: t }));
