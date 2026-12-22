import test from 'node:test';
import assert from 'node:assert/strict';
import { sketch, checkPlan, readJson, planFromSketch } from '../app/engine/plan.js';
import { readFiles, selfContained, safePath, zip, utf8 } from '../app/engine/files.js';
import { cleanSvg } from '../app/engine/engine.js';

const jobs = (s, g) => sketch(s, g).segments.map((x) => x.job).join('+');
test('the instant splitter reads ordinary requests', () => {
  for (const [s, want, g] of [
    ['do something with this code . generate this image . then do that', 'code+image'], ['what is the capital of france', 'chat'], ['Fix this bug in my python script', 'code'], ['make me a logo for my chai shop', 'image'],
    ['write a youtube script about hackers', 'write'], ['Write a python script that renames my photos', 'code'], ['Remove the background from this photo', 'edit', { images: 1 }], ['Plan a 3 day trip to Goa, check the weather this week, and make a poster for it', 'think+research+image'],
    ['what are people saying about the new iphone on X', 'social'], ['Build a landing page for a bakery with a hero picture', 'web+image'], ['summarize this pdf and draft an email to my professor', 'media+write', { files: 1 }], ['Make a snake game', 'web'], ['hi', 'chat'], ['', ''],
    ['can you code a discord bot and design its avatar', 'code+image'] ]) assert.equal(jobs(s, g), want, s);
});
test('segments always cover the text without gaps', () => { for (const s of ['Fix my code, then draw a cat and write a poem.', 'hello\n\nmake a logo\nwrite a tweet']) { const { segments } = sketch(s); assert.equal(segments[0].start, 0); assert.equal(segments.at(-1).end, s.length); for (let i = 1; i < segments.length; i++) assert.equal(segments[i].start, segments[i - 1].end); } });
test('it is quick enough to run on every key press', () => { const s = 'Fix my countdown script, paint a poster, write the invite. '.repeat(60); const t = performance.now(); for (let i = 0; i < 20; i++) sketch(s); assert.ok((performance.now() - t) / 20 < 12); });
test('messy planner replies are repaired or refused, never trusted', () => {
  assert.equal(checkPlan(readJson('no json here'), 'x'), null); assert.equal(checkPlan({ parts: [] }, 'x'), null); assert.equal(checkPlan({ parts: [{ job: 'nonsense' }] }, 'x'), null);
  const p = checkPlan({ solo: false, parts: [{ id: 'a', job: 'image', file: '../../evil.exe', needs: ['b'] }, { id: 'b', job: 'write', needs: ['a'] }, { id: 'c', job: 'image', file: 'evil.exe.png' }] }, 'the request');
  assert.ok(p.parts.every((x) => !x.file || /^[a-z0-9._-]+\.png$/.test(x.file))); assert.equal(new Set(p.parts.filter((x) => x.file).map((x) => x.file)).size, 2); assert.ok(!(p.parts[0].needs.length && p.parts[1].needs.length), 'the circle was broken'); assert.equal(p.parts[1].ask, 'the request');
  assert.equal(checkPlan({ parts: Array.from({ length: 9 }, () => ({ job: 'write', ask: 'x' })) }, 'x').parts.length, 5);
});
test('without a planner the sketch still gives a sensible plan', () => { const p = planFromSketch('Fix my countdown script, paint a poster for it, and write the invite message. Put it all on one page.'); assert.deepEqual(p.parts.map((x) => x.job), ['code', 'image', 'write', 'web']); assert.deepEqual(p.parts[3].needs, ['p1', 'p3']); });
test('files are read from replies in all the usual styles', () => {
  const r = readFiles('```html file=index.html\n<p>hi</p>\n```\n\n**style.css**\n```css\np{}\n```\n\n`src/app.js`:\n```js\n1\n```\n\n```bash\nnpm start\n```'); assert.deepEqual(r.files.map((f) => f.path), ['index.html', 'style.css', 'src/app.js']); assert.match(r.text, /npm start/);
  assert.equal(readFiles('```js file=a.js\nhalf').files.length, 0, 'an unfinished file is not saved'); assert.equal(readFiles('````md file=a.md\n```js\n1\n```\n````').files[0].content, '```js\n1\n```\n');
});
test('file names cannot escape their folder', () => { for (const [a, b] of [['../../etc/passwd', 'etc/passwd'], ['C:\\Windows\\a.txt', 'Windows/a.txt'], ['con.txt', '_con.txt'], ['...', 'file.txt'], ['a/./b/../c.js', 'a/b/c.js']]) assert.equal(safePath(a), b); });
test('a page and its files become one page', () => {
  const f = { 'style.css': 'b{background:url("p.png")}', 'app.js': 'x="p.png"; // </script>' }; const out = selfContained('<link rel=stylesheet href="style.css"><img src="p.png"><script src="./app.js" defer></script>', ['p.png', ...Object.keys(f)], (n) => (n === 'p.png' ? { dataUrl: 'data:,P' } : { text: f[n] }));
  assert.ok(!/href="style|src="p\.png|src="\.\/app/.test(out)); assert.equal(out.match(/data:,P/g).length, 3); assert.ok(out.includes('<\\/script>'));
});
test('drawings lose their scripts', () => { const s = cleanSvg('<svg onload="x()"><script>1</script><a href="javascript:1"><image href="http://evil/x.png"/></a><use href="#a"/></svg>'); assert.ok(!/script|onload|evil/.test(s)); assert.match(s, /xmlns=/); assert.match(s, /href="#a"/); });
test('the zip is well formed', () => { const z = zip([{ path: 'a.txt', bytes: utf8('hi') }]); assert.equal(z[0], 0x50); assert.equal(new DataView(z.buffer).getUint16(z.length - 12, true), 1); });
