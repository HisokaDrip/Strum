// Serves the screen and passes messages between it and the engine. Only this computer can reach it,
// and only a window that was opened by the launcher: every request needs a secret cookie.

import http from 'node:http';
import { promises as fs } from 'node:fs';
import { randomBytes, createHmac, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { Engine } from '../app/engine/engine.js';
import { mimeOf, isText, safePath } from '../app/engine/files.js';
import { createHost } from './host-node.mjs';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../app');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.json': 'application/json', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; media-src 'self' data: blob:; frame-src 'self'; manifest-src 'self'; worker-src 'self' blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const MAX_BODY = 90 * 1024 * 1024;

export async function startServer({ port = 0, token = randomBytes(24).toString('base64url'), host = createHost(), onIdle, idleAfter = 10 * 60000 } = {}) {
  const engine = await new Engine(host).start();
  const screens = new Set(); let idle = null, listenPort = port;
  const secret = randomBytes(32);
  const passFor = (id) => createHmac('sha256', secret).update(id).digest('base64url').slice(0, 32);
  const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };
  const watchIdle = () => { clearTimeout(idle); if (onIdle && !screens.size) idle = setTimeout(() => (engine.live.size ? watchIdle() : onIdle()), idleAfter); };

  engine.on((e) => { const line = `data: ${JSON.stringify(e)}\n\n`; for (const s of screens) s.write(line); });

  const api = {
    'GET state': async () => engine.state(),
    'GET session': async (_b, q) => { const s = await engine.session(q.get('id')); return { ...s, preview: `/preview/${passFor(s.id)}/${s.id}/`, folder: host.folderFor(s, engine.settings.saveTo) }; },
    'POST run': async (b) => { const r = await engine.run(b); return { ...r, preview: `/preview/${passFor(r.sessionId)}/${r.sessionId}/` }; },
    'POST stop': async (b) => { engine.stop(b.runId); return {}; },
    'POST redo': async (b) => engine.redo(b),
    'GET others': async (_b, q) => engine.others(q.get('job')),
    'POST rename': async (b) => { await engine.rename(b.id, b.title); return {}; },
    'POST remove': async (b) => { await engine.remove(b.id); return {}; },
    'POST key': async (b) => ({ status: await engine.setKey(b.id, b.key) }),
    'POST check': async (b) => ({ status: await engine.checkConnection(b.id) }),
    'POST setup': async (b) => engine.setup(b.id, b.step),
    'POST settings': async (b) => { await engine.setSettings(b); return {}; },
    'POST rankings': async () => engine.refreshRankings(),
    'POST reveal': async (b) => { const s = await engine.session(b.id); const dir = host.folderFor(s, engine.settings.saveTo); await fs.mkdir(dir, { recursive: true }); host.reveal(dir); return { dir }; },
  };

  const server = http.createServer(async (req, res) => {
    const send = (code, body, type = 'text/plain; charset=utf-8', extra = {}) => { res.writeHead(code, { 'content-type': type, 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', ...extra }); res.end(body); };
    try {
      const allowed = [`127.0.0.1:${listenPort}`, `localhost:${listenPort}`];
      if (!allowed.includes(req.headers.host)) return send(421, 'Wrong address.');
      const url = new URL(req.url, `http://${req.headers.host}`); const p = decodeURIComponent(url.pathname);

      // Results shown in the preview frame. They get no cookie and cannot reach anything else here:
      // the address itself is the pass, and it opens the files of one conversation only.
      if (p.startsWith('/preview/')) {
        const [, , pass, id, ...rest] = p.split('/');
        if (!same(pass, passFor(id || ''))) return send(404, 'Not found.');
        const name = safePath(rest.join('/') || 'index.html');
        const bytes = await host.files.read(id, name).catch(() => null); if (!bytes) return send(404, 'Not found.');
        const type = mimeOf(name); const s = await engine.session(id).catch(() => null);
        return send(200, bytes, s?.files[name]?.mime?.startsWith('image/') ? s.files[name].mime : isText(name) ? `${type}; charset=utf-8` : type, { 'content-security-policy': 'sandbox allow-scripts allow-forms allow-modals allow-popups allow-pointer-lock', 'cache-control': 'no-store', 'access-control-allow-origin': '*' });
      }

      // The sample's finished page. It is part of the app and holds nothing private, so it needs no pass.
      if (p.startsWith('/sample/result/')) {
        const file = path.resolve(APP, `.${p}`); if (!file.startsWith(path.join(APP, 'sample', 'result') + path.sep)) return send(404, 'Not found.');
        const bytes = await fs.readFile(file).catch(() => null); if (!bytes) return send(404, 'Not found.');
        return send(200, bytes, isText(file) ? `${mimeOf(file)}; charset=utf-8` : mimeOf(file), { 'content-security-policy': 'sandbox allow-scripts allow-forms allow-modals allow-popups', 'cache-control': 'no-cache', 'access-control-allow-origin': '*' });
      }

      // The launcher opens /?t=SECRET once. That sets the cookie and hides the secret again.
      if (p === '/' && url.searchParams.has('t')) {
        if (!same(url.searchParams.get('t'), token)) return send(403, 'This link is no longer valid. Start Strum again.');
        res.writeHead(302, { location: '/', 'set-cookie': `strum_${listenPort}=${token}; HttpOnly; SameSite=Strict; Path=/` }); return res.end();
      }
      const cookie = (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(`strum_${listenPort}=`))?.split('=')[1] || '';
      if (!same(cookie, token)) return send(403, 'Open Strum with its launcher, so that this window gets access.');
      const site = req.headers['sec-fetch-site']; if (site && !['same-origin', 'none'].includes(site)) return send(403, 'Not from here.');
      if (req.headers.origin && !allowed.includes(req.headers.origin.replace(/^http:\/\//, ''))) return send(403, 'Not from here.');

      if (p === '/api/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
        res.write(`data: ${JSON.stringify({ t: 'state', state: engine.state() })}\n\n`);
        screens.add(res); watchIdle(); const beat = setInterval(() => res.write(': still here\n\n'), 20000);
        res.on('close', () => { clearInterval(beat); screens.delete(res); watchIdle(); }); return;
      }
      if (p.startsWith('/api/')) {
        const fn = api[`${req.method} ${p.slice(5)}`]; if (!fn) return send(404, '{"error":"No such command."}', 'application/json');
        let body = {};
        if (req.method === 'POST') {
          if (!/^application\/json/.test(req.headers['content-type'] || '')) return send(415, '{"error":"JSON only."}', 'application/json');
          const parts = []; let size = 0; for await (const c of req) { size += c.length; if (size > MAX_BODY) return send(413, '{"error":"The attached files are too big. The limit is about 60 MB."}', 'application/json'); parts.push(c); }
          body = JSON.parse(Buffer.concat(parts).toString() || '{}');
        }
        try { return send(200, JSON.stringify(await fn(body, url.searchParams) ?? {}), 'application/json', { 'cache-control': 'no-store' }); } catch (e) { return send(400, JSON.stringify({ error: e.message }), 'application/json'); }
      }
      if (p.startsWith('/files/')) {
        const [, , id, ...rest] = p.split('/'); const name = rest.join('/'); const s = await engine.session(id); const f = s.files[name]; if (!f) return send(404, 'Not found.');
        const type = f.mime === 'image/svg+xml' || !/^(image|audio|video)\/|pdf$/.test(f.mime) ? (f.mime === 'image/svg+xml' ? f.mime : 'text/plain; charset=utf-8') : f.mime;
        return send(200, await host.files.read(id, name), type, { 'cache-control': 'no-cache', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox", ...(url.searchParams.has('save') ? { 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name.split('/').pop())}` } : {}) });
      }

      // The app itself.
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, 'No.');
      const file = path.resolve(APP, `.${p === '/' ? '/index.html' : p}`); if (!file.startsWith(APP + path.sep)) return send(404, 'Not found.');
      let bytes; try { bytes = await fs.readFile(file); } catch { return send(404, 'Not found.'); }
      const ext = path.extname(file); const headers = { 'cache-control': ext === '.woff2' ? 'max-age=31536000' : 'no-cache', 'content-security-policy': CSP };
      if (ext === '.html') bytes = Buffer.from(bytes.toString().replace('<html ', '<html data-host="server" '));
      if (/\.(html|js|css|svg|json|webmanifest)$/.test(ext) && bytes.length > 1200 && /gzip/.test(req.headers['accept-encoding'] || '')) { bytes = gzipSync(bytes, { level: 6 }); headers['content-encoding'] = 'gzip'; }
      const type = MIME[ext] || 'application/octet-stream';
      return send(200, bytes, /^(text|application\/(json|manifest))/.test(type) ? `${type}; charset=utf-8` : type, headers);
    } catch (e) { if (!res.headersSent) send(500, e.message); else res.end(); }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  listenPort = server.address().port; watchIdle();
  return { engine, server, port: listenPort, token, url: `http://127.0.0.1:${listenPort}/?t=${token}`, async close() { clearTimeout(idle); for (const id of engine.live.keys()) engine.stop(id); for (const s of screens) s.end(); server.closeAllConnections?.(); await new Promise((r) => server.close(r)); } };
}
