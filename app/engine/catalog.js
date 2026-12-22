// Who the models are, what each job is, and who was best at it on 22 December 2026.
// These are only the starting values. rankings.js replaces the scores with live ones every day.

export const FAMILIES = {
  claude: { id: 'claude', name: 'Claude', maker: 'Anthropic', feed: 'anthropic/' },
  gpt: { id: 'gpt', name: 'GPT', maker: 'OpenAI', feed: 'openai/' },
  gemini: { id: 'gemini', name: 'Gemini', maker: 'Google', feed: 'google/' },
  grok: { id: 'grok', name: 'Grok', maker: 'xAI', feed: 'x-ai/' },
};
export const FAMILY_ORDER = ['claude', 'gpt', 'gemini', 'grok'];

// size: "large" is the strongest, "medium" is nearly as good and quicker, "small" is the quickest.
// price: US dollars per million tokens, only where a public list price was checked.
const m = (id, family, name, size, extra = {}) => ({ id, family, name, size, kind: 'text', sees: ['image', 'pdf'], price: null, ...extra });
const pic = (id, family, name, size, extra = {}) => ({ id, family, name, size, kind: 'image', sees: ['image'], price: null, ...extra });

export const MODELS = [
  m('claude-opus-5-6', 'claude', 'Claude Opus 5.6', 'large', { price: { in: 4, out: 20 } }),
  m('claude-fable-5-2', 'claude', 'Claude Fable 5.2', 'large', { price: { in: 8, out: 40 } }),
  m('claude-sonnet-5-6', 'claude', 'Claude Sonnet 5.6', 'medium'),
  m('claude-haiku-5-5', 'claude', 'Claude Haiku 5.5', 'small'),

  m('gpt-6.3-astra', 'gpt', 'GPT-6.3 Astra', 'large', { price: { in: 8, out: 40 }, sees: ['image', 'pdf', 'audio', 'video'] }),
  m('gpt-6.2-sol', 'gpt', 'GPT-6.2 Sol', 'medium', { price: { in: 2, out: 10 } }),
  m('gpt-6-luna', 'gpt', 'GPT-6 Luna', 'small'),
  pic('gpt-image-2.6-sunburst', 'gpt', 'GPT Image 2.6 Sunburst', 'large'),
  pic('gpt-image-2.6-flare', 'gpt', 'GPT Image 2.6 Flare', 'medium'),
  // The picture model that the Codex tool uses on a ChatGPT plan.
  pic('gpt-image-2', 'gpt', 'GPT Image 2', 'medium', { only: ['codex'] }),

  m('gemini-4-neon', 'gemini', 'Gemini 4 Neon', 'large', { price: { in: 3, out: 15 }, sees: ['image', 'pdf', 'audio', 'video'] }),
  m('gemini-helium', 'gemini', 'Gemini Helium', 'medium', { sees: ['image', 'pdf', 'audio', 'video'] }),
  m('gemini-3.8-flash', 'gemini', 'Gemini 3.8 Flash', 'small', { sees: ['image', 'pdf', 'audio', 'video'] }),
  pic('gemini-nano-banana-3', 'gemini', 'Nano Banana 3', 'large'),
  pic('gemini-nano-banana-2.1', 'gemini', 'Nano Banana 2.1', 'medium'),

  m('grok-4.7', 'grok', 'Grok 4.7', 'large', { sees: ['image'] }),
  m('grok-4.6', 'grok', 'Grok 4.6', 'medium', { sees: ['image'] }),
  m('grok-4.5', 'grok', 'Grok 4.5', 'medium', { price: { in: 2, out: 6 }, sees: ['image'] }),
  pic('grok-imagine-image-2.0', 'grok', 'Grok Imagine 2.0', 'large', { not: ['grok-cli'] }),
  // The picture model that the Grok tool uses on a Grok or X plan.
  pic('grok-imagine-image-quality', 'grok', 'Grok Imagine', 'large', { only: ['grok-cli'] }),
];

// Every job the app can give out. "does" finishes the sentence "Claude ...".
export const JOBS = {
  code: { id: 'code', short: 'code', name: 'Code', does: 'does the code', kind: 'text', about: 'change, fix, explain or write code and scripts' },
  web: { id: 'web', short: 'web pages', name: 'New web pages and apps', does: 'builds the page', kind: 'text', about: 'build a new web page, app screen, tool or game from nothing' },
  think: { id: 'think', short: 'hard thinking', name: 'Hard thinking', does: 'thinks it through', kind: 'text', about: 'maths, logic, plans, analysis, comparing options, decisions' },
  write: { id: 'write', short: 'writing', name: 'Writing', does: 'does the writing', kind: 'text', about: 'emails, stories, captions, scripts to read aloud, articles, translation' },
  research: { id: 'research', short: 'facts', name: 'Looking things up', does: 'looks it up', kind: 'text', tools: ['web'], about: 'facts, news, prices, anything that needs the live web' },
  social: { id: 'social', short: 'posts on X', name: 'What people say on X', does: 'checks X', kind: 'text', tools: ['x'], about: 'what is happening or being said on X (Twitter) right now' },
  image: { id: 'image', short: 'new pictures', name: 'New pictures', does: 'makes the picture', kind: 'image', about: 'make a new picture, logo, poster, photo or illustration' },
  edit: { id: 'edit', short: 'picture edits', name: 'Changing pictures', does: 'edits the picture', kind: 'image', about: 'change or combine pictures the user already has' },
  media: { id: 'media', short: 'reading files', name: 'Reading files', does: 'reads the file', kind: 'text', about: 'read a PDF, long document, recording, video or screenshot and report on it' },
  chat: { id: 'chat', short: 'quick answers', name: 'Quick questions', does: 'answers', kind: 'text', about: 'a short question or small talk' },
};

const S = {
  anthropic: { name: 'FrontierCode 2.0, published by Anthropic', url: 'https://www.anthropic.com/claude-opus-5-6-and-sonnet-5-6' },
  vals: { name: 'Vals web app test, reported by Digital Applied', url: 'https://www.digitalapplied.com/blog/claude-opus-5-6-vs-gpt-6-3-astra-vs-gemini-4-neon' },
  aa: { name: 'Artificial Analysis Intelligence Index 5.1', url: 'https://artificialanalysis.ai/' },
  arenaText: { name: 'Arena text votes, reported by Toolify', url: 'https://www.toolify.ai/learn/best-ai-models' },
  omni: { name: 'Artificial Analysis AA-Omniscience 1.1, reported by Digital Applied', url: 'https://www.digitalapplied.com/blog/claude-opus-5-6-vs-gpt-6-3-astra-vs-gemini-4-neon' },
  xai: { name: 'The only one with X search built in', url: 'https://docs.x.ai/' },
  aaImage: { name: 'Artificial Analysis picture votes', url: 'https://artificialanalysis.ai/image/leaderboard/text-to-image' },
  arenaEdit: { name: 'Arena picture editing votes, reported by Neurohive', url: 'https://neurohive.io/en/news/nano-banana-3-google-image-model/' },
  specs: { name: 'Reads PDF, audio and video, up to 1 million tokens', url: 'https://ai.google.dev/gemini-api/docs/models' },
  value: { name: 'Quick and low cost for its score', url: 'https://theairankings.com/best-ai-models/' },
};

// Best first. A score is there only where a source gave one.
export const SEED = {
  checked: '2026-12-22',
  jobs: {
    code: { source: S.anthropic, unit: '% of its fixes ready to merge', order: [['claude-opus-5-6', 57.6], ['claude-sonnet-5-6', 52.1], ['claude-fable-5-2', 50.2], ['gemini-4-neon', 46.2], ['gpt-6.3-astra', 44.1], ['gpt-6.2-sol', 43.8], ['gemini-helium', 37], ['grok-4.7'], ['grok-4.6']] },
    web: { source: S.vals, unit: '% of apps working', order: [['gpt-6.3-astra', 85.2], ['claude-opus-5-6'], ['gemini-4-neon'], ['claude-sonnet-5-6'], ['gpt-6.2-sol'], ['claude-fable-5-2'], ['grok-4.7'], ['grok-4.6']] },
    think: { source: S.aa, unit: 'points', order: [['claude-opus-5-6', 65], ['claude-fable-5-2', 62], ['gpt-6.3-astra', 61], ['gemini-4-neon', 59], ['claude-sonnet-5-6', 59], ['gemini-helium', 55], ['gpt-6.2-sol'], ['grok-4.7'], ['grok-4.6']] },
    write: { source: S.arenaText, unit: 'points in blind votes', order: [['gpt-6.3-astra', 1550], ['claude-opus-5-6'], ['claude-fable-5-2'], ['gemini-4-neon'], ['claude-sonnet-5-6'], ['gpt-6.2-sol'], ['grok-4.7'], ['gemini-helium'], ['grok-4.6']] },
    research: { source: S.omni, unit: '% wrong answers, lower is better', lower: true, order: [['gemini-4-neon', 6], ['claude-opus-5-6', 7], ['gpt-6.3-astra', 22], ['grok-4.7'], ['claude-sonnet-5-6'], ['gpt-6.2-sol'], ['gemini-helium'], ['grok-4.6']] },
    social: { source: S.xai, unit: '', order: [['grok-4.7'], ['grok-4.6'], ['grok-4.5']] },
    image: { source: S.aaImage, unit: 'points in blind votes', order: [['gpt-image-2.6-sunburst', 1266], ['gpt-image-2.6-flare', 1228], ['gemini-nano-banana-3', 1213], ['gemini-nano-banana-2.1', 1171], ['gpt-image-2'], ['grok-imagine-image-2.0'], ['grok-imagine-image-quality']] },
    edit: { source: S.arenaEdit, unit: 'points in blind votes', order: [['gemini-nano-banana-3', 1498], ['gpt-image-2.6-sunburst', 1491], ['gpt-image-2.6-flare', 1443], ['gemini-nano-banana-2.1', 1416], ['gpt-image-2'], ['grok-imagine-image-2.0'], ['grok-imagine-image-quality']] },
    media: { source: S.specs, unit: '', order: [['gemini-4-neon'], ['gpt-6.3-astra'], ['gemini-helium'], ['claude-opus-5-6'], ['claude-sonnet-5-6'], ['gpt-6.2-sol'], ['grok-4.7']] },
    chat: { source: S.value, unit: '', order: [['gpt-6.2-sol'], ['claude-sonnet-5-6'], ['gemini-helium'], ['grok-4.7'], ['grok-4.6'], ['claude-haiku-5-5'], ['gemini-3.8-flash'], ['gpt-6-luna']] },
  },
};

// The ways to reach the models. "plan" uses a subscription the person already pays for,
// through that company's own command-line tool. "key" is billed per use.
export const CONNECTIONS = {
  'claude-code': { id: 'claude-code', family: 'claude', pays: 'plan', name: 'Claude Code', plan: 'your Claude plan', cmd: 'claude', can: ['text', 'web'],
    install: 'npm install -g @anthropic-ai/claude-code', login: 'claude auth login' },
  codex: { id: 'codex', family: 'gpt', pays: 'plan', name: 'Codex', plan: 'your ChatGPT plan', cmd: 'codex', can: ['text', 'web', 'image', 'edit'],
    install: 'npm install -g @openai/codex', login: 'codex login' },
  'grok-cli': { id: 'grok-cli', family: 'grok', pays: 'plan', name: 'Grok', plan: 'your Grok or X plan', cmd: 'grok', can: ['text', 'web', 'x', 'image', 'edit'],
    install: 'npm install -g @xai-official/grok', login: 'grok login' },
  antigravity: { id: 'antigravity', family: 'gemini', pays: 'plan', name: 'Antigravity', plan: 'your Google plan', cmd: 'agy', can: ['text', 'web'], beta: true,
    install: { win32: 'powershell -c "irm https://antigravity.google/cli/install.ps1 | iex"' }, login: 'agy', site: 'antigravity.google' },
  anthropic: { id: 'anthropic', family: 'claude', pays: 'key', name: 'Anthropic key', env: ['ANTHROPIC_API_KEY'], can: ['text', 'web'], page: 'https://platform.claude.com/settings/keys', base: 'https://api.anthropic.com' },
  openai: { id: 'openai', family: 'gpt', pays: 'key', name: 'OpenAI key', env: ['OPENAI_API_KEY'], can: ['text', 'web', 'image', 'edit'], page: 'https://platform.openai.com/api-keys', base: 'https://api.openai.com/v1' },
  gemini: { id: 'gemini', family: 'gemini', pays: 'key', name: 'Gemini key', env: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'], can: ['text', 'web', 'image', 'edit', 'av'], page: 'https://aistudio.google.com/apikey', base: 'https://generativelanguage.googleapis.com/v1beta' },
  xai: { id: 'xai', family: 'grok', pays: 'key', name: 'xAI key', env: ['XAI_API_KEY'], can: ['text', 'web', 'x', 'image', 'edit'], page: 'https://console.x.ai', base: 'https://api.x.ai/v1' },
  openrouter: { id: 'openrouter', family: '*', pays: 'key', name: 'OpenRouter key', env: ['OPENROUTER_API_KEY'], can: ['text', 'web', 'image', 'edit'], page: 'https://openrouter.ai/settings/keys', base: 'https://openrouter.ai/api/v1' },
};

export const familyOf = (modelId) => {
  if (/^claude/.test(modelId)) return 'claude';
  if (/^(gemini|nano-banana)/.test(modelId)) return 'gemini';
  if (/^grok/.test(modelId)) return 'grok';
  return 'gpt';
};

/** "claude-opus-5-6" <-> "anthropic/claude-opus-5.6" */
export const toFeedId = (id) => {
  const f = familyOf(id);
  const name = f === 'claude' ? id.replace(/(\d)-(\d+)$/, '$1.$2') : id;
  return FAMILIES[f].feed + name;
};
export const fromFeedId = (feedId) => {
  const name = feedId.slice(feedId.indexOf('/') + 1);
  return name.startsWith('claude-') ? name.replace(/(\d)\.(\d+)$/, '$1-$2') : name;
};

/** The name without its version, so a newer release can take over its older sibling's place. */
export const lineage = (id) => id.replace(/\d+([.-]\d+)*/g, '#').replace(/-+$/, '');
export const versionOf = (id) => (id.match(/\d+/g) || []).map(Number);
export const isNewer = (a, b) => {
  const x = versionOf(a), y = versionOf(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
};
