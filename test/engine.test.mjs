import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHost } from '../server/host-node.mjs';
import { Engine } from '../app/engine/engine.js';
import { startMock } from './mock-providers.mjs';

async function setup(keys, { settings = {}, extraEnv = {} } = {}) {
  const mock = await startMock({ delay: 1 });
  const root = await mkdtemp(path.join(tmpdir(), 'strum-test-'));
  const env = { PATH: '/nowhere', ...mock.env, ...Object.fromEntries(keys.map((k) => [{ anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY', gemini: 'GEMINI_API_KEY', xai: 'XAI_API_KEY', openrouter: 'OPENROUTER_API_KEY' }[k], 'good'])), ...extraEnv };
  const host = createHost({ dataDir: path.join(root, 'data'), outDir: path.join(root, 'out'), env });
  await host.store.set('settings', { autoRank: false, ...settings });
  const engine = new Engine(host); const events = []; engine.on((e) => events.push(e));
  await engine.start(); await engine.checking;
  return { mock, engine, events, host, root, async go(req) { const { sessionId, runId } = await engine.run(req); await engine.wait(runId); const s = await engine.session(sessionId); return { s, run: s.runs.find((r) => r.id === runId), sessionId, runId }; }, end: () => mock.close() };
}
const ALL = ['anthropic', 'openai', 'gemini', 'xai'];
const BIG = 'Fix my countdown script, paint a poster for it, and write the invite message. Put it all on one page.';

test('a simple question goes straight to one model, with no planning call', async () => {
  const t = await setup(ALL);
  const { run } = await t.go({ prompt: 'what is the capital of france' });
  assert.equal(run.status, 'done'); assert.equal(run.parts.length, 1); assert.equal(run.plan.solo, true); assert.equal(run.plan.by, 'instant');
  assert.equal(t.mock.calls.filter((c) => !c.path.endsWith('/models')).length, 1, 'exactly one request was made');
  assert.match(run.result.text, /^Hello from /); await t.end();
});

test('a mixed request is split, runs side by side, and comes back as one page with its picture', async () => {
  const t = await setup(ALL);
  const { s, run } = await t.go({ prompt: BIG });
  assert.equal(run.status, 'done', run.error);
  const who = Object.fromEntries(run.parts.filter((p) => p.role === 'work').map((p) => [p.job, p.modelName]));
  assert.deepEqual(who, { code: 'Claude Opus 5.6', image: 'GPT Image 2.6 Sunburst', write: 'GPT-6.3 Astra', web: 'GPT-6.3 Astra' });
  const page = run.parts.find((p) => p.job === 'web'), code = run.parts.find((p) => p.job === 'code'), pic = run.parts.find((p) => p.job === 'image');
  assert.ok(page.startedAt >= code.endedAt, 'the page waited for the code'); assert.ok(pic.startedAt < code.endedAt, 'the picture did not wait');
  assert.deepEqual([...run.result.files].sort(), ['countdown.js', 'index.html', 'poster.png']);
  assert.equal(s.files['poster.png'].mime, 'image/png'); assert.match(run.result.text, /\{\{file:index\.html\}\}/);
  assert.doesNotMatch(run.result.text, /\{\{file:poster\.png\}\}/, 'the picture is already on the page');
  const ask = t.mock.calls.find((c) => c.path.endsWith('/responses') && /Your part: Build the page/.test(JSON.stringify(c.body)));
  assert.match(JSON.stringify(ask.body), /poster\.png/); assert.match(JSON.stringify(ask.body), /Math\.max\(0/, 'the page builder was given the finished code');
  const saved = await readdir((await readdir(path.join(t.root, 'out'))).map((d) => path.join(t.root, 'out', d))[0]);
  assert.deepEqual(saved.sort(), ['answer.md', 'countdown.js', 'index.html', 'poster.png']); await t.end();
});

test('pictures get described in words', async () => {
  const t = await setup(ALL);
  const { sessionId } = await t.go({ prompt: 'make me a logo for my chai shop' });
  await new Promise((r) => setTimeout(r, 300));
  const s = await t.engine.session(sessionId); const f = Object.values(s.files)[0];
  assert.equal(f.described, true); assert.match(f.alt, /string lights/); await t.end();
});

test('when the best model fails, the next best takes over and the run says so', async () => {
  const t = await setup(ALL); t.mock.rules.push({ who: 'openai', path: '/images', status: 429, message: 'Too many requests' });
  const { run } = await t.go({ prompt: 'make me a logo for my chai shop' });
  assert.equal(run.status, 'done'); assert.equal(run.parts[0].modelName, 'Nano Banana 3'); assert.match(run.parts[0].notes.join(' '), /limit reached.*Nano Banana 3 took over/); await t.end();
});

test('a wrong key turns that connection off and moves on', async () => {
  const t = await setup(['openai', 'gemini'], { extraEnv: { ANTHROPIC_API_KEY: 'wrong' } });
  assert.equal(t.engine.conn('anthropic').status, 'problem');
  const { run } = await t.go({ prompt: 'Fix this bug in my python script' });
  assert.equal(run.status, 'done'); assert.equal(run.parts[0].family, 'gemini'); await t.end();
});

test('one key only: no splitting, and pictures are drawn as code', async () => {
  const t = await setup(['anthropic']);
  const a = await t.go({ prompt: 'Fix my python script and write an email about it' });
  assert.equal(a.run.parts.length, 1); assert.equal(a.run.plan.solo, true);
  t.mock.rules.length = 0;
  const b = await t.go({ prompt: 'draw a picture of a kite' });
  assert.equal(b.run.status, 'failed', 'the stand-in does not know how to draw'); assert.match(b.run.parts[0].notes[0], /No picture model is connected/); await t.end();
});

test('answers written by several models are joined into one', async () => {
  const t = await setup(ALL);
  const { run } = await t.go({ prompt: 'BLEND_ME find the latest scooter prices and compare which is best' });
  assert.equal(run.status, 'done'); assert.deepEqual(run.parts.map((p) => p.role), ['work', 'work', 'join']); assert.match(run.result.text, /Everything in one place/);
  assert.equal(run.parts[0].sources[0].url, 'https://example.com/g'); await t.end();
});

test('stop really stops', async () => {
  const t = await setup(ALL); t.mock.rules.push({ who: 'anthropic', path: '/messages', hang: true });
  const { sessionId, runId } = await t.engine.run({ prompt: 'Fix this bug in my python script' });
  await new Promise((r) => setTimeout(r, 120)); const wait = t.engine.wait(runId); t.engine.stop(runId); await wait;
  const run = (await t.engine.session(sessionId)).runs[0]; assert.equal(run.status, 'stopped'); assert.equal(run.parts[0].status, 'stopped'); assert.equal(t.engine.live.size, 0); await t.end();
});

test('a part can be done again by another model, and what depended on it is redone', async () => {
  const t = await setup(ALL); const { sessionId, runId, run } = await t.go({ prompt: BIG });
  const before = run.parts.find((p) => p.job === 'image').endedAt; const writer = run.parts.find((p) => p.job === 'write').id;
  await t.engine.redo({ sessionId, runId, partId: writer, model: 'gemini-4-neon' }); await t.engine.wait(runId);
  const again = (await t.engine.session(sessionId)).runs[0];
  assert.equal(again.status, 'done'); assert.equal(again.parts.find((p) => p.job === 'write').modelName, 'Gemini 4 Neon'); assert.equal(again.parts.find((p) => p.job === 'image').endedAt, before, 'the picture was left alone'); await t.end();
});

test('follow-ups know what came before', async () => {
  const t = await setup(ALL); const a = await t.go({ prompt: BIG });
  const b = await t.go({ sessionId: a.sessionId, prompt: 'Fix the code so the title is bigger' });
  const sent = JSON.stringify(t.mock.calls[t.mock.calls.length - 1].body); assert.match(sent, /Rooftop Friday/); assert.match(sent, /file=index\.html/); assert.equal(b.s.runs.length, 2);
  const c = await t.go({ sessionId: a.sessionId, prompt: 'Change the background of the poster image to night' });
  assert.equal(c.run.parts[0].job, 'edit'); assert.equal(c.run.parts[0].modelName, 'Nano Banana 3');
  const edit = t.mock.calls.findLast((x) => x.who === 'gemini' && x.body.generationConfig?.responseModalities); assert.ok(edit.body.contents[0].parts[0].inlineData, 'the earlier picture was sent along'); await t.end();
});

test('attached pictures reach the picture model through the edit address', async () => {
  const t = await setup(['openai']); const { png } = await import('./mock-providers.mjs');
  const { run } = await t.go({ prompt: 'Remove the background from this photo', attachments: [{ name: 'me.png', mime: 'image/png', base64: png().toString('base64') }] });
  assert.equal(run.status, 'done', run.error); assert.ok(t.mock.calls.some((c) => c.path.endsWith('/images/edits') && c.model === 'gpt-image-2.6-sunburst')); await t.end();
});

test('the double check repairs a real mistake and leaves good work alone', async () => {
  const t = await setup(ALL, { settings: { check: true } });
  const a = await t.go({ prompt: `${BIG} FIND_BUG` }); const chk = a.run.parts.find((p) => p.role === 'check');
  assert.equal(chk.status, 'done'); assert.notEqual(chk.family, 'gpt'); assert.match(chk.notes[0], /no title/); assert.match(await t.engine.readText(a.s, 'index.html'), /Fixed page/);
  const b = await t.go({ prompt: BIG }); assert.match(b.run.parts.find((p) => p.role === 'check').notes[0], /nothing to fix/); await t.end();
});

test('OpenRouter alone can do everything', async () => {
  const t = await setup(['openrouter']); const { run } = await t.go({ prompt: BIG });
  assert.equal(run.status, 'done', run.error); assert.ok(run.parts.every((p) => p.via === 'openrouter')); assert.equal(run.parts.find((p) => p.job === 'image').cost, 0.04);
  assert.ok(t.mock.calls.some((c) => c.model === 'anthropic/claude-opus-5.6')); await t.end();
});

test('social questions go to Grok with X search on', async () => {
  const t = await setup(ALL); const { run } = await t.go({ prompt: 'what are people saying about the new iphone on X' });
  assert.equal(run.parts[0].modelName, 'Grok 4.7'); assert.ok(t.mock.calls.at(-1).body.tools.some((x) => x.type === 'x_search')); assert.equal(run.parts[0].sources[0].title, 'Example A'); await t.end();
});

test('nothing connected gives a clear message', async () => {
  const t = await setup([]); const { run } = await t.go({ prompt: 'hello' }); assert.equal(run.status, 'failed'); assert.match(run.error, /Open Models and connect one/); await t.end();
});

test('keys are never sent to the screen and are stored for the owner only', async () => {
  const t = await setup([]); await t.engine.setKey('openai', 'good'); assert.equal(t.engine.conn('openai').status, 'ready');
  assert.doesNotMatch(JSON.stringify(t.engine.state()), /"key"/); assert.doesNotMatch(JSON.stringify(t.events), /"key":"good"/);
  assert.equal((await stat(path.join(t.root, 'data', 'keys.json'))).mode & 0o777, 0o600); assert.equal(JSON.parse(await readFile(path.join(t.root, 'data', 'keys.json'))).openai, 'good'); await t.end();
});
test.after(() => { const left = process.getActiveResourcesInfo().filter((x) => x !== 'TTYWrap' && x !== 'PipeWrap'); if (process.env.SHOW_LEFT) console.log('LEFT', left); });
