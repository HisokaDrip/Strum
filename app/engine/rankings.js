// Keeps "who is best today" up to date.
// Main source: OpenRouter's public model list. It needs no key and carries scores from
// Artificial Analysis and Design Arena, plus prices and brand new models.
// Optional second source: a free Artificial Analysis key, for picture scores.

import { MODELS, JOBS, SEED, FAMILIES, familyOf, fromFeedId, lineage, isNewer } from './catalog.js';

export const FEED_URL = 'https://openrouter.ai/api/v1/models';
export const AA_URLS = {
  image: 'https://artificialanalysis.ai/api/v2/media/text-to-image/models/free',
  edit: 'https://artificialanalysis.ai/api/v2/media/image-editing/models/free',
};
export const DAY = 24 * 60 * 60 * 1000;

const SKIP = /(audio|realtime|embed|tts|speech|transcri|whisper|moderation|oss|guard|robot|computer-use|live|translate|deep-research|search-preview|healthcare|law|cyber|rosalind|daybreak|instruct|gemma|lyria|veo|sora|decision|customtools|chat-latest|codex|-pro$|-fast$|multi-agent|build|preview-\d)/;
const FAMILY_FEEDS = [...Object.values(FAMILIES).map((f) => f.feed), 'spacexai/', 'spacexsi/'];

const num = (v) => { if (v === null || v === undefined || v === '') return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
const titleCase = (s) => s.replace(/(^|\s)([a-z])/g, (_, a, b) => a + b.toUpperCase());

export function prettyName(id) {
  if (id.startsWith('claude-')) { const p = id.slice(7).split('-'); return `Claude ${titleCase(p[0])} ${p.slice(1).join('.')}`; }
  if (id.startsWith('gpt-image-')) return `GPT Image ${titleCase(id.slice(10).replace(/-/g, ' '))}`;
  if (id.startsWith('gpt-')) { const p = id.slice(4).split('-'); return `GPT-${p[0]}${p.length > 1 ? ' ' + titleCase(p.slice(1).join(' ')) : ''}`; }
  if (id.startsWith('gemini-nano-banana-')) return `Nano Banana ${id.slice(19)}`;
  return titleCase(id.replace(/-/g, ' '));
}

/** Turns the public feed into plain facts about the models this app can use. */
export function readFeed(feed) {
  const out = new Map();
  for (const row of feed?.data || []) {
    const feedId = String(row?.id || '');
    if (feedId.includes(':') || !FAMILY_FEEDS.some((p) => feedId.startsWith(p))) continue;
    const id = fromFeedId(feedId);
    if (SKIP.test(id)) continue;
    const makes = row.architecture?.output_modalities || ['text'];
    const aa = row.benchmarks?.artificial_analysis || {};
    const sites = (row.benchmarks?.design_arena || []).filter((d) => d?.arena === 'models' && d.category === 'website');
    const pIn = num(row.pricing?.prompt), pOut = num(row.pricing?.completion);
    out.set(id, {
      id, feedId, family: familyOf(id),
      kind: makes.includes('image') ? 'image' : 'text',
      created: num(row.created) || 0,
      price: pIn !== null && pOut !== null && pIn >= 0 && pOut > 0 ? { in: +(pIn * 1e6).toFixed(4), out: +(pOut * 1e6).toFixed(4) } : null,
      iq: num(aa.intelligence_index), code: num(aa.coding_agent_index), web: sites.length ? num(sites[0].elo) : null,
    });
  }
  return out;
}

/** Straight-line guess of a missing score from the general score, so a brand new model is not ignored until every test has run. */
function guesser(facts, key) {
  const pts = [...facts.values()].filter((f) => f.kind === 'text' && f[key] !== null && f.iq !== null).map((f) => [f.iq, f[key]]);
  if (pts.length < 4) return () => null;
  const mx = pts.reduce((a, p) => a + p[0], 0) / pts.length, my = pts.reduce((a, p) => a + p[1], 0) / pts.length;
  const sxx = pts.reduce((a, p) => a + (p[0] - mx) ** 2, 0);
  if (!sxx) return () => null;
  const slope = pts.reduce((a, p) => a + (p[0] - mx) * (p[1] - my), 0) / sxx;
  return (iq) => (iq === null ? null : my + slope * (iq - mx));
}

const AA_SOURCE = { name: 'Artificial Analysis Intelligence Index, live', url: 'https://artificialanalysis.ai/' };
const LIVE = {
  code: { key: 'code', source: { name: 'Artificial Analysis Coding Agent Index, live', url: 'https://artificialanalysis.ai/' }, unit: 'points' },
  web: { key: 'web', source: { name: 'Design Arena website votes, live', url: 'https://www.designarena.ai/' }, unit: 'points in blind votes' },
  think: { key: 'iq', source: AA_SOURCE, unit: 'points' },
};

/**
 * Builds today's table.
 * @returns {{checked:string, live:boolean, models:object[], jobs:Record<string,{source,unit,lower,order:{id,score,guess}[]}>}}
 */
export function buildRankings({ feed = null, aaImage = null, aaEdit = null, now = new Date() } = {}) {
  const facts = feed ? readFeed(feed) : new Map();
  const live = facts.size > 0;
  const models = new Map(MODELS.map((m) => [m.id, { ...m }]));

  if (live) {
    for (const f of facts.values()) {
      const known = models.get(f.id);
      if (known) { if (f.price) known.price = f.price; known.created = f.created; continue; }
      // A model we have never heard of: take it in only if it is a newer version of one we use, or scores well.
      const sibling = [...models.values()].find((m) => !m.only && m.kind === f.kind && lineage(m.id) === lineage(f.id));
      const newer = sibling && isNewer(f.id, sibling.id);
      const strong = f.kind === 'text' && f.iq !== null && f.iq >= 50 && (Date.now() / 1000 - f.created) < 200 * 86400;
      if (!newer && !strong) continue;
      models.set(f.id, {
        id: f.id, family: f.family, name: prettyName(f.id), kind: f.kind, price: f.price, created: f.created, isNew: true,
        size: sibling?.size || (f.price && f.price.out >= 14 ? 'large' : f.price && f.price.out <= 3 ? 'small' : 'medium'),
        sees: sibling?.sees || ['image'], follows: newer ? sibling.id : undefined,
      });
    }
  }

  const jobs = {};
  for (const id of Object.keys(JOBS)) {
    const seed = SEED.jobs[id];
    let order = seed.order.map(([mid, score = null]) => ({ id: mid, score, guess: false }));
    let { source, unit, lower = false } = seed;

    // A newer version takes the place right above the one it replaces.
    for (const m of models.values()) {
      if (!m.follows) continue;
      const at = order.findIndex((o) => o.id === m.follows);
      if (at >= 0) order.splice(at, 0, { id: m.id, score: null, guess: true });
    }

    const L = LIVE[id];
    if (live && L) {
      const scored = [...models.values()].filter((m) => m.kind === 'text' && facts.get(m.id)?.[L.key] != null);
      if (scored.length >= 3) {
        const guess = guesser(facts, L.key);
        const rows = [...models.values()].filter((m) => m.kind === 'text').map((m) => {
          const f = facts.get(m.id);
          const real = f?.[L.key] ?? null;
          const est = real === null && f ? guess(f.iq) : null;
          return { id: m.id, score: real ?? (est === null ? null : +est.toFixed(1)), guess: real === null };
        });
        const ranked = rows.filter((r) => r.score !== null).sort((a, b) => b.score - a.score || a.guess - b.guess);
        const rest = order.filter((o) => !ranked.some((r) => r.id === o.id)).map((o) => ({ id: o.id, score: null, guess: true }));
        order = [...ranked, ...rest]; source = L.source; unit = L.unit; lower = false;
      }
    }

    const board = id === 'image' ? aaImage : id === 'edit' ? aaEdit : null;
    if (board?.data?.length) {
      const elo = new Map();
      for (const row of board.data) {
        const key = matchPicture(`${row.slug || ''} ${row.name || ''}`, models);
        const score = num(row.elo);
        if (key && score !== null && score > (elo.get(key) ?? -Infinity)) elo.set(key, score);
      }
      if (elo.size >= 2) {
        const ranked = [...elo].map(([mid, score]) => ({ id: mid, score: Math.round(score), guess: false })).sort((a, b) => b.score - a.score);
        order = [...ranked, ...order.filter((o) => !elo.has(o.id)).map((o) => ({ ...o, score: null, guess: true }))];
        source = { name: `Artificial Analysis picture ${id === 'edit' ? 'editing ' : ''}votes, live`, url: 'https://artificialanalysis.ai/' }; unit = 'points in blind votes';
      }
    }
    jobs[id] = { source, unit, lower, order };
  }

  return { checked: live ? now.toISOString() : SEED.checked, live, models: [...models.values()], jobs };
}

/** Finds which of our picture models a leaderboard row means, for example "GPT Image 2.6 Sunburst (max)". */
export function matchPicture(label, models) {
  const flat = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
  const hay = flat(label);
  let best = null;
  for (const m of models.values()) {
    if (m.kind !== 'image' || m.only) continue;
    for (const needle of [flat(m.id), flat(m.name), flat(m.id.replace(/^gemini-/, ''))]) {
      if (hay.includes(needle) && (!best || needle.length > best.len)) best = { id: m.id, len: needle.length };
    }
  }
  return best?.id || null;
}

/** Downloads today's scores. Any source that fails is simply left out. */
export async function fetchRankings(host, { aaKey } = {}) {
  const get = async (url, headers = {}) => {
    const res = await host.http(url, { headers: { accept: 'application/json', ...headers }, timeout: 45000 });
    if (res.status !== 200) throw new Error(`${new URL(url).host} answered ${res.status}`);
    return JSON.parse(await res.text());
  };
  const errors = [];
  const safe = (p) => p.catch((e) => { errors.push(e.message); return null; });
  const [feed, aaImage, aaEdit] = await Promise.all([
    safe(get(FEED_URL)),
    aaKey ? safe(get(AA_URLS.image, { 'x-api-key': aaKey })) : null,
    aaKey ? safe(get(AA_URLS.edit, { 'x-api-key': aaKey })) : null,
  ]);
  return { ...buildRankings({ feed, aaImage, aaEdit }), errors };
}
