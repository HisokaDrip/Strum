// What the engine needs from the computer, done with plain Node: web requests, starting programs, files.

import { spawn, execFile } from 'node:child_process';
import { promises as fs, existsSync } from 'node:fs';
import { homedir, tmpdir, platform } from 'node:os';
import path from 'node:path';
import { readFiles, isText } from '../app/engine/files.js';

const WIN = platform() === 'win32';

export function createHost({ dataDir = path.join(homedir(), '.strum'), outDir = path.join(homedir(), 'Strum'), env = process.env } = {}) {
  const sessionsDir = path.join(dataDir, 'files');
  const inside = (root, rel) => { const full = path.resolve(root, rel); if (full !== root && !full.startsWith(root + path.sep)) throw new Error('That path is not allowed.'); return full; };
  const fileOf = (id, rel) => { if (!/^[a-z0-9]+$/i.test(id)) throw new Error('Bad id.'); return inside(path.join(sessionsDir, id), rel); };

  const host = {
    kind: 'node', home: homedir(), platform: platform(),
    env: (name) => env[name] || undefined,
    join: (...a) => path.join(...a),

    /* ---------- Web requests ---------- */
    async http(url, { method = 'GET', headers = {}, body, signal, timeout = 60000 } = {}) {
      // "timeout" means silence: the clock starts again whenever something arrives.
      const ctl = new AbortController(); let timer;
      const arm = () => { clearTimeout(timer); timer = setTimeout(() => ctl.abort(new Error('It took too long to answer.')), timeout); };
      const onAbort = () => ctl.abort(signal.reason); signal?.addEventListener('abort', onAbort, { once: true });
      const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); };
      if (body?.multipart) body = Buffer.concat(body.multipart.map((p) => (typeof p === 'string' ? Buffer.from(p) : Buffer.from(p.base64, 'base64'))));
      arm();
      let res;
      try { res = await fetch(url, { method, headers, body, signal: ctl.signal }); } catch (e) { done(); throw new Error(ctl.signal.aborted ? ctl.signal.reason?.message || 'Stopped.' : e.cause?.code || e.message); }
      async function* chunks() {
        const dec = new TextDecoder();
        try { if (res.body) for await (const c of res.body) { arm(); yield dec.decode(c, { stream: true }); } const rest = dec.decode(); if (rest) yield rest; } finally { done(); }
      }
      return { status: res.status, chunks, async text() { let t = ''; for await (const c of chunks()) t += c; return t; } };
    },

    /* ---------- Programs ---------- */
    async which(cmd) {
      const found = await new Promise((resolve) => execFile(WIN ? 'where.exe' : 'which', WIN ? [cmd] : ['-a', cmd], { env, windowsHide: true }, (_e, out) => resolve(String(out || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean))));
      // Common install places that are often missing from PATH.
      const h = homedir();
      const extra = WIN
        ? [path.join(h, '.local', 'bin', `${cmd}.exe`), path.join(h, `.${cmd}`, 'bin', `${cmd}.exe`), path.join(env.APPDATA || '', 'npm', `${cmd}.cmd`), path.join(env.LOCALAPPDATA || '', 'Programs', cmd, `${cmd}.exe`)]
        : [path.join(h, '.local', 'bin', cmd), path.join(h, `.${cmd}`, 'bin', cmd), `/opt/homebrew/bin/${cmd}`, `/usr/local/bin/${cmd}`];
      const all = [...found, ...extra.filter((p) => existsSync(p))];
      if (!WIN) return all[0] || null;
      return all.find((p) => /\.exe$/i.test(p)) || all.find((p) => /\.(cmd|bat)$/i.test(p)) || null;
    },
    async run(cmd, args, { cwd, stdin, unset = [], signal, timeout } = {}) {
      const childEnv = { ...env, NO_COLOR: '1' }; for (const k of unset) delete childEnv[k];
      const opts = { cwd: cwd || tmpdir(), env: childEnv, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] };
      // Windows cannot start .cmd files directly, so they go through cmd.exe with every argument quoted.
      const viaCmd = WIN && /\.(cmd|bat)$/i.test(cmd);
      const child = viaCmd
        ? spawn(env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${[cmd, ...args].map(quoteForCmd).join(' ')}"`], { ...opts, windowsVerbatimArguments: true })
        : spawn(cmd, args, { ...opts, detached: !WIN });
      const kill = () => { if (child.exitCode !== null || !child.pid) return; if (WIN) execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {}); else { try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill('SIGTERM'); } } };
      let timer; if (timeout) timer = setTimeout(kill, timeout);
      signal?.addEventListener('abort', kill, { once: true }); if (signal?.aborted) kill();
      let stderr = '', failed = null;
      child.stderr.setEncoding('utf8').on('data', (d) => { stderr = (stderr + d).slice(-8000); });
      child.stdin.on('error', () => {}); child.stdin.end(stdin || '');
      const done = new Promise((resolve) => { child.on('error', (e) => { failed = e; resolve({ code: -1, stderr: e.message }); }); child.on('close', (code) => resolve({ code, stderr })); }).finally(() => { clearTimeout(timer); signal?.removeEventListener('abort', kill); });
      async function* lines() {
        let buf = ''; child.stdout.setEncoding('utf8');
        try { for await (const d of child.stdout) { buf += d; let nl; while ((nl = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, nl).replace(/\r$/, ''); buf = buf.slice(nl + 1); if (l) yield l; } } if (buf.trim()) yield buf; } catch (e) { if (!failed && !signal?.aborted) throw e; } finally { kill(); }
      }
      return { lines: lines(), done, kill };
    },
    /** Opens a visible terminal window that runs one command and stays open. */
    async terminal(command) {
      const tries = WIN ? [[env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"start "Strum" cmd.exe /k ${command}"`], { windowsVerbatimArguments: true, windowsHide: true }]]
        : platform() === 'darwin' ? [['osascript', ['-e', `tell application "Terminal" to do script ${JSON.stringify(command)}`, '-e', 'tell application "Terminal" to activate']]]
          : [['x-terminal-emulator', ['-e', 'bash', '-c', `${command}; exec bash`]], ['gnome-terminal', ['--', 'bash', '-c', `${command}; exec bash`]], ['konsole', ['-e', 'bash', '-c', `${command}; exec bash`]], ['xterm', ['-e', 'bash', '-c', `${command}; exec bash`]]];
      for (const [c, a, o] of tries) { const ok = await new Promise((resolve) => { const p = spawn(c, a, { cwd: homedir(), detached: true, stdio: 'ignore', ...o }); p.once('error', () => resolve(false)); p.once('spawn', () => { p.unref(); resolve(true); }); }); if (ok) return; }
      throw new Error(`Could not open a terminal window. Open one yourself and run: ${command}`);
    },
    async tempDir() {
      const dir = await fs.mkdtemp(path.join(tmpdir(), 'strum-'));
      return { path: dir, join: (n) => path.join(dir, n), write: (n, { text, base64 }) => fs.writeFile(path.join(dir, n), base64 ? Buffer.from(base64, 'base64') : text), remove: () => fs.rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {}) };
    },
    async listDir(dir) { const names = await fs.readdir(dir); const rows = await Promise.all(names.map(async (n) => ({ n, t: (await fs.stat(path.join(dir, n)).catch(() => null))?.mtimeMs || 0 }))); return rows.sort((a, b) => a.t - b.t).map((r) => r.n); },
    readBase64: async (p) => (await fs.readFile(p)).toString('base64'),

    /* ---------- Saved things ---------- */
    store: {
      async get(name) { try { return JSON.parse(await fs.readFile(path.join(dataDir, `${name}.json`), 'utf8')); } catch { return null; } },
      async set(name, value, { secret = false } = {}) { await fs.mkdir(dataDir, { recursive: true }); const p = path.join(dataDir, `${name}.json`), t = `${p}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`; await fs.writeFile(t, JSON.stringify(value), { mode: secret ? 0o600 : 0o644 }); await fs.rename(t, p); },
      async remove(name) { await fs.rm(path.join(dataDir, `${name}.json`), { force: true }); },
    },
    files: {
      async write(id, rel, bytes) { const p = fileOf(id, rel); await fs.mkdir(path.dirname(p), { recursive: true }); await fs.writeFile(p, bytes); },
      async read(id, rel) { return new Uint8Array(await fs.readFile(fileOf(id, rel))); },
      async removeAll(id) { await fs.rm(fileOf(id, '.'), { recursive: true, force: true }); },
      /** Copies a finished result to a normal folder the person can open. */
      async publish(session, run, custom) {
        const dir = folderFor(session, custom);
        if (!run.result.files.length) return null;
        await fs.mkdir(dir, { recursive: true });
        for (const f of run.result.files) { const to = inside(dir, f); await fs.mkdir(path.dirname(to), { recursive: true }); await fs.copyFile(fileOf(session.id, f), to); }
        const words = run.result.text.replace(/\{\{file:([^}]+)\}\}/g, '($1)').trim();
        if (words) await fs.writeFile(path.join(dir, 'answer.md'), words);
        return dir;
      },
    },
    outputHome: (custom) => custom || outDir,
    folderFor: (session, custom) => folderFor(session, custom),
    reveal(p) { const [c, a] = WIN ? ['explorer.exe', [p]] : platform() === 'darwin' ? ['open', [p]] : ['xdg-open', [p]]; spawn(c, a, { detached: true, stdio: 'ignore' }).on('error', () => {}).unref(); },
  };
  function folderFor(session, custom) {
    const d = new Date(session.createdAt); const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const name = session.title.replace(/[^\p{L}\p{N} _-]+/gu, '').replace(/\s+/g, ' ').trim().slice(0, 48).trim() || 'Untitled';
    return path.join(custom || outDir, `${day} ${name} ${session.id.slice(-3)}`);
  }
  return host;
}

/** Quotes one argument for cmd.exe running a .cmd file. */
export function quoteForCmd(arg) {
  if (/^[\w.:\\/=,-]+$/.test(arg)) return arg;
  // A lone % is left as it is: on a command line, unlike in a batch file, doubling it would send two.
  return `"${String(arg).replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
}
export { readFiles, isText };
