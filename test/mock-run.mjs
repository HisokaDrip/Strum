// Runs the stand-in servers for the Rust tests. It takes one JSON command per line and answers each with one line:
// {"rules":[...]} sets how requests fail, {"calls":true} hands over the requests so far, {"scores":{feed,aa}} sets today's scores.

import { createInterface } from 'node:readline';
import { startMock, png } from './mock-providers.mjs';

const mock = await startMock({ delay: Number(process.argv[2] || 0) });
const say = (x) => process.stdout.write(`${JSON.stringify(x)}\n`);
say({ base: mock.base, env: mock.env, png: png().toString('base64') });
for await (const line of createInterface({ input: process.stdin })) {
  const c = JSON.parse(line);
  if (c.rules) mock.rules.splice(0, Infinity, ...c.rules);
  if (c.scores) { mock.server.feed = c.scores.feed; mock.server.aa = c.scores.aa; }
  say(c.calls ? mock.calls.map(({ who, path, model, headers, body }) => ({ who, path, model, headers, body })) : {});
}
process.exit(0);
