// Who the models are, what each job is, and who was best at it on 22 December 2026.
// The facts themselves are in catalog.json. The screen reads them here and the Rust engine reads
// the same file (src/catalog.rs), so the two can never disagree. Change a model there, not here.
// These are only the starting values. rankings.js replaces the scores with live ones every day.

import data from './catalog.json' with { type: 'json' };

export const FAMILIES = data.families;
export const FAMILY_ORDER = data.familyOrder;

// size: "large" is the strongest, "medium" is nearly as good and quicker, "small" is the quickest.
// price: US dollars per million tokens, only where a public list price was checked.
// only / not: connections that are the only ones to have this model, or that do not have it. The picture
// models marked "only" are the ones that the Codex and Grok tools use on a plan.
export const MODELS = data.models;

// Every job the app can give out. "does" finishes the sentence "Claude ...".
export const JOBS = data.jobs;

// Best first. A score is there only where a source gave one.
export const SEED = data.seed;

// The ways to reach the models. "plan" uses a subscription the person already pays for,
// through that company's own command-line tool. "key" is billed per use.
export const CONNECTIONS = data.connections;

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
