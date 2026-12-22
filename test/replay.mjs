// Plays an event stream through the screen's own code (app/engine/runstate.js) and prints the run it ends up with.
// The Rust tests use it to prove that the screen shows exactly what was saved. Input: one event per line.

import { createInterface } from 'node:readline';
import { reduce } from '../app/engine/runstate.js';

const runs = {}, files = {};
for await (const line of createInterface({ input: process.stdin })) {
  const e = JSON.parse(line);
  if (e.t === 'run') { runs[e.run.id] = e.run; Object.assign(files, e.files); }
  if (e.t === 'event') reduce(runs[e.runId], e.e);
  if (e.t === 'file') files[e.path] = e.file;
}
console.log(JSON.stringify({ runs: Object.values(runs), files }));
