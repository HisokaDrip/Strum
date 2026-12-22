// Records whole runs of the JavaScript engine against the stand-in servers: every request it sends, and the
// conversation and files that come out. The Rust engine must send and save the same.
// Run: node test/golden/engine.mjs (with a separate home folder, see saved.mjs)

import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHost } from '../../server/host-node.mjs';
import { Engine } from '../../app/engine/engine.js';
import { startMock, png } from '../mock-providers.mjs';

if (!process.env.STRUM_TEST_HOME || path.resolve(homedir()) !== path.resolve(process.env.STRUM_TEST_HOME)) { console.error('Set USERPROFILE (or HOME) and STRUM_TEST_HOME to the same empty folder first.'); process.exit(1); }

const ALL = ['anthropic', 'openai', 'gemini', 'xai'], VAR = { anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY', gemini: 'GEMINI_API_KEY', xai: 'XAI_API_KEY', openrouter: 'OPENROUTER_API_KEY' };
const BIG = 'Fix my countdown script, paint a poster for it, and write the invite message. Put it all on one page.';
const b64 = (t) => Buffer.from(t).toString('base64'), file = (name, mime, text) => ({ name, mime, base64: b64(text) }), photo = (name) => ({ name, mime: 'image/png', base64: png().toString('base64') });
const run = (prompt, more = {}, of) => ({ do: 'run', req: { prompt, ...more }, of }), redo = (of, part, model) => ({ do: 'redo', of, part, model });
const down = (...models) => models.map((model) => ({ model, status: 500, message: 'down' }));
const PLANNERS = down('gpt-6-luna', 'gemini-3.8-flash', 'claude-haiku-5-5', 'grok-4.6');

// name, steps, and what is different from the usual: keys, settings, rules
const SCENES = [
  ['a question', [run('what is the capital of france')]],
  ['a mixed request', [run(BIG)]], ['one model on purpose', [run(BIG, { mode: 'one' }), run('hello', { mode: 'one' }, 0)]], ['quick', [run(BIG, { priority: 'quick' })]], ['balanced', [run(BIG, { priority: 'balanced' })]], ['split on purpose', [run('write a poem about rain', { mode: 'split' })]],
  ['no planner answers', [run(BIG), run('Draw a cat and write a poem about it')], { rules: PLANNERS }],
  ['a picture with a description', [run('make me a logo for my chai shop')], { settings: { describe: true }, wait: 300 }],
  ['the picture model is at its limit', [run('make me a logo for my chai shop')], { rules: [{ who: 'openai', path: '/images', status: 429, message: 'Too many requests' }] }],
  ['no picture at all', [run(BIG)], { rules: [{ path: '/images', status: 500, message: 'down' }, ...down('gemini-nano-banana-3', 'gemini-nano-banana-2.1')] }],
  ['the first two fail', [run('Fix this bug in my python script')], { rules: [{ who: 'anthropic', path: '/messages', status: 529, message: 'Overloaded' }, { who: 'openai', path: '/responses', status: 404, message: 'no such model' }] }],
  ['nobody can', [run('Fix this bug in my python script')], { rules: [{ status: 500, message: 'down' }] }],
  ['a wrong key', [run('Fix this bug in my python script')], { keys: ['openai', 'gemini'], env: { ANTHROPIC_API_KEY: 'wrong' } }],
  ['one key only', [run('Fix my python script and write an email about it'), run('draw a picture of a kite'), run('draw a picture of a DRAW_ME kite'), run('SAY_NOTHING')], { keys: ['anthropic'] }],
  ['joined answers', [run('BLEND_ME find the latest scooter prices and compare which is best')]],
  ['follow-ups', [run(BIG), run('Fix the code so the title is bigger', {}, 0), run('Change the background of the poster image to night', {}, 0), run('BLEND_ME what about it?', {}, 0)]],
  ['attached files', [run('Remove the background from this photo', { attachments: [photo('me.png'), photo('me.png')] }), run('', { attachments: [file('../notes ü.txt', 'text/plain', 'some notes'), file('a.py', '', 'print("```")\n\n'), file('b.pdf', 'application/pdf', '%PDF')] }), run('what is said in this recording?', { attachments: [file('talk.mp3', 'audio/mpeg', 'ID3')] })]],
  ['a photo with one key', [run('Remove the background from this photo', { attachments: [photo('me.png')] })], { keys: ['openai'] }],
  ['the double check', [run(`${BIG} FIND_BUG`), run(BIG), run('why is the sky blue? FIND_WORDS')], { settings: { check: true } }],
  ['OpenRouter alone', [run(BIG)], { keys: ['openrouter'] }], ['posts on X', [run('what are people saying about the new iphone on X')]], ['nothing connected', [run('hello')], { keys: [] }],
  ['do it again', [run(BIG), redo(0, 'p3', 'gemini-4-neon'), redo(0, 'p1'), run('BLEND_ME find the latest scooter prices and compare which is best'), redo(3, 'p1', 'gpt-6.3-astra')]],
  ['pins, and a very long request', [run(`${BIG}\n${'word '.repeat(3000)}\n\`\`\`js\nconst x = 1;\n\`\`\``), run('Fix this bug in my python script')], { settings: { pins: { code: 'grok-4.7', chat: 'gpt-6.2-sol' }, prefer: 'key' } }],
];

const TIMES = ['startedAt', 'endedAt', 'createdAt', 'updatedAt', 'at'];
const scenes = [];
for (const [name, steps, { keys = ALL, settings = {}, rules = [], env = {}, wait = 0 } = {}] of SCENES) {
  const mock = await startMock({ delay: 0 }), root = await mkdtemp(path.join(tmpdir(), 'strum-golden-'));
  const vars = { ...Object.fromEntries(keys.map((k) => [VAR[k], 'good'])), ...env }, chosen = { autoRank: false, describe: false, ...settings };
  const host = createHost({ dataDir: path.join(root, 'data'), outDir: path.join(root, 'out'), env: { PATH: '/nowhere', ...mock.env, ...vars } });
  await host.store.set('settings', chosen); const engine = new Engine(host); await engine.start(); await engine.checking; mock.rules.push(...rules);
  const ids = [], results = [];
  for (const step of steps) {
    const from = mock.calls.length, old = ids[step.of];
    const got = step.do === 'run' ? await engine.run({ ...step.req, sessionId: old?.sessionId }) : await engine.redo({ ...old, partId: step.part, model: step.model });
    ids.push(got); await engine.wait(got.runId); if (wait) await new Promise((r) => setTimeout(r, wait));
    const s = await engine.session(got.sessionId), texts = {}, known = (k, v) => (TIMES.includes(k) && typeof v === 'number' ? 1 : typeof v === 'string' ? ids.reduce((t, x, i) => t.replaceAll(x.sessionId, `SESSION${i}`).replaceAll(x.runId, `RUN${i}`), v) : v);
    for (const f of Object.keys(s.files)) if (/^text|javascript|svg/.test(s.files[f].mime)) texts[f] = await engine.readText(s, f);
    const calls = mock.calls.slice(from).map(({ who, path: p, model, body }) => JSON.stringify({ who, path: p, model, body }).replace(/Today is [^.]*\./g, 'Today is DATE.')).sort();
    const folder = await readdir(host.folderFor(s)).catch(() => []);
    results.push({ session: JSON.parse(JSON.stringify(s, known)), texts, calls: calls.map((c) => JSON.parse(c)), folder: folder.sort() });
  }
  scenes.push({ name, vars, settings: chosen, rules, wait, steps, results }); await mock.close(); await rm(root, { recursive: true, force: true, maxRetries: 3 });
}
await writeFile(fileURLToPath(new URL('engine.json', import.meta.url)), `${JSON.stringify(scenes, null, 1)}\n`);
console.log(`${scenes.length} scenes, ${scenes.reduce((n, s) => n + s.results.length, 0)} runs, ${scenes.reduce((n, s) => n + s.results.reduce((m, r) => m + r.calls.length, 0), 0)} requests saved.`);
process.exit(0);
