#!/usr/bin/env node
// Starts Strum and opens its window. Options: --port 4747, --no-open, --quit

import { spawn, execFileSync } from 'node:child_process';
import { promises as fs, existsSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (Number(process.versions.node.split('.')[0]) < 20) { console.error(`Strum needs Node 20 or newer. This is ${process.version}. Get it from https://nodejs.org`); process.exit(1); }
const { startServer } = await import('../server/server.mjs');

const args = process.argv.slice(2); const has = (f) => args.includes(f); const val = (f) => (has(f) ? args[args.indexOf(f) + 1] : null);
const home = path.join(homedir(), '.strum'), note = path.join(home, 'running.json');
const alive = async () => { try { const r = JSON.parse(await fs.readFile(note, 'utf8')); const res = await fetch(r.url, { redirect: 'manual', signal: AbortSignal.timeout(1500) }); return res.status === 302 ? r : null; } catch { return null; } };

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), { version } = JSON.parse(await fs.readFile(path.join(dir, 'package.json'), 'utf8'));
let old = await alive();
// A newer copy takes over from an older one that is still running in the background.
if (old && !has('--quit') && (old.dir !== dir || old.version !== version)) { try { process.kill(old.pid); await new Promise((r) => { setTimeout(r, 500); }); } catch { /* already gone */ } old = null; }
if (has('--quit')) { if (old) { try { process.kill(old.pid); } catch { /* already gone */ } console.log('Strum has stopped.'); } else console.log('Strum was not running.'); process.exit(0); }
if (old && !val('--port')) { console.log('Strum is already running. Opening its window.'); if (!has('--no-open')) openWindow(old.url); process.exit(0); }

const wanted = Number(val('--port')) || 4747; let app;
const onIdle = has('--no-open') ? undefined : () => bye();
try { app = await startServer({ port: wanted, onIdle }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; app = await startServer({ port: 0, onIdle }); }
await fs.mkdir(home, { recursive: true }); await fs.writeFile(note, JSON.stringify({ pid: process.pid, url: app.url, dir, version }), { mode: 0o600 });
console.log(`Strum is running.\n\n  ${app.url}\n\nKeep this open while you use it. Press Ctrl+C to stop.`);
if (!has('--no-open')) openWindow(app.url);
async function bye() { await app.close().catch(() => {}); await fs.rm(note, { force: true }); process.exit(0); }
process.on('SIGINT', bye); process.on('SIGTERM', bye);

/** A plain window without tabs or an address bar, using a browser that is already installed. */
function openWindow(url) {
  const go = (cmd, a, opts = {}) => { const c = spawn(cmd, a, { detached: true, stdio: 'ignore', ...opts }); c.on('error', () => {}); c.unref(); };
  const flags = [`--app=${url}`, '--window-size=1320,900'];
  if (platform() === 'win32') {
    const roots = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean);
    const found = roots.flatMap((r) => [path.join(r, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), path.join(r, 'Google', 'Chrome', 'Application', 'chrome.exe')]).find((p) => existsSync(p));
    if (found) return go(found, flags);
    return go('rundll32.exe', ['url.dll,FileProtocolHandler', url]);
  }
  if (platform() === 'darwin') { const mac = ['Google Chrome', 'Microsoft Edge', 'Brave Browser'].find((n) => existsSync(`/Applications/${n}.app`)); return mac ? go('open', ['-na', mac, '--args', ...flags]) : go('open', [url]); }
  for (const c of ['google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge']) { try { execFileSync('which', [c], { stdio: 'ignore' }); return go(c, flags); } catch { /* try the next one */ } }
  return go('xdg-open', [url]);
}
