// Lets the Node version save real conversations, made with the stand-in servers, into test/golden/saved.
// The Rust version must open these files and lose nothing. Run: node test/golden/saved.mjs
// It needs a separate home folder, because the Node host looks for the companies' tools in the home folder.

import { mkdtemp, rm, cp, readdir, readFile, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHost } from '../../server/host-node.mjs';
import { Engine } from '../../app/engine/engine.js';
import { startMock, png } from '../mock-providers.mjs';

if (!process.env.STRUM_TEST_HOME || path.resolve(homedir()) !== path.resolve(process.env.STRUM_TEST_HOME)) { console.error('Set USERPROFILE (or HOME) and STRUM_TEST_HOME to the same empty folder first.'); process.exit(1); }

const to = path.join(path.dirname(fileURLToPath(import.meta.url)), 'saved');
const mock = await startMock({ delay: 0 }), root = await mkdtemp(path.join(tmpdir(), 'strum-saved-')), dataDir = path.join(root, 'data');
const host = createHost({ dataDir, outDir: path.join(root, 'out'), env: { PATH: '/nowhere', ...mock.env, ANTHROPIC_API_KEY: 'good', GEMINI_API_KEY: 'good', XAI_API_KEY: 'good' } });
await host.store.set('settings', { autoRank: false, check: true, look: 'contrast', pins: { chat: 'gpt-6.2-sol' }, fromTheFuture: { keep: 'me' } });
const engine = new Engine(host); await engine.start(); await engine.checking; await engine.setKey('openai', 'good');
const go = async (req) => { const r = await engine.run(req); await engine.wait(r.runId); return r; };
const BIG = 'Fix my countdown script, paint a poster for it, and write the invite message. Put it all on one page.';

const a = await go({ prompt: `${BIG} FIND_BUG` }); await go({ sessionId: a.sessionId, prompt: 'Fix the code so the title is bigger' });
mock.rules.push({ who: 'openai', path: '/images', status: 429, message: 'Too many requests' }); await go({ sessionId: a.sessionId, prompt: 'make me a logo for my chai shop' }); mock.rules.length = 0;
await go({ prompt: 'BLEND_ME find the latest scooter prices and compare which is best' });
await go({ prompt: 'what is this?', attachments: [{ name: 'नोट.txt', mime: 'text/plain', base64: Buffer.from('नमस्ते').toString('base64') }, { name: 'me.png', mime: 'image/png', base64: png().toString('base64') }] });
// This title is cut through the middle of an emoji, which JavaScript saves as half a character.
await go({ prompt: `${'x'.repeat(69)}🎸 is what I typed` });
mock.rules.push({ who: 'anthropic', path: '/messages', hang: true }); const h = await engine.run({ prompt: 'Fix this bug in my python script' }); await new Promise((r) => setTimeout(r, 100)); const w = engine.wait(h.runId); engine.stop(h.runId); await w;
await new Promise((r) => setTimeout(r, 400));

// One conversation that was still going when the computer was switched off.
const file = path.join(dataDir, `session-${h.sessionId}.json`), s = JSON.parse(await readFile(file, 'utf8')); s.runs[0].status = 'running'; s.runs[0].endedAt = null; s.runs[0].parts[0].status = 'running'; await writeFile(file, JSON.stringify(s));
await rm(to, { recursive: true, force: true }); await cp(dataDir, to, { recursive: true }); await mock.close(); await rm(root, { recursive: true, force: true });
console.log((await readdir(to)).join('\n'));
