import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRankings, prettyName, readFeed } from '../app/engine/rankings.js';
import { choices } from '../app/engine/router.js';
import { fromFeedId, toFeedId, lineage, isNewer } from '../app/engine/catalog.js';

const now = Math.floor(Date.now() / 1000);
const row = (id, { iq, code, web, out = 10, makes = ['text'], created = now - 9e5 } = {}) => ({ id, created, architecture: { output_modalities: makes }, pricing: { prompt: String(out / 5 / 1e6), completion: String(out / 1e6) },
  benchmarks: iq === undefined ? undefined : { artificial_analysis: { intelligence_index: iq, coding_agent_index: code ?? null, coding_index: null }, design_arena: web ? [{ arena: 'models', category: 'website', elo: web, rank: 1, win_rate: 60 }] : [] } });
const FEED = { data: [
  row('anthropic/claude-opus-5.6', { iq: 65, code: 71, web: 1400, out: 20 }), row('anthropic/claude-sonnet-5.6', { iq: 59, code: 66, web: 1370, out: 15 }),
  row('openai/gpt-6.3-astra', { iq: 61, code: 64, web: 1430, out: 40 }), row('openai/gpt-6.2-sol', { iq: 57, code: 60, web: 1350, out: 10 }), row('google/gemini-4-neon', { iq: 59, code: 61, web: 1390, out: 15 }),
  row('openai/gpt-6.4-astra', { iq: 68, out: 40 }), row('openai/gpt-6.4-astra:batch', { iq: 68 }), row('google/gemini-nano-banana-4', { makes: ['text', 'image'], out: 8 }), row('openai/gpt-realtime-9', { iq: 70 }), row('openai/gpt-oss-300b', { iq: 66 }),
  row('mistralai/mistral-9', { iq: 90 }), row('x-ai/grok-4.7', { iq: 54, code: 50, web: 1300, out: 6 }), row('google/gemini-5-xenon', { iq: 63, out: 18 }), row('google/gemini-1.5-old', { iq: 20, created: now - 7e7 }) ] };

test('names go both ways between the public list and each company', () => {
  assert.equal(toFeedId('claude-opus-5-6'), 'anthropic/claude-opus-5.6'); assert.equal(fromFeedId('anthropic/claude-opus-5.6'), 'claude-opus-5-6'); assert.equal(toFeedId('gpt-6.3-astra'), 'openai/gpt-6.3-astra'); assert.equal(fromFeedId('google/gemini-4-neon'), 'gemini-4-neon');
  assert.equal(lineage('gpt-6.3-astra'), lineage('gpt-6.4-astra')); assert.notEqual(lineage('gpt-6.3-astra'), lineage('gpt-6.3-sol')); assert.ok(isNewer('claude-opus-5-6', 'claude-opus-5-5')); assert.ok(!isNewer('gpt-6.3-astra', 'gpt-6.3-astra'));
  assert.equal(prettyName('gpt-6.4-astra'), 'GPT-6.4 Astra'); assert.equal(prettyName('claude-opus-6'), 'Claude Opus 6'); assert.equal(prettyName('gemini-nano-banana-4'), 'Nano Banana 4'); assert.equal(prettyName('grok-5'), 'Grok 5');
});

test('without the internet the built-in table is used and is complete', () => { const r = buildRankings(); assert.equal(r.live, false); for (const j of Object.values(r.jobs)) assert.ok(j.order.length >= 2 && j.source.name); });

test('live scores reorder the table, and brand new models join by themselves', () => {
  const r = buildRankings({ feed: FEED }); assert.equal(r.live, true);
  const top = (j) => r.jobs[j].order[0].id;
  assert.equal(top('think'), 'gpt-6.4-astra', 'the new top scorer leads'); assert.equal(r.models.find((m) => m.id === 'gpt-6.4-astra').name, 'GPT-6.4 Astra');
  assert.equal(r.jobs.code.order.find((o) => o.id === 'claude-opus-5-6').score, 71); assert.equal(r.jobs.code.order.find((o) => o.id === 'claude-opus-5-6').guess, false);
  assert.equal(r.jobs.code.order.find((o) => o.id === 'gpt-6.4-astra').guess, true, 'its code score is only an estimate so far');
  assert.equal(top('image'), 'gpt-image-2.6-sunburst'); const im = r.jobs.image.order.map((o) => o.id); assert.equal(im.indexOf('gemini-nano-banana-4') + 1, im.indexOf('gemini-nano-banana-3'), 'a newer version sits right above the one it replaces');
  assert.equal(top('write'), 'gpt-6.4-astra', 'it takes over from 6.3 where there is no live score'); assert.ok(r.models.some((m) => m.id === 'gemini-5-xenon'), 'a strong new family joins');
  for (const no of ['gpt-realtime-9', 'gpt-oss-300b', 'mistral-9', 'gemini-1.5-old']) assert.ok(!r.models.some((m) => m.id === no), no); assert.equal(readFeed(FEED).size, 10);
});

test('live picture votes replace the built-in picture order', () => {
  const r = buildRankings({ feed: FEED, aaImage: { data: [{ name: 'Nano Banana 3', slug: 'nano-banana-3', elo: 1301.4 }, { name: 'GPT Image 2.6 Sunburst (max)', slug: 'gpt-image-2-6-sunburst-max', elo: 1266 }, { name: 'GPT Image 2.6 Sunburst (low)', slug: 'x', elo: 1200 }, { name: 'FLUX 9', slug: 'flux-9', elo: 1400 }] } });
  assert.deepEqual(r.jobs.image.order.slice(0, 2), [{ id: 'gemini-nano-banana-3', score: 1301, guess: false }, { id: 'gpt-image-2.6-sunburst', score: 1266, guess: false }]);
});

test('best, balanced and quick pick different sizes, and a pinned model always wins', () => {
  const rankings = buildRankings(); const connections = ['anthropic', 'openai', 'gemini', 'xai'].map((id) => ({ id, status: 'ready' })); const pick = (job, more) => choices(job, { rankings, connections, ...more })[0].model.id;
  assert.equal(pick('code'), 'claude-opus-5-6'); assert.equal(pick('code', { priority: 'balanced' }), 'claude-sonnet-5-6'); assert.equal(pick('image', { priority: 'quick' }), 'gpt-image-2.6-flare'); assert.equal(pick('code', { settings: { pins: { code: 'grok-4.7' } } }), 'grok-4.7');
});

test('a plan is used before a paid key, unless the person prefers the key', () => {
  const rankings = buildRankings(); const connections = [{ id: 'anthropic', status: 'ready' }, { id: 'claude-code', status: 'ready' }];
  assert.equal(choices('code', { rankings, connections })[0].conn.id, 'claude-code'); assert.equal(choices('code', { rankings, connections, settings: { prefer: 'key' } })[0].conn.id, 'anthropic');
});
