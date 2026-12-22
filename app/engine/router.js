// Picks the model for a job: the best one today that this person can actually reach.

import { CONNECTIONS, JOBS, toFeedId } from './catalog.js';

const FALLBACK = { social: ['research', 'think'], research: ['think'], web: ['code'], media: ['think'], edit: ['image'], write: ['think'], chat: ['think'], code: ['think'], think: ['write'], image: [] };

/** Can this connection run this model for this job? */
export function canServe(conn, model, job, { av = false } = {}) {
  if (conn.status !== 'ready') return false;
  const c = CONNECTIONS[conn.id];
  if (c.family !== '*' && c.family !== model.family) return false;
  if (model.only && !model.only.includes(conn.id)) return false;
  if (model.not?.includes(conn.id)) return false;
  if (model.kind !== JOBS[job].kind) return false;
  if (model.kind === 'image') { if (!c.can.includes(job === 'edit' ? 'edit' : 'image')) return false; } else {
    if (!c.can.includes('text')) return false;
    for (const t of JOBS[job].tools || []) if (!c.can.includes(t)) return false;
    if (av && !(c.can.includes('av') && model.sees?.includes('audio'))) return false;
  }
  // When the connection told us which models it has, believe it. The picture tools inside the plans are not listed there.
  if (conn.models?.length && !model.only) {
    const has = conn.models.some((m) => m === model.id || m.startsWith(`${model.id}-20`));
    if (!has) return false;
  }
  return true;
}

/**
 * Every usable choice for a job, best first.
 * @returns {{job:string, model:object, conn:object}[]}
 */
export function choices(job, { rankings, connections, settings = {}, priority = 'best', av = false, fallback = true, skip = new Set() }) {
  const byId = new Map(rankings.models.map((m) => [m.id, m]));
  const prefer = settings.prefer === 'key' ? 'key' : 'plan';
  const conns = [...connections].sort((a, b) => {
    const x = CONNECTIONS[a.id], y = CONNECTIONS[b.id];
    const w = (c) => (c.pays === prefer ? 0 : 2) + (c.id === 'openrouter' ? 1 : 0) + (c.beta ? 1 : 0);
    return w(x) - w(y);
  });
  const row = rankings.jobs[job];
  let list = row.order.map((o, i) => ({ ...o, i, model: byId.get(o.id) })).filter((o) => o.model)
    .map((o) => ({ ...o, conns: conns.filter((c) => canServe(c, o.model, job, { av }) && !skip.has(`${c.id}/${o.id}`)) })).filter((o) => o.conns.length);

  if (priority !== 'best' && list.length > 1) {
    const top = list[0];
    const good = (o) => (o.score != null && top.score != null && !row.lower ? o.score >= top.score * (priority === 'quick' ? 0.6 : 0.85) : o.i <= top.i + 5);
    const want = priority === 'quick' ? ['small', 'medium'] : ['medium'];
    const at = list.findIndex((o) => want.includes(o.model.size) && good(o));
    if (at > 0) list = [list[at], ...list.slice(0, at), ...list.slice(at + 1)];
  }
  const pin = settings.pins?.[job];
  if (pin) { const at = list.findIndex((o) => o.id === pin); if (at > 0) list = [list[at], ...list.slice(0, at), ...list.slice(at + 1)]; }

  const out = [];
  for (const o of list) out.push({ job, model: o.model, conn: o.conns[0] });
  for (const o of list) for (const c of o.conns.slice(1)) out.push({ job, model: o.model, conn: c });
  if (!out.length && fallback) for (const f of FALLBACK[job] || []) { const alt = choices(f, { rankings, connections, settings, priority, av, fallback: false, skip }); if (alt.length) return alt.map((a) => ({ ...a, job, insteadOf: job })); }
  return out;
}

/** Who does what right now, for the planner and for the screen. */
export function team(opts) {
  const out = [];
  for (const job of Object.keys(JOBS)) {
    const c = choices(job, { ...opts, fallback: false })[0];
    if (c) out.push({ job, model: c.model.name, modelId: c.model.id, family: c.model.family, conn: c.conn.id });
  }
  return out;
}

export const modelNameFor = (conn, model) => (conn.id === 'openrouter' ? model.feedId || toFeedId(model.id) : model.id);
