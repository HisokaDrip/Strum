// Decides whether one model can do the whole request or whether to split it.
// sketch() is instant and runs on every key press. planWithModel() asks a quick model when the request looks mixed.

import { JOBS } from './catalog.js';

/* ---------- 1. The instant sketch ---------- */

const PIC = '(?:images?|pictures?|photos?|posters?|logos?|icons?|banners?|thumbnails?|wallpapers?|artworks?|illustrations?|covers?|stickers?|avatars?|sketch(?:es)?|drawings?|paintings?|portraits?|album art|cover art|key art|mascots?|flyers?)';
const MAKE = '(?:make|create|generate|design|draw|paint|illustrate|render|give me|produce|need|want|add|do)';
const rules = [
  // [job, weight, pattern]
  ['image', 5, new RegExp(`\\b(?:generate|draw|paint|illustrate|render|sketch)\\b[^.!?\\n]{0,60}\\b${PIC}\\b`, 'i')],
  ['image', 4, new RegExp(`\\b${MAKE}\\b[^.!?\\n]{0,50}\\b${PIC}\\b`, 'i')],
  ['image', 3, new RegExp(`\\b${PIC}\\s+(?:of|for|showing|with)\\b`, 'i')],
  ['image', 3, /\b(?:draw|paint|illustrate)\b(?!\s+(?:up|conclusions?))/i],
  ['image', 2, /\b(?:logo|poster|thumbnail|wallpaper|illustration|hero (?:image|picture|photo))\b/i],
  ['edit', 7, new RegExp(`\\b(?:edit|retouch|upscale|crop|recolou?r|restyle|combine|blend|merge|colou?rize|sharpen|touch up)\\b[^.!?\\n]{0,40}\\b(?:${PIC}|background|selfies?)\\b`, 'i')],
  ['edit', 7, /\b(?:remove|replace|change|swap|blur)\b[^.!?\n]{0,30}\b(?:background|sky|face|person|people|object|watermark|logo)\b[^.!?\n]{0,30}\b(?:image|picture|photo|this|it)\b/i],
  ['edit', 6, /\b(?:make|turn)\b[^.!?\n]{0,20}\b(?:this|the|my)\s+(?:image|picture|photo)\b/i],
  ['code', 5, /\b(?:fix|debug|refactor|optimi[sz]e|review|port|convert|explain|clean up|speed up|finish|correct)\b[^.!?\n]{0,40}\b(?:code|script|function|bug|class|component|query|regex|program|app|repo|module|error|test)s?\b/i],
  ['code', 4, /\b(?:write|make|create|build|add|code|program|do something with)\b[^.!?\n]{0,40}\b(?:code|script|function|class|api|endpoint|query|regex|unit tests?|cli|bot|scraper|algorithm|backend|database|schema|cron)\b/i],
  ['code', 3, /\b(?:python|javascript|typescript|java|kotlin|swift|rust|golang|c\+\+|c#|php|sql|bash|powershell|node(?:\.js)?|react|django|flask|docker|git)\b/i],
  ['code', 3, /\b(?:stack ?trace|traceback|exception|compile error|syntax error|segfault|null pointer|this code|the code|my code)\b/i],
  ['code', 6, /```|=>|\bdef \w+\(|\bfunction \w*\(|\bconst \w+ =|#include|<\/\w+>/],
  ['web', 6, /\b(?:build|make|create|design|code|generate|put)\b[^.!?\n]{0,60}\b(?:web ?sites?|web ?pages?|landing pages?|web ?apps?|home ?pages?|one page|single page|portfolio(?: site| page)?|dashboards?|product pages?|html page|calculator|(?:browser |web )?game|ui|user interface|app screens?)\b/i],
  ['web', 3, /\b(?:landing page|web ?site|web ?page|web ?app|product page)\b/i],
  ['write', 5, /\b(?:write|draft|rewrite|proofread|compose|polish|word|reword|shorten|translate)\b[^.!?\n]{0,50}\b(?:emails?|captions?|blog|articles?|stor(?:y|ies)|poems?|essays?|letters?|posts?|tweets?|threads?|headlines?|slogans?|taglines?|invit(?:e|es|ation|ations)|messages?|bios?|descriptions?|speech|copy|text|report|cv|resume|cover letter|summary|paragraphs?|notes?|reply|voice ?over|lyrics)\b/i],
  ['write', 7, /\b(?:script|screenplay|voice ?over)\b[^.!?\n]{0,20}\b(?:for|about)\b[^.!?\n]{0,40}\b(?:video|reel|short|film|movie|podcast|ad|episode|play)\b|\b(?:video|youtube|reel|shorts?|film|movie|podcast|ad)\s+script\b/i],
  ['write', 4, /\btranslate\b/i],
  ['write', 3, /\b(?:write|draft)\b/i],
  ['social', 8, /\b(?:on|from|across|search|check)\s+(?:x|twitter)\b(?!\s*(?:axis|=))/i],
  ['social', 7, /\b(?:what (?:are|is) people (?:saying|tweeting)|trending (?:on|right now|today)|tweets? about)\b/i],
  ['research', 6, /\b(?:look up|search (?:the web|online|for)|find out|google|research|fact.?check|latest news|current price|check (?:if|whether|what|the (?:weather|price|news|score)))\b/i],
  ['research', 4, /\b(?:latest|newest|today'?s?|right now|this (?:week|month|year)|current(?:ly)?|recent(?:ly)?|news|weather|prices? of|cheapest|best .{0,24} (?:to buy|under)|near me|who won|release date)\b/i],
  ['media', 6, /\b(?:summari[sz]e|read|transcribe|extract|go through|explain|what(?:'s| is| does))\b[^.!?\n]{0,40}\b(?:pdfs?|documents?|docs?|recordings?|audio|video|podcast|contract|report|paper|book|screenshots?|spreadsheet|csv|slides?)\b/i],
  ['think', 5, /\b(?:solve|prove|calculate|work out|figure out|derive|estimate|how many ways|probability)\b/i],
  ['think', 4, /\b(?:plan|strategy|roadmap|itinerary|schedule|budget|compare|analy[sz]e|pros and cons|decide|which (?:is|should)|trade.?offs?|think through|business (?:plan|model)|study plan)\b/i],
];
const KIND = Object.fromEntries(Object.values(JOBS).map((j) => [j.id, j.kind]));

function scoreClause(text) {
  const s = {};
  for (const [job, w, re] of rules) if (re.test(text)) s[job] = Math.max(s[job] || 0, w) + (s[job] ? 0.5 : 0);
  return s;
}

/** Cuts a request into clauses, keeping code blocks whole. Returns [start, end] pairs. */
export function clauses(text) {
  const cuts = [];
  const fence = [];
  text.replace(/```[\s\S]*?(?:```|$)/g, (m0, at) => (fence.push([at, at + m0.length]), m0));
  const inFence = (i) => fence.some(([a, b]) => i > a && i < b);
  const re = /([.!?;]+["')\]]?\s+|\n+|,?\s+(?:and |but )?(?:then|after that|also|next|finally|plus)\s+|,\s+(?:and\s+)?(?=(?:make|create|generate|draw|paint|write|draft|build|fix|check|find|look|search|translate|design|summari[sz]e|plan|put|compare|explain|send|turn|convert|calculate|solve|edit|remove|tell|suggest|list|add|give)\b)|\s+and\s+(?=(?:make|create|generate|draw|paint|write|draft|build|fix|check|find|look|search|translate|design|summari[sz]e|plan|put|compare|explain|send|turn|convert|calculate|solve|edit|remove|tell|suggest|list)\b)|\s+(?=with\s+(?:a|an|some|my|the|\d+)\s+[^.!?\n]{0,24}\b(?:images?|pictures?|photos?|posters?|logos?|illustrations?|banners?)\b)|\s+\.\s+)/gi;
  for (let k; (k = re.exec(text));) { const at = k.index + k[0].length; if (!inFence(k.index)) cuts.push(at); if (!k[0].length) re.lastIndex++; }
  const out = []; let from = 0;
  for (const c of [...cuts, text.length]) { if (c > from && text.slice(from, c).trim()) out.push([from, c]); from = Math.max(from, c); }
  return out;
}

/**
 * @param {string} text what the person typed so far
 * @param {{images?:number, files?:number, code?:number, hasPicture?:boolean}} given what is attached
 * @returns {{segments:{start:number,end:number,job:string}[], jobs:string[], mixed:boolean}}
 */
export function sketch(text, given = {}) {
  const raw = clauses(text).map(([start, end]) => {
    const s = scoreClause(text.slice(start, end));
    const pictures = (given.images || 0) + (given.hasPicture ? 1 : 0);
    if (s.edit && !pictures) { s.image = Math.max(s.image || 0, s.edit - 1); delete s.edit; }
    if (s.edit && s.image && pictures) s.edit += 1;
    // "write a script" about films or videos is writing, not code
    if (s.code && s.write && /\b(?:video|youtube|reel|film|movie|podcast|voice ?over|play|ad)\b/i.test(text.slice(start, end))) s.write += 3;
    if (s.web && s.code) s.web += 0.5;
    if (s.web && s.image && !/\b(?:draw|paint|illustrate|generate)\b/i.test(text.slice(start, end))) s.image -= 2.5;
    let job = null, best = 1.9;
    for (const [k, v] of Object.entries(s)) if (v > best) { best = v; job = k; }
    return { start, end, job, score: best };
  });

  const known = raw.filter((r) => r.job);
  if (!known.length) {
    const words = text.trim().split(/\s+/).filter(Boolean).length;
    const job = given.code ? 'code' : given.files ? 'media' : given.images ? 'media' : words > 40 ? 'think' : 'chat';
    return { segments: text.trim() ? [{ start: 0, end: text.length, job }] : [], jobs: text.trim() ? [job] : [], mixed: false };
  }
  // A clause that names no job belongs to the one before it, or the first real one.
  let last = known[0].job;
  for (const r of raw) { if (r.job) last = r.job; else r.job = last; }

  const segments = [];
  for (const r of raw) {
    const p = segments[segments.length - 1];
    if (p && p.job === r.job) p.end = r.end; else segments.push({ start: r.start, end: r.end, job: r.job });
  }
  const jobs = [...new Set(segments.map((s) => s.job))];
  return { segments, jobs, mixed: jobs.length > 1 };
}

/** A usable plan made only from the sketch, for when no planner model is available. */
export function planFromSketch(text, given) {
  const sk = sketch(text, given);
  if (!sk.mixed) return solo(sk.jobs[0] || 'chat', text);
  const parts = sk.segments.map((s, i) => ({
    id: `p${i + 1}`, job: s.job, title: titleFor(s.job, text.slice(s.start, s.end)), quote: text.slice(s.start, s.end).trim(),
    ask: text.slice(s.start, s.end).trim(), needs: [], file: KIND[s.job] === 'image' ? `picture-${i + 1}.png` : undefined, shape: 'auto',
  }));
  const texts = parts.filter((p) => KIND[p.job] === 'text');
  // Without a planner, anything that builds a page waits for the words and facts it may need.
  for (const p of texts) if (p.job === 'web') p.needs = texts.filter((q) => q !== p && q.job !== 'web').map((q) => q.id);
  const pics = parts.filter((p) => p.file).map((p) => `Picture file: ${p.file} (${p.ask.slice(0, 120)})`);
  return { solo: false, why: 'The request has different kinds of work in it.', brief: pics.join('\n'), finish: texts.length > 1 ? 'blend' : 'join', parts: parts.slice(0, 5) };
}

export function solo(job, text, why) {
  return { solo: true, why: why || 'One model can do all of this.', brief: '', finish: 'join', parts: [{ id: 'p1', job, title: titleFor(job, text), quote: '', ask: text, needs: [], shape: 'auto' }] };
}

const TITLES = { code: 'Do the code', web: 'Build the page', think: 'Think it through', write: 'Write the words', research: 'Look it up', social: 'Check X', image: 'Make the picture', edit: 'Edit the picture', media: 'Read the file', chat: 'Answer' };
function titleFor(job, text) {
  const t = text.replace(/```[\s\S]*/g, '').replace(/\s+/g, ' ').trim().replace(/^(?:(?:and|then|also|please|can you|could you|i want you to|i want to|i need you to|next)\s+)+/i, '').replace(/[.,;:!?\s]+$/, '');
  const w = t.split(' ');
  if (t && w.length <= 7) return t[0].toUpperCase() + t.slice(1);
  return TITLES[job] || 'Do the work';
}

/* ---------- 2. The planner prompt ---------- */

export function plannerPrompt(text, { team, given = {}, earlier = '' }) {
  const list = team.map((t) => `- ${t.job}: ${JOBS[t.job].about}. Goes to ${t.model}.`).join('\n');
  const attached = (given.names || []).length ? `\nAttached files: ${given.names.join(', ')}` : '';
  return `You plan work for a team of AI models. Decide whether ONE model should do the whole request, or whether to split it between several.

Jobs you can give out today:
${list}

Rules
1. Prefer one model. Split only when the request clearly holds pieces that need different jobs from the list.
2. Never split one piece of work, such as one program or one text, between two parts.
3. Text models cannot make pictures. Each picture is its own part with job "image" or "edit" and a file name.
4. All parts start at the same time. Use "needs" only when a part cannot be done without the finished words, facts or code of another part. A page that shows a picture does not need to wait for it: it uses the file name.
5. Each "ask" is sent to a model that sees nothing else you wrote, so make it complete. Copy every detail that matters to that part. Keep names, numbers and quoted words exactly as given.
6. "brief" holds what all parts must agree on so the pieces fit together: names, colours, sizes, mood, file names. Two to five short lines. Decide anything the person left open.
7. At most 5 parts. Titles are 2 to 5 plain words that start with a verb.
8. "quote" is the exact words from the request that the part covers.
9. "finish" is "blend" when one answer has to be written out of several texts. It is "join" when the parts can stand next to each other or already fit together through their file names.
10. "shape" of a picture is one of 1:1, 3:4, 4:3, 9:16, 16:9.

Reply with one JSON object and nothing else.
Split: {"solo":false,"why":"one short sentence","brief":"...","finish":"join","parts":[{"id":"a","title":"...","job":"...","quote":"...","ask":"...","needs":[],"file":"poster.png","shape":"3:4"}]}
One model: {"solo":true,"why":"one short sentence","parts":[{"id":"a","title":"...","job":"..."}]}
${earlier ? `\nEarlier in this conversation:\n${earlier}\n` : ''}
The request:
<request>
${text}
</request>${attached}`;
}

/** Pulls the first complete JSON object out of a reply, forgiving code fences and small mistakes. */
export function readJson(reply) {
  const s = String(reply || '');
  for (let i = s.indexOf('{'); i >= 0; i = s.indexOf('{', i + 1)) {
    let depth = 0, inStr = false, esc = false;
    for (let j = i; j < s.length; j++) {
      const c = s[j];
      if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
      if (c === '"') inStr = true; else if (c === '{') depth++; else if (c === '}' && --depth === 0) {
        const body = s.slice(i, j + 1);
        for (const t of [body, body.replace(/,\s*([}\]])/g, '$1')]) { try { return JSON.parse(t); } catch { /* try the next form */ } }
        break;
      }
    }
  }
  return null;
}

const SHAPES = ['1:1', '3:4', '4:3', '9:16', '16:9'];
const cleanName = (n, i) => {
  const base = String(n || '').split(/[\\/]/).pop().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').replace(/\.(jpe?g|webp|gif|svg)$/, '.png').slice(0, 60);
  return base ? (base.endsWith('.png') ? base : `${base}.png`) : `picture-${i + 1}.png`;
};

/** Makes sure a plan is safe to run whatever the planner wrote. Returns null if nothing in it can be used. */
export function checkPlan(raw, text) {
  if (!raw || !Array.isArray(raw.parts) || !raw.parts.length) return null;
  const seen = new Map(), names = new Set();
  const parts = raw.parts.slice(0, 5).filter((p) => p && JOBS[p.job]).map((p, i) => {
    const id = `p${i + 1}`;
    seen.set(String(p.id ?? id), id);
    const part = { id, job: p.job, title: String(p.title || titleFor(p.job, p.quote || '')).trim().slice(0, 60), quote: String(p.quote || '').trim(), ask: String(p.ask || '').trim() || String(p.quote || '').trim() || text, rawNeeds: Array.isArray(p.needs) ? p.needs.map(String) : [], shape: SHAPES.includes(p.shape) ? p.shape : 'auto' };
    if (KIND[p.job] === 'image') {
      let f = cleanName(p.file, i);
      while (names.has(f)) f = f.replace(/(-\d+)?\.png$/, `-${names.size + 1}.png`);
      names.add(f); part.file = f;
    }
    return part;
  });
  if (!parts.length) return null;
  for (const p of parts) { p.needs = [...new Set(p.rawNeeds.map((n) => seen.get(n)).filter((n) => n && n !== p.id))]; delete p.rawNeeds; }
  // Break circles: walk the parts and drop any "needs" that points back into the path.
  const state = {};
  const visit = (id) => {
    state[id] = 1;
    const p = parts.find((q) => q.id === id);
    p.needs = p.needs.filter((n) => state[n] !== 1);
    for (const n of p.needs) if (!state[n]) visit(n);
    state[id] = 2;
  };
  for (const p of parts) if (!state[p.id]) visit(p.id);

  const why = String(raw.why || '').trim().slice(0, 200);
  if (raw.solo === true || parts.length === 1) return solo(parts[0].job, text, why || undefined);
  return { solo: false, why: why || 'The request has different kinds of work in it.', brief: String(raw.brief || '').trim().slice(0, 1500), finish: raw.finish === 'blend' ? 'blend' : 'join', parts };
}
