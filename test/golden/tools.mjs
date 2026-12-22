// Records how the JavaScript version starts the four companies' tools and what it makes of the lines they print.
// No real tool is started: the "host" below only hands back canned lines. Run: node test/golden/tools.mjs

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as cli from '../../app/engine/providers/cli.js';

const PNG = 'iVBORw0KGgo=', PDF = 'JVBERi0=';
const FILES = [{ name: 'my "shot" é.png', mime: 'image/png', base64: PNG }, { name: 'c.pdf', mime: 'application/pdf', base64: PDF }, { name: 'd.txt', mime: 'text/plain', base64: 'aGk=' }];
const T = { model: 'm-1', system: 'Be kind.\nSecond line é', prompt: 'Hi é 🎸 "quoted" %PATH% & more' }, P = { prompt: 'a kite "é"', shape: '3:4' };
const ev = (event) => ({ type: 'stream_event', event }), item = (it, type = 'item.completed') => ({ type, item: it });
const say = (t) => ev({ type: 'content_block_delta', delta: { type: 'text_delta', text: t } }), begin = (t) => ev({ type: 'content_block_start', content_block: { type: t } });
const G = '$HOME/.codex/generated_images/t-1/', result = { type: 'result', subtype: 'success', usage: { input_tokens: 1, cache_read_input_tokens: 2, cache_creation_input_tokens: 3, output_tokens: 4 } };

// function, options, printed lines, what else happens: stderr, exit code, files the tool leaves behind
const CASES = [
  ['claudeCode', { ...T, files: FILES, tools: ['web'], effort: 'deep' }, [{ type: 'system', subtype: 'init' }, begin('thinking'), ev({ type: 'content_block_delta', delta: { type: 'thinking_delta' } }), begin('text'), say('One '), say('two 🎸'), begin('tool_use'), { type: 'user', tool_use_result: { results: [{ url: 'https://a.b/1' }, 'see https://a.b/2) and "http://c.d/é"'] } }, { type: 'user', message: { content: [{ type: 'tool_result', content: 'https://e.f/x\\n' }] } }, begin('text'), say('three'), result]],
  ['claudeCode', { ...T, effort: 'quick' }, ['not json', '', begin('text'), say('Hi'), { ...result, is_error: true, result: 'Claude AI usage limit reached|1798000000' }]], ['claudeCode', T, [{ type: 'result', subtype: 'error_max_turns', errors: ['a', 'b'] }]], ['claudeCode', T, [{ type: 'result', subtype: 'error_during_execution' }], { code: 1 }],
  ['claudeCode', T, [{ type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text: 'Not logged in · Please run /login' }] } }], { code: 1 }], ['claudeCode', T, [], { stderr: '\u001b[31mError: model m-1 not found\u001b[0m\n', code: 1 }], ['claudeCode', T, [], { code: 3 }], ['claudeCode', T, []], ['claudeCode', T, [say('Half an answer')], { stderr: 'broken pipe', code: 1 }],
  ['codexText', { ...T, files: FILES, tools: ['web'], effort: 'deep' }, [{ type: 'thread.started', thread_id: 't-1' }, { type: 'turn.started' }, item({ type: 'reasoning', text: 'x' }, 'item.started'), item({ type: 'web_search', results: [{ url: 'https://a.b', title: 'A' }, { title: 'none' }, { url: 'https://c.d' }] }), item({ type: 'web_search' }), item({ type: 'agent_message', text: 'First' }), item({ type: 'agent_message', text: '' }), item({ type: 'agent_message', text: 'Second' }), { type: 'turn.completed', usage: { input_tokens: 5, output_tokens: 6 } }]],
  ['codexText', { ...T, effort: 'quick' }, [{ type: 'error', message: 'Reconnecting' }, { type: 'turn.failed', error: { message: "You've hit your usage limit." } }], { code: 1 }], ['codexText', T, [{ type: 'error' }], { code: 1 }], ['codexText', T, [], { stderr: 'Not logged in', code: 1 }],
  ['codexImage', { ...P, files: FILES }, [{ type: 'thread.started', thread_id: 't-1' }, item({ type: 'agent_message', text: 'done' }), { type: 'turn.completed', usage: { input_tokens: 5, output_tokens: 6 } }], { leave: { [`${G}a.png`]: 'b2xk', [`${G}b.png`]: 'bmV3', [`${G}c.txt`]: 'eA==' } }], ['codexImage', { ...P, shape: 'auto' }, [{ type: 'turn.completed' }], { leave: { 'out.webp': 'd2VicA==' } }],
  ['codexImage', P, [{ type: 'thread.started', thread_id: 't-1' }, item({ type: 'agent_message', text: "I can't make that." }), { type: 'turn.completed' }]], ['codexImage', P, [item({ type: 'agent_message', text: 'done' }), { type: 'turn.completed' }]], ['codexImage', P, [{ type: 'turn.completed' }]],
  ['grokText', { ...T, files: FILES, tools: ['x', 'web'], effort: 'deep' }, [{ type: 'thought', data: 'x' }, { type: 'text', data: 'One' }, { type: 'tool_call' }, { type: 'tool_call_update', rawOutput: { a: 'https://x.com/1' } }, { type: 'tool_call_update', content: ['https://x.com/2'] }, { type: 'tool_call_update' }, { type: 'text', data: 'Two' }, { type: 'end', usage: { total_tokens: 10, output_tokens: 4 } }]],
  ['grokText', { ...T, effort: 'quick' }, [{ type: 'text', data: 'a' }, { type: 'end' }]], ['grokText', T, ['Error: Not authenticated. Run grok login', 'plain words'], { code: 1 }], ['grokText', T, [{ type: 'text', data: 'a' }, { type: 'error', message: 'rate limit' }]], ['grokText', { ...T, files: FILES.slice(1, 2) }, [{ type: 'text', data: 'read it' }]],
  ['grokImage', P, [{ type: 'tool_call' }, { type: 'tool_call_update', status: 'completed', rawOutput: { path: '$HOME/k.png' } }, { type: 'text', data: 'done' }, { type: 'end' }], { leave: { '$HOME/k.png': 'a2l0ZQ==' } }], ['grokImage', { ...P, shape: 'auto', files: FILES }, [{ type: 'tool_call_update', status: 'failed', rawOutput: { message: 'rate limit hit' } }, { type: 'end' }]],
  ['grokImage', P, [{ type: 'text', data: 'I will not' }, { type: 'end' }]], ['grokImage', P, [{ type: 'error', message: 'boom' }], { code: 1 }],
  ['antigravityText', { ...T, files: FILES, effort: 'deep' }, [{ event: 'step_update', step_update: { step_type: 'thinking' } }, { event: 'step_update', step_update: { step_type: 'agent_response', text_delta: 'Hi ' } }, { event: 'step_update', step_update: { step_type: 'agent_response', text_delta: 'there' } }, { event: 'result', result: { status: 'SUCCESS', response: 'Hi there', usage: { input_tokens: 1, output_tokens: 2, thinking_tokens: 3 } } }]],
  ['antigravityText', T, [{ event: 'result', result: { status: 'SUCCESS', response: 'All at once' } }]], ['antigravityText', T, [{ event: 'result', result: { status: 'ERROR', error: 'quota exceeded' } }]], ['antigravityText', T, [{ event: 'result' }], { stderr: 'authentication required', code: 1 }],
];
const CHECKS = [
  ['claude-code', '{"loggedIn":true,"subscriptionType":"max"}'], ['claude-code', 'note\n{\n "loggedIn": true\n}\n'], ['claude-code', '{"loggedIn":false}', '', 1], ['claude-code', 'nothing'],
  ['codex', 'Logged in using ChatGPT'], ['codex', '', 'Logged in using an API key'], ['codex', 'Not logged in', '', 1],
  ['grok-cli', 'Available models:\n  * grok-4.7 (default)\n  - grok-4.6\n'], ['grok-cli', 'Available models:\n'], ['grok-cli', 'You are not authenticated.\nAvailable models:\n * x'], ['antigravity', 'gemini-4-neon'], ['antigravity', 'Please sign in'], ['antigravity', 'x', '', 1], ['codex', null],
];

const CMD = { claudeCode: 'claude', codexText: 'codex', codexImage: 'codex', grokText: 'grok', grokImage: 'grok', antigravityText: 'agy' };
function hostFor({ lines = [], stderr = '', code = 0, leave = {}, ext = '.exe' }, sent) {
  const disk = {}, at = (...a) => a.join('/').replace(/\/+/g, '/');
  return {
    home: '$HOME', env: () => undefined, join: at, which: async (cmd) => (lines === null ? null : `BIN/${cmd}${ext}`),
    async run(path, args, { cwd, stdin, unset = [] }) {
      Object.assign(sent, { path, args, stdin: stdin ?? '', unset, cwd: !!cwd, files: Object.fromEntries(Object.entries(disk).map(([k, v]) => [k.replace('$DIR/', ''), v])) });
      for (const [k, v] of Object.entries(leave)) disk[k.startsWith('$') ? k : `$DIR/${k}`] = v;
      return { lines: (async function* () { yield* lines; })(), done: Promise.resolve({ code, stderr }) };
    },
    tempDir: async () => ({ path: '$DIR', join: (n) => `$DIR/${n}`, write: async (n, { text, base64 }) => { disk[`$DIR/${n}`] = base64 ?? Buffer.from(text).toString('base64'); }, remove: async () => {} }),
    async listDir(dir) { const l = Object.keys(disk).filter((k) => k.startsWith(`${dir}/`)).map((k) => k.slice(dir.length + 1)); if (!l.length) throw new Error('no such folder'); return l; },
    readBase64: async (p) => disk[p],
  };
}
const plain = (e) => (e ? { kind: e.kind ?? null, message: e.message } : null), printed = (lines) => lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).filter(Boolean);

const cases = [];
for (const [fn, options, raw, more = {}] of CASES) {
  const sent = {}, out = [], lines = printed(raw); let error = null;
  try { for await (const x of cli[fn]({ host: hostFor({ lines, ...more }, sent), path: `BIN/${CMD[fn]}.exe`, ...options })) out.push(x); } catch (e) { error = plain(e); }
  cases.push({ fn, options, lines, ...more, sent, out, error });
}
const checks = [];
for (const [id, text, stderr = '', code = 0] of CHECKS) { const sent = {}; checks.push({ id, text, stderr, code, got: await cli.checkTool(id, hostFor({ lines: text?.split('\n').filter(Boolean) ?? null, stderr, code }, sent)), sent }); }
writeFileSync(fileURLToPath(new URL('tools.json', import.meta.url)), `${JSON.stringify({ cases, checks }, null, 1)}\n`);
console.log(`${cases.length} calls and ${checks.length} checks saved, ${cases.filter((r) => r.error).length} of them with an error.`);
