// Records what the JavaScript engine answers today, so that the Rust version can be held to the same results.
// Run: node test/golden/make.mjs     It only calls pure functions: no network, no programs, no saved data.

import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Everything that looks at the clock sees this moment.
const NOW = Date.parse('2026-12-22T12:00:00.000Z');
Date.now = () => NOW;

const { clauses, sketch, planFromSketch, plannerPrompt, readJson, checkPlan, solo } = await import('../../app/engine/plan.js');
const { choices, team, modelNameFor } = await import('../../app/engine/router.js');
const { buildRankings, prettyName, matchPicture } = await import('../../app/engine/rankings.js');
const { familyOf, toFeedId, fromFeedId, lineage, versionOf, isNewer, JOBS, MODELS } = await import('../../app/engine/catalog.js');
const { readFiles, safePath, mimeOf, isPicture, isText, langOf, extOf, sniffPicture } = await import('../../app/engine/files.js');
const { cleanSvg } = await import('../../app/engine/engine.js');
const { httpError, readEvents } = await import('../../app/engine/providers/shared.js');
const { cliError } = await import('../../app/engine/providers/cli.js');
const { quoteForCmd } = await import('../../server/host-node.mjs');

const HERE = path.dirname(fileURLToPath(import.meta.url));
const save = (name, value) => {
  const text = JSON.stringify(value, null, 1);
  if (/\\ud[89a-f][0-9a-f]{2}/i.test(text)) throw new Error(`${name} holds half a character, which Rust text cannot store. Change the example.`);
  writeFileSync(path.join(HERE, `${name}.json`), `${text}\n`);
};

/* ---------- Requests ---------- */

const G = { none: {}, picture: { images: 1 }, twoPictures: { images: 2 }, file: { files: 1 }, code: { files: 1, code: 1 }, made: { hasPicture: true }, mix: { images: 1, files: 2, code: 1 } };
const PROMPTS = [
  // the examples the existing tests use
  ['do something with this code . generate this image . then do that'], ['what is the capital of france'], ['Fix this bug in my python script'], ['make me a logo for my chai shop'],
  ['write a youtube script about hackers'], ['Write a python script that renames my photos'], ['Remove the background from this photo', 'picture'], ['Remove the background from this photo'],
  ['Plan a 3 day trip to Goa, check the weather this week, and make a poster for it'], ['what are people saying about the new iphone on X'], ['Build a landing page for a bakery with a hero picture'],
  ['summarize this pdf and draft an email to my professor', 'file'], ['Make a snake game'], ['hi'], [''], ['   '], ['can you code a discord bot and design its avatar'],
  ['Fix my code, then draw a cat and write a poem.'], ['hello\n\nmake a logo\nwrite a tweet'], ['Fix my countdown script, paint a poster for it, and write the invite message. Put it all on one page.'],
  ['BLEND_ME find the latest scooter prices and compare which is best'], ['draw a picture of a kite'], ['Fix my python script and write an email about it'], ['Change the background of the poster image to night', 'made'],
  ['Fix the code so the title is bigger'], ['write a poem about rain'], ['What does this error mean?', 'picture'],
  // the examples on the screen
  ['Build a one page site for a night market. Paint the hero picture and write the menu.'], ['What are people on X saying about electric bikes? Turn it into a 30 second video script.'], ['Compare the three biggest cloud providers for a small app, then draw the decision as a flow chart.'],
  ['Fix the bug in this script, paint a poster for my gig and write the invite. Then check what people on X say about it.'], ['I’m hosting a rooftop gig on Friday. Get the set times out of band.pdf, fix my countdown script, paint a poster and write the invite. Check if anyone on X is talking about it yet. Then put it all on one page.', 'code'],
  // one job each, said in different ways
  ['refactor this function so it is faster'], ['explain this regex: ^\\d+$'], ['write unit tests for the login api'], ['speed up my sql query'], ['why do I get a null pointer exception'], ['const x = 1; why is x undefined'], ['port this c++ class to rust'], ['#include <stdio.h> what does this do'],
  ['create a dashboard for my gym'], ['make a calculator'], ['design an app screen for a bank'], ['make me a portfolio site'], ['solve 3x + 4 = 19'], ['how many ways can 5 people sit in a row'], ['make a study plan for my exams'], ['pros and cons of buying a used car'], ['which is better, solar or wind'],
  ['translate this to French: good morning'], ['shorten this paragraph'], ['write a cover letter for a design job'], ['reword my bio'], ['write a screenplay for a short film about a lighthouse'], ['podcast script about sleep'],
  ['who won the match today'], ['cheapest flights to Tokyo this month'], ['best phone under 300'], ['look up the release date of the next Zelda'], ['fact-check this claim'], ['google the opening hours'], ['trending right now'], ['search twitter for reviews of the pixel'], ['plot y on the x axis'], ['tweets about the eclipse'],
  ['generate an icon of a fox'], ['a poster for a jazz night'], ['paint my cat as an astronaut'], ['draw up a contract'], ['draw conclusions from this report', 'file'], ['album art for a lofi record'], ['I want a wallpaper with mountains'],
  ['upscale these photos', 'twoPictures'], ['combine these pictures', 'twoPictures'], ['turn this photo into a cartoon', 'picture'], ['make my picture brighter', 'picture'], ['swap the sky in this photo', 'picture'], ['replace the logo in the image and write a caption', 'picture'], ['restyle this selfie as an oil painting', 'made'],
  ['transcribe this recording', 'file'], ['what is in this screenshot', 'picture'], ['read the contract and list the risks', 'file'], ['summarise the video', 'file'], ['tell me about it', 'file'], ['tell me about it', 'picture'], ['tell me about it', 'code'], ['tell me about it', 'mix'],
  // several jobs
  ['Research the history of tea, write a blog post, and generate a banner image'], ['find the weather in Pune and suggest what to wear'], ['Build a website for my cafe with a logo and write the copy'], ['1. fix the bug\n2. write the docs\n3. draw a diagram'], ['- draw a cat\n- draw a dog\n- write a story about both'],
  ['make a logo and a poster and a banner'], ['write a song; then make the cover art; finally build a page for it'], ['calculate the budget and make a table and draw a chart picture'], ['check the latest news, write a summary, translate it to Hindi, and make a thumbnail'],
  ['write a function that parses dates and also explain how it works'], ['make a poster with a picture of a tiger'], ['create an app with 3 images of cars'], ['Write a story! Draw it? Build a site…'], ['Please, can you make a game. Next, could you write its description.'],
  // code inside the request
  ['Fix this:\n```js\nfunction draw() { return "make a logo. write a poem"; }\n```\nthen write an email about it'], ['```python\nprint("hi")\n```'], ['```\nunfinished block. then draw a cat'], ['what is `a => b` in js'], ['</div> is missing somewhere'],
  // other alphabets, emoji, odd spaces, Windows line endings
  ['draw a 🐉 dragon and write a poem 🌧️ about it'], ['🎸🎸🎸 fix my code, then paint a poster 🎨. check the news 📰'], ['मेरे लिए एक logo बनाओ और एक email लिखो'], ['écris un poème, then draw a café picture'], ['İstanbul için bir poster, make a poster and write a tweet'], ['画一只猫 and write a story about it'],
  ['draw a cat\r\nwrite a poem\r\nfix my code'], ['draw\u00a0a\u00a0cat and\u00a0write a poem'], ['\ufeffmake a logo'], ['write a poem\u2028then draw a cat'], ['ma\u212ae a logo and \u017fketch a picture'], ['MAKE A LOGO AND WRITE A POEM'], ['naïve résumé: rewrite my résumé'],
  // long and strange
  ['word '.repeat(41).trim()], ['word '.repeat(40).trim()], ['Fix my countdown script, paint a poster, write the invite. '.repeat(12)], ['draw a cat. '.repeat(9)], ['make a logo, write a poem, fix my code, check the news, solve this, build a website, translate it'], ['...'], ['?!'], ['and then and then and then'], ['a. b. c. d.'],
  ['do the thing'], ['help'], ['make it better'], ['x'], ['and'], ['draw'], ['write'], ['email'], ['photo'], ['on x'], ['with a picture'], ['please make a picture with a poster with a logo'],
];

const rankings = buildRankings();
const ready = (...ids) => ids.map((id) => ({ id, status: 'ready' }));
const ALL_KEYS = ready('anthropic', 'openai', 'gemini', 'xai'), ALL_PLANS = ready('claude-code', 'codex', 'grok-cli', 'antigravity');
const TEAM = team({ rankings, connections: ALL_KEYS });

const plans = PROMPTS.map(([text, about = 'none']) => {
  const given = G[about];
  return { text, given, clauses: clauses(text), sketch: sketch(text, given), plan: planFromSketch(text, given) };
});
const askFor = ['what is the capital of france', PROMPTS[19][0], PROMPTS.find((p) => p[0].includes('🐉'))[0], PROMPTS.find((p) => p[0].includes('मेरे'))[0]];
const prompts = askFor.flatMap((text) => [
  { text, given: {}, earlier: '', team: TEAM }, { text, given: { names: ['band.pdf', 'me.png'] }, earlier: 'They asked: hi\nThey got: hello', team: team({ rankings, connections: ready('claude-code', 'codex') }) },
]).map((o) => ({ ...o, prompt: plannerPrompt(o.text, o) }));

const REPLIES = [
  'no json here', '', '{}', '{"parts":[]}', '{"parts":[{"job":"nonsense"}]}', '{"solo":true,"why":"Easy.","parts":[{"id":"a","title":"Answer it","job":"chat"}]}', 'Sure!\n```json\n{"solo":false,"why":"Two jobs","brief":"blue","finish":"blend","parts":[{"id":"a","job":"code","title":"Fix","ask":"Fix it","needs":[],},{"id":"b","job":"image","file":"a b.JPG","shape":"3:4","needs":["a"]}],}\n```\nDone.',
  'first {broken then {"parts":[{"job":"write","quote":"write a poem about rain"}]}', '{"parts":[{"job":"write","ask":"say \\"}\\" and {x}"}]}', '{"parts":[{"id":1,"job":"write","ask":"one"},{"id":2,"job":"web","ask":"two","needs":[1]}]}',
  '{"parts":[{"id":"a","job":"image","file":"../../evil.exe","needs":["b"]},{"id":"b","job":"write","needs":["a"]},{"id":"c","job":"image","file":"evil.exe.png"}]}', '{"parts":[{"id":"a","job":"image","file":"x.png"},{"id":"b","job":"image","file":"x.png"},{"id":"c","job":"image","file":"X.PNG"},{"id":"d","job":"edit","file":""}]}',
  '{"parts":[{"id":"a","job":"think","needs":["b"]},{"id":"b","job":"write","needs":["c"]},{"id":"c","job":"code","needs":["a","c","zzz","b"]}]}', JSON.stringify({ parts: Array.from({ length: 9 }, (_, i) => ({ id: `n${i}`, job: 'write', ask: `x${i}` })) }),
  '{"parts":[null,{"job":"write"},5,{"job":"code"}]}', '{"parts":[{"job":"write","title":"   ","ask":"  ","quote":" q "},{"job":"code","title":7,"ask":0,"needs":"a"}],"why":"","finish":"other","brief":null}', '{"solo":"true","parts":[{"job":"write"},{"job":"code"}]}', '[{"parts":[{"job":"chat"}]}]', '{"parts":{"job":"chat"}}',
  JSON.stringify({ why: 'w'.repeat(300), brief: 'b'.repeat(2000), parts: [{ job: 'write', title: 't'.repeat(90) }, { job: 'image', file: `${'f'.repeat(90)}.png`, shape: '2:1' }] }), '{"parts":[{"id":"a","job":"image","file":".hidden-.png"},{"id":"b","job":"image","file":"Ünï cödé.webp"},{"id":"c","job":"image","file":"dir\\\\sub/pic.svg"}]}',
  '{"parts":[{"job":"constructor"},{"job":"toString"}]}', '{"parts":[{"id":"a","job":"write"},{"id":"a","job":"code","needs":["a"]}]}', '{"parts":[{"job":"social","quote":"please can you check what X says about tea."},{"job":"media"}]}',
];
save('plan', {
  prompts: plans, planner: prompts, solo: [['chat', 'hi'], ['code', 'please fix it.'], ['web', 'one two three four five six seven eight', 'Because.']].map((a) => ({ args: a, plan: solo(...a) })),
  replies: REPLIES.map((reply) => { const json = readJson(reply); return { reply, json, plan: checkPlan(json, 'the whole request') }; }),
});

/* ---------- Who does what ---------- */

const LISTED = [{ id: 'anthropic', status: 'ready', models: ['claude-sonnet-5-6', 'claude-haiku-5-5-20261001'] }, { id: 'openai', status: 'ready', models: ['gpt-6.2-sol', 'gpt-image-2.6-flare'] }, { id: 'gemini', status: 'ready', models: [] }, { id: 'xai', status: 'off' }];
const WORLDS = {
  nothing: [], ...Object.fromEntries(['claude-code', 'codex', 'grok-cli', 'antigravity', 'anthropic', 'openai', 'gemini', 'xai', 'openrouter'].map((id) => [id, ready(id)])),
  allKeys: ALL_KEYS, allPlans: ALL_PLANS, everything: [...ALL_PLANS, ...ALL_KEYS, ...ready('openrouter')], twoPlans: ready('claude-code', 'codex'), planAndKey: ready('anthropic', 'claude-code'), googleBoth: ready('antigravity', 'gemini'), withRouter: ready('openrouter', 'anthropic'), listed: LISTED,
  signedOut: [{ id: 'claude-code', status: 'signin' }, { id: 'codex', status: 'missing' }, { id: 'openai', status: 'problem' }, { id: 'gemini', status: 'checking' }, ...ready('xai')], grokListed: [{ id: 'grok-cli', status: 'ready', models: ['grok-4.7'] }],
};
const WAYS = [{}, { priority: 'balanced' }, { priority: 'quick' }, { settings: { prefer: 'key' } }, { settings: { prefer: 'plan', pins: { code: 'grok-4.7', image: 'gemini-nano-banana-3', chat: 'claude-haiku-5-5', web: 'not-a-model' } } }, { av: true }, { priority: 'quick', settings: { pins: { code: 'gpt-6.3-astra' } } }, { fallback: false }, { skip: ['anthropic/claude-opus-5-6', 'claude-code/claude-opus-5-6', 'openai/gpt-6.3-astra', 'codex/gpt-6.3-astra'] }];
const brief = (list) => list.map((c) => [c.job, c.model.id, c.conn.id, c.insteadOf ?? null, modelNameFor(c.conn, c.model)]);
const route = (r) => Object.entries(WORLDS).flatMap(([world, connections]) => WAYS.map((way) => {
  const o = { ...way, rankings: r, connections, ...(way.skip ? { skip: new Set(way.skip) } : {}) };
  return { world, way, team: team(o), jobs: Object.fromEntries(Object.keys(JOBS).map((j) => [j, brief(choices(j, o))])) };
}));

/* ---------- Scores ---------- */

const sec = NOW / 1000;
const row = (id, { iq, code, web, out = 10, makes = ['text'], created = sec - 9e5 } = {}) => ({ id, created, architecture: { output_modalities: makes }, pricing: { prompt: String(out / 5 / 1e6), completion: String(out / 1e6) },
  benchmarks: iq === undefined ? undefined : { artificial_analysis: { intelligence_index: iq, coding_agent_index: code ?? null, coding_index: null }, design_arena: web ? [{ arena: 'models', category: 'website', elo: web, rank: 1, win_rate: 60 }] : [] } });
const FEED = { data: [
  row('anthropic/claude-opus-5.6', { iq: 65, code: 71, web: 1400, out: 20 }), row('anthropic/claude-sonnet-5.6', { iq: 59, code: 66, web: 1370, out: 15 }), row('openai/gpt-6.3-astra', { iq: 61, code: 64, web: 1430, out: 40 }), row('openai/gpt-6.2-sol', { iq: 57, code: 60, web: 1350, out: 10 }), row('google/gemini-4-neon', { iq: 59, code: 61, web: 1390, out: 15 }),
  row('openai/gpt-6.4-astra', { iq: 68, out: 40 }), row('openai/gpt-6.4-astra:batch', { iq: 68 }), row('google/gemini-nano-banana-4', { makes: ['text', 'image'], out: 8 }), row('openai/gpt-realtime-9', { iq: 70 }), row('openai/gpt-oss-300b', { iq: 66 }), row('mistralai/mistral-9', { iq: 90 }), row('x-ai/grok-4.7', { iq: 54, code: 50, web: 1300, out: 6 }), row('google/gemini-5-xenon', { iq: 63, out: 18 }), row('google/gemini-1.5-old', { iq: 20, created: sec - 7e7 }) ] };
const ODD = { data: [null, {}, { id: 5 }, { id: 'openai/gpt-7-nova' }, { id: 'openai/gpt-7-terra', created: '1790000000', pricing: { prompt: '-1', completion: '0' }, benchmarks: { artificial_analysis: { intelligence_index: '55.5' } } }, { id: 'spacexai/grok-5', created: sec, pricing: { prompt: '0.000000333', completion: '0.0000012345' }, benchmarks: { artificial_analysis: { intelligence_index: 51 }, design_arena: 0 } }, row('anthropic/claude-opus-5.7', { iq: 66.04, code: 72.25, out: 2 })] };
const VOTES = { data: [{ name: 'Nano Banana 3', slug: 'nano-banana-3', elo: 1301.4 }, { name: 'GPT Image 2.6 Sunburst (max)', slug: 'gpt-image-2-6-sunburst-max', elo: 1266 }, { name: 'GPT Image 2.6 Sunburst (low)', slug: 'x', elo: 1200 }, { name: 'FLUX 9', slug: 'flux-9', elo: 1400 }] };
const TABLES = { seed: {}, live: { feed: FEED }, odd: { feed: ODD }, empty: { feed: { data: [] } }, votes: { feed: FEED, aaImage: VOTES }, bothVotes: { aaImage: VOTES, aaEdit: VOTES }, fewVotes: { aaImage: { data: VOTES.data.slice(0, 1) } } };
const built = Object.fromEntries(Object.entries(TABLES).map(([k, input]) => [k, { input, table: buildRankings({ ...input, now: new Date(NOW) }) }]));
save('router', { worlds: WORLDS, seed: route(rankings), live: route(built.live.table) });
const IDS = [...MODELS.map((m) => m.id), 'claude-opus-6', 'claude-opus-5-5', 'gpt-6.4-astra', 'gpt-7', 'gemini-nano-banana-4', 'grok-5', 'nano-banana-9', 'o9-mini', 'claude-3-5-haiku-20241022', 'gpt-image-3-flare-max'];
save('rankings', {
  now: NOW, tables: built, names: IDS.map((id) => ({ id, family: familyOf(id), feed: toFeedId(id), back: fromFeedId(toFeedId(id)), lineage: lineage(id), version: versionOf(id), pretty: prettyName(id) })), newer: IDS.flatMap((a) => IDS.slice(0, 8).map((b) => [a, b, isNewer(a, b)])),
  pictures: ['GPT Image 2.6 Sunburst (max)', 'nano banana 3', 'Grok Imagine 2.0', 'gpt-image-2', 'FLUX 9', 'Gemini Nano Banana 2.1 fast', ''].map((label) => [label, matchPicture(label, new Map(MODELS.map((m) => [m.id, m])))]),
});

/* ---------- Files ---------- */

const DOCS = [
  '```html file=index.html\n<p>hi</p>\n```\n\n**style.css**\n```css\np{}\n```\n\n`src/app.js`:\n```js\n1\n```\n\n```bash\nnpm start\n```', '```js file=a.js\nhalf', '````md file=a.md\n```js\n1\n```\n````', '```css title="my file.css"\na{}\n```', "~~~py path='x/y.py'\nprint()\n~~~", '```js src/app.js\n1\n```', '```index.html\n<p>\n```',
  '### File: main.rs\n\n```rust\nfn main() {}\n```', '```1.5\nx\n```', 'text only', '', '```js file=a.js\n1\n```\nagain\n```js file=a.js\n2\n```', '```answer\nnew text\n```', '   ```js file=in.js\n x\n   ```', '    ```js file=four.js\n x\n    ```', '```js file=../../x.js\n1  \n\n\n```', 'a\r\n```js file=crlf.js\r\n1\r\n```\r\nb',
  `\`\`\`html\n${'<p>line</p>\n'.repeat(20)}\`\`\``, `\`\`\`python\n${'x = 1\n'.repeat(15)}\`\`\`\n\n\`\`\`go\n${'y\n'.repeat(15)}\`\`\``, `\`\`\`text\n${'z\n'.repeat(20)}\`\`\``, '```js file=🎸.js\n1\n```', 'Here is `config.yml`\n```yaml\na: 1\n```', '```\n\n```\n\n\n\n\nend', '**index.html**:\n\n\n```\n<b>\n```', '```svg filename: pic.svg\n<svg/>\n```',
];
const NAMES = ['../../etc/passwd', 'C:\\Windows\\a.txt', 'con.txt', '...', 'a/./b/../c.js', '', ' ', 'a<b>c?.txt', 'COM1', 'com1.log', 'console.txt', 'x'.repeat(100) + '.txt', '1/2/3/4/5/6/7/8.txt', 'trail. . .', 'café/naïve.txt', '🎸.txt', 'c:', 'D:/x/y.png', 'nul/aux/prn.js', 'a\u0001b.txt', 'UPPER.PNG', 'a.tar.gz', 'noext', 'x.svg', 'a.MP4', 'b.pdf', 'c.webm', 'd.tsx', 'e.htm', 'f.unknown', '.gitignore', 'a b.css', 'x.JPEG'];
const SVGS = ['<svg onload="x()"><script>1</script><a href="javascript:1"><image href="http://evil/x.png"/></a><use href="#a"/></svg>', '<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>', "<SVG viewBox='0 0 1 1' ONCLICK='a' ><foreignObject><div/></foreignObject></SVG>", '<svg><image xlink:href="data:image/png;base64,AA"/><a href = \' x\'>k</a></svg>', '<svg><script>\n1\n</script ><g onmouseover = "a\'b">é🎸</g></svg>'];
const HEADS = [[0x89, 0x50, 0x4e, 0x47], [0xff, 0xd8, 0xff], [0x47, 0x49, 0x46, 0x38], [...Buffer.from('RIFF1234WEBPVP8 ')], [...Buffer.from('<svg xmlns="x"/>')], [...Buffer.from('  <?xml version="1.0"?>\n<!-- a -->\n<!DOCTYPE svg PUBLIC "x">\n<svg/>')], [...Buffer.from('<html>')], [], [0x52, 0x49], [...Buffer.from('\ufeff<svg/>')]];
save('files', {
  read: DOCS.flatMap((doc) => [false, true].map((nameLoose) => ({ doc, nameLoose, got: readFiles(doc, { nameLoose }) }))),
  names: NAMES.map((name) => ({ name, safe: safePath(name), ext: extOf(name), mime: mimeOf(name), picture: isPicture(name), text: isText(name), lang: langOf(name) })), svgs: SVGS.map((svg) => [svg, cleanSvg(svg)]), heads: HEADS.map((h) => [h, sniffPicture(Uint8Array.from(h))]),
});

/* ---------- Errors, streams and quoting ---------- */

const HTTP = [[401, '{"error":{"message":"invalid x-api-key"}}'], [403, '{"error":{"message":"no permission"}}'], [403, 'nope'], [400, '{"error":{"message":"API key not valid. Please pass a valid API key."}}'], [402, '{}'], [429, '{"error":{"message":"You exceeded your current quota"}}'], [429, '{"error":{"message":"Too many requests"}}'], [404, '<html><h1>Not  found</h1></html>'], [400, '{"error":{"message":"The model gpt-9 does not exist"}}'], [400, '{"error":{"message":"blocked by content_policy"}}'], [500, ''], [529, '{"error":{"message":"overloaded"}}'], [418, '{"message":"teapot"}'], [400, '{"error":"plain text"}'], [400, '[{"error":{"message":"in a list"}}]'], [400, '{"error":{"metadata":{"raw":"from below"}}}'], [400, '{"error":{"code":7}}'], [400, 'null'], [400, '"just text"'], [400, `{"error":{"message":"${'m'.repeat(600)}"}}`], [400, `${'h'.repeat(600)}`], [400, '[]'], [400, '{"error":null,"message":"x"}'], [400, '5']];
const CLI = ['Not logged in', '\u001b[31mError: 401\u001b[0m', 'Please run /login', "You've hit your usage limit", 'HTTP 429', 'model claude-x not found', 'unknown model', 'Overloaded', '503', 'getaddrinfo ENOTFOUND api', 'fetch failed', '', null, 'line one\nline two\n\nline three\nline four', 'x'.repeat(500), 'exit code 3', 'invalid credentials', 'no valid credential', 'out of free credits', 'The model may not be used', 'unauthorised'];
const STREAMS = [['data: {"a":1}\n\n'], ['event: x\nda', 'ta: {"a":1}\n', '\ndata: [DONE]\n\n'], ['data: one\ndata: two\n\n'], [': keep\n\ndata: {"b":2}\r\n\r\n'], ['data: {"c":3}'], ['data:{"d":4}\n'], ['event: ping\n\ndata: 1\n\n'], ['data\n\n'], ['id: 4\nretry: 5\ndata:  two spaces\n\n'], ['data: {"e":"é🎸"}\r', '\n\r\n'], ['\n\n\n'], ['event: a\ndata: {"broken"\n\n']];
const streams = []; for (const chunks of STREAMS) { const out = []; for await (const e of readEvents((async function* () { yield* chunks; })())) out.push(e); streams.push({ chunks, out }); }
const ARGS = ['plain', 'a b', '', 'C:\\Program Files\\x', 'C:\\dir\\', 'say "hi"', 'back\\"slash', 'end\\', 'a&b|c', '100%', '%PATH%', 'approval_policy="never"', '--model', 'gpt-6.3-astra', 'WebSearch,WebFetch', 'é', 'a^b', 'tab\there'];
save('wire', {
  http: HTTP.map(([status, body]) => { const e = httpError(status, body, 'Acme'); return { status, body, kind: e.kind, message: e.message }; }), cli: CLI.map((text) => { const e = cliError('Tool', text, 'tool login'); return { text, kind: e.kind, message: e.message }; }), streams, args: ARGS.map((a) => [a, quoteForCmd(a)]),
});

/* ---------- The planner patterns themselves ---------- */

const source = readFileSync(path.join(HERE, "../../app/engine/plan.js"), "utf8");
const rules = new Function(`${source.slice(source.indexOf("const PIC"), source.indexOf("const KIND"))}; return rules;`)();
const cut = new Function(`return ${source.match(/const re = (\/.+\/gi);/)[1]}`)();
save("rules", { rules: rules.map(([job, weight, re]) => [job, weight, re.source, re.flags]), cut: cut.source });

const unique = new Set(PROMPTS.map((p) => p[0])).size;
console.log(`${PROMPTS.length} requests (${unique} different), ${Object.keys(WORLDS).length * WAYS.length * 2} router tables, ${DOCS.length * 2} replies with files, ${REPLIES.length} planner replies saved.`);
