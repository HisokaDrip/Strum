// Records how the JavaScript server answers a long list of requests, good and bad ones. The Rust server must answer the same.
// Run: node test/golden/server.mjs (with a separate home folder, see saved.mjs)

import http from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../../server/server.mjs';
import { createHost } from '../../server/host-node.mjs';
import { startMock } from '../mock-providers.mjs';

if (!process.env.STRUM_TEST_HOME || path.resolve(homedir()) !== path.resolve(process.env.STRUM_TEST_HOME)) { console.error('Set USERPROFILE (or HOME) and STRUM_TEST_HOME to the same empty folder first.'); process.exit(1); }

const b64 = (t) => Buffer.from(t).toString('base64'), J = 'application/json';
const get = (p, headers = {}, more = {}) => ({ method: 'GET', path: p, headers, ...more }), post = (p, body, type = J) => ({ method: 'POST', path: p, headers: type ? { 'content-type': type } : {}, body: typeof body === 'string' ? body : JSON.stringify(body) });
const open = (p, headers) => get(p, headers, { cookie: false });
// PASS, ID and RUN are filled in for each server. HOST is its address.
const LIST = [
  // Who gets in
  open('/'), open('/?t=wrong'), open('/?t='), open('/?t=TOKEN'), get('/?t=TOKEN&x=1'), open('/api/state'), open('/ui/app.js'), open('/', { cookie: 'strum_PORT=wrong' }), open('/', { cookie: 'a=b; strum_PORT=TOKEN; c=d' }), open('/', { cookie: 'strum_1=TOKEN' }),
  get('/', { host: 'evil.example' }), get('/', { host: '127.0.0.1' }), get('/', { host: 'localhost:PORT' }), get('/api/state', { origin: 'https://evil.example' }), get('/icon.svg', { origin: 'http://HOST' }), get('/icon.svg', { origin: 'null' }), get('/icon.svg', { origin: 'https://HOST' }),
  ...['cross-site', 'same-site', 'same-origin', 'none'].map((s) => get('/icon.svg', { 'sec-fetch-site': s })), get('/?t=TOKEN', { host: 'evil.example' }), open('/preview/PASS/ID/index.html', { host: 'evil.example' }),
  // The app
  ...['/', '/index.html', '/ui/app.js', '/css/app.css', '/engine/catalog.js', '/engine/catalog.json', '/engine/plan.js', '/hosts/remote.js', '/fonts/next.woff2', '/fonts/LICENSE.txt', '/icon.svg', '/app.webmanifest', '/sample/play.js', '/vendor/ui.js', '/nothere', '/ui', '/ui/', '/index.html/', '/INDEX.HTML.x', '/%69ndex.html', '/index.html?x=1', '/icon.svg%00', '/..%5c..%5cpackage.json', '/../package.json', '/%2e%2e/package.json', '/..%2f..%2fetc/passwd', '/engine/../../server/server.mjs', '/C:/Windows/win.ini', '//evil.example/x'].map((p) => get(p)),
  { ...get('/'), method: 'HEAD' }, { ...get('/'), method: 'PUT' }, { ...get('/api/state'), method: 'DELETE' },
  // The sample's page
  open('/sample/result/index.html'), open('/sample/result/countdown.js'), open('/sample/result/poster.webp'), open('/sample/result/nothere'), open('/sample/result/'), open('/sample/result/..%2fplay.js'), open('/sample/result/../script.js'),
  // Previews and files
  open('/preview/PASS/ID/index.html'), open('/preview/PASS/ID/'), open('/preview/PASS/ID'), open('/preview/PASS/ID/countdown.js'), open('/preview/PASS/ID/poster.png'), open('/preview/PASS/ID/poster.png?v=5'), open('/preview/PASS/ID/drawing.svg'), open('/preview/PASS/ID/nothere.html'), open('/preview/PASS/ID/..%2f..%2f..%2fkeys.json'), open('/preview/PASS/ID/%2e%2e/index.html'), open('/preview/PASS/nothere/index.html'), open(`/preview/${'x'.repeat(32)}/ID/index.html`), open('/preview/PAS/ID/index.html'), open('/preview/'), open('/preview'), get('/preview/PASS/ID/two%20words.csv'),
  ...['index.html', 'countdown.js', 'poster.png', 'drawing.svg', 'drawing.svg?save', 'paper.pdf', 'two%20words.csv', 'two%20words.csv?save=1', 'nothere', '', '..%2f..%2fkeys.json'].map((p) => get(`/files/ID/${p}`)), get('/files/nothere/index.html'), get('/files/'), open('/files/ID/index.html'),
  // Commands. Not in the list: getting today's scores, which would really use the internet.
  get('/api/state'), get('/api/session?id=ID'), get('/api/session?id=nothere'), get('/api/session'), get('/api/others?job=code'), get('/api/others?job=image'), get('/api/nothere'), get('/api/run'), get('/api/'), post('/api/state', {}), post('/api/run', '{}', 'text/plain'), post('/api/run', '{}', null), post('/api/run', '{}', 'application/x-www-form-urlencoded'), post('/api/run', { prompt: '  ' }, 'application/json; charset=utf-8'), post('/api/run', { sessionId: 'nothere', prompt: 'hi' }),
  post('/api/stop', { runId: 'nothere' }), post('/api/stop', ''), post('/api/redo', { sessionId: 'nothere' }), post('/api/redo', { sessionId: 'ID', runId: 'nothere', partId: 'p1' }), post('/api/rename', { id: 'nothere', title: 'x' }), post('/api/rename', { id: 'ID', title: 'A new name' }), post('/api/key', { id: 'nothere', key: 'x' }), post('/api/key', { id: 'codex', key: 'x' }), post('/api/key', { id: 'openrouter', key: 'good' }), post('/api/key', { id: 'openrouter', key: 'bad' }), post('/api/key', { id: 'openrouter', key: '' }), post('/api/check', { id: 'nothere' }), post('/api/check', { id: 'openai' }), post('/api/check', { id: 'codex' }), post('/api/setup', { id: 'codex', step: 'rm' }), post('/api/setup', { id: 'openai', step: 'login' }), post('/api/setup', {}),
  post('/api/settings', { priority: 'quick', unknown: 1 }), post('/api/reveal', { id: 'nothere' }), get('/api/state'), post('/api/redo', { sessionId: 'ID', runId: 'RUN', partId: 'p1' }), post('/api/remove', { id: 'nothere' }), post('/api/remove', { id: 'ID' }), get('/api/session?id=ID'), open('/preview/PASS/ID/index.html'), get('/api/state'),
];

const mock = await startMock({ delay: 0 }), root = await mkdtemp(path.join(tmpdir(), 'strum-golden-')), out = path.join(root, 'o');
const host = createHost({ dataDir: path.join(root, 'd'), outDir: out, env: { PATH: '/nowhere', ...mock.env, ANTHROPIC_API_KEY: 'good', OPENAI_API_KEY: 'good', GEMINI_API_KEY: 'good', XAI_API_KEY: 'good' } });
await host.store.set('settings', { autoRank: false, describe: false }); const app = await startServer({ host }), { engine } = app; await engine.checking;
const attachments = [{ name: 'drawing.svg', mime: 'image/svg+xml', base64: b64('<svg xmlns="http://www.w3.org/2000/svg"/>') }, { name: 'two words.csv', mime: 'text/csv', base64: b64('a,b\n') }, { name: 'paper.pdf', mime: 'application/pdf', base64: b64('%PDF') }];
const START = { prompt: 'Fix my countdown script, paint a poster for it, and write the invite message. Put it all on one page.', attachments };
const HOST = `127.0.0.1:${app.port}`, cookie = `strum_${app.port}=${app.token}`; let known = [];
const send = ({ method, path: p, headers, body, cookie: withCookie = true }) => new Promise((resolve, reject) => {
  const fill = (t) => t.replace(/PASS|PORT|HOST|TOKEN|RUN|ID/g, (name) => known.find(([n]) => n === name)?.[1] ?? name); // in one go: a secret can contain "ID" too
  const h = { host: HOST, ...(withCookie ? { cookie } : {}), ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, fill(v)])) }; if (body !== undefined) h['content-length'] = Buffer.byteLength(fill(body));
  const q = http.request({ host: '127.0.0.1', port: app.port, method, path: fill(p), headers: h }, (res) => { const parts = []; res.on('data', (c) => parts.push(c)).on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) })); }); q.on('error', reject); q.end(body === undefined ? undefined : fill(body));
});
const started = JSON.parse((await send(post('/api/run', START))).body); await engine.wait(started.runId);
known = [['PASS', started.preview.split('/')[2]], ['PORT', String(app.port)], ['HOST', HOST], ['TOKEN', app.token], ['RUN', started.runId], ['ID', started.sessionId]];
const plain = (t) => known.reduce((x, [name, v]) => x.replaceAll(v, name), t.replaceAll(JSON.stringify(out).slice(1, -1), 'OUT'));
const KEEP = ['content-type', 'x-content-type-options', 'referrer-policy', 'content-security-policy', 'cache-control', 'access-control-allow-origin', 'content-disposition', 'location', 'set-cookie'];
const answers = [];
for (const r of LIST) {
  const a = await send(r); if (r.path === '/api/redo' && a.status === 200) await engine.wait(started.runId);
  const json = /^application\/json/.test(a.headers['content-type'] || '');
  answers.push({ request: r, status: a.status, headers: Object.fromEntries(KEEP.filter((k) => a.headers[k]).map((k) => [k, plain(String(a.headers[k]))])), ...(r.path.startsWith('/api/') && json ? { json: JSON.parse(plain(a.body.toString())) } : { size: a.body.length, sha256: createHash('sha256').update(a.body).digest('hex') }) });
}
await writeFile(fileURLToPath(new URL('server.json', import.meta.url)), `${JSON.stringify({ start: START, answers }, null, 1)}\n`);
await app.close(); await mock.close(); await rm(root, { recursive: true, force: true, maxRetries: 3 });
console.log(`${answers.length} answers saved.`); process.exit(0);
