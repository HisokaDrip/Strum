import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startServer } from '../server/server.mjs';
import { createHost } from '../server/host-node.mjs';
import { startMock } from './mock-providers.mjs';

async function up() {
  const mock = await startMock({ delay: 0 }); const root = await mkdtemp(path.join(tmpdir(), 'strum-srv-'));
  const host = createHost({ dataDir: path.join(root, 'd'), outDir: path.join(root, 'o'), env: { PATH: '/nowhere', ...mock.env, ANTHROPIC_API_KEY: 'good', OPENAI_API_KEY: 'good', GEMINI_API_KEY: 'good', XAI_API_KEY: 'good' } }); await host.store.set('settings', { autoRank: false });
  const app = await startServer({ host }); const base = `http://127.0.0.1:${app.port}`;
  const first = await fetch(app.url, { redirect: 'manual' }); const cookie = first.headers.get('set-cookie').split(';')[0];
  const call = (p, body, h = {}) => fetch(base + p, { method: body ? 'POST' : 'GET', headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}), ...h }, body: body && JSON.stringify(body) });
  return { app, base, cookie, first, call, end: async () => { await app.close(); await mock.close(); } };
}
const raw = (port, headers, p = '/api/state') => new Promise((r) => { const q = http.request({ port, host: '127.0.0.1', path: p, headers }, (res) => { res.resume(); r(res.statusCode); }); q.end(); });

test('only a window with the secret gets in', async () => {
  const s = await up();
  assert.equal(s.first.status, 302); assert.match(s.first.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  assert.equal((await fetch(`${s.base}/api/state`)).status, 403, 'no cookie'); assert.equal((await fetch(`${s.base}/?t=wrong`)).status, 403, 'wrong secret'); assert.equal((await s.call('/api/state')).status, 200);
  assert.equal((await s.call('/api/state', null, { origin: 'https://evil.example' })).status, 403, 'another website'); assert.equal((await s.call('/api/state', null, { 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal(await raw(s.app.port, { cookie: s.cookie, host: 'evil.example' }), 421, 'a different host name'); assert.equal((await fetch(`${s.base}/api/run`, { method: 'POST', headers: { cookie: s.cookie, 'content-type': 'text/plain' }, body: '{}' })).status, 415);
  await s.end();
});
test('files outside the app are not served', async () => { const s = await up(); for (const p of ['/../package.json', '/%2e%2e/package.json', '/..%2f..%2fetc/passwd', '/engine/../../server/server.mjs']) assert.equal(await raw(s.app.port, { cookie: s.cookie, host: `127.0.0.1:${s.app.port}` }, p), 404, p); await s.end(); });
test('a run streams to the screen and its page opens in a sealed preview', async () => {
  const s = await up(); const ctl = new AbortController(); const seen = [];
  const ev = await fetch(`${s.base}/api/events`, { headers: { cookie: s.cookie }, signal: ctl.signal }); const done = (async () => { let b = ''; const d = new TextDecoder(); try { for await (const c of ev.body) { b += d.decode(c, { stream: true }); let i; while ((i = b.indexOf('\n\n')) >= 0) { const l = b.slice(0, i); b = b.slice(i + 2); if (l.startsWith('data:')) { const e = JSON.parse(l.slice(5)); seen.push(e); if (e.e?.k === 'status' && e.e.status === 'done') return; } } } } catch { /* closed */ } })();
  const r = await (await s.call('/api/run', { prompt: 'Fix my countdown script, paint a poster for it, and write the invite message. Put it all on one page.' })).json(); await done; ctl.abort();
  assert.ok(seen.some((e) => e.t === 'run')); assert.ok(seen.filter((e) => e.e?.k === 'text').length >= 3); assert.doesNotMatch(JSON.stringify(seen), /"key":/);
  const page = await fetch(`${s.base}${r.preview}index.html`); assert.equal(page.status, 200); assert.match(page.headers.get('content-security-policy'), /^sandbox allow-scripts/); assert.doesNotMatch(page.headers.get('content-security-policy'), /same-origin/);
  assert.equal((await fetch(`${s.base}${r.preview}poster.png`)).headers.get('content-type'), 'image/png'); assert.equal((await fetch(`${s.base}/preview/${'x'.repeat(32)}/${r.sessionId}/index.html`)).status, 404); assert.equal((await fetch(`${s.base}/files/${r.sessionId}/index.html`)).status, 403);
  assert.match((await s.call(`/files/${r.sessionId}/index.html`)).headers.get('content-type'), /text\/plain/, 'never run outside the preview');
  const full = await (await s.call(`/api/session?id=${r.sessionId}`)).json(); assert.equal(full.runs[0].status, 'done'); await s.call('/api/remove', { id: r.sessionId }); assert.equal((await s.call(`/api/session?id=${r.sessionId}`)).status, 400); await s.end();
});
