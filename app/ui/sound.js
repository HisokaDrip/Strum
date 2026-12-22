// Every model has its own note, taken from a guitar in open D tuning, so any mix of them is a chord.
// You can hear who starts, who finishes, and when everything has come together.

const NOTE = { claude: 146.83, gpt: 220, gemini: 293.66, grok: 369.99 };
const PAN = { claude: -0.45, gpt: -0.15, gemini: 0.15, grok: 0.45 };
let ctx, out, on = true; const made = new Map();

function ready() {
  if (!on) return false;
  if (!ctx) {
    const C = window.AudioContext || window.webkitAudioContext; if (!C) return false;
    ctx = new C({ latencyHint: 'interactive' }); out = ctx.createGain(); out.gain.value = 0.32;
    const body = ctx.createBiquadFilter(); body.type = 'peaking'; body.frequency.value = 210; body.Q.value = 1.1; body.gain.value = 5;
    const air = ctx.createBiquadFilter(); air.type = 'highshelf'; air.frequency.value = 5200; air.gain.value = -7;
    const room = ctx.createConvolver(), n = Math.floor(ctx.sampleRate * 0.9), ir = ctx.createBuffer(2, n, ctx.sampleRate);
    for (let c = 0; c < 2; c++) { const d = ir.getChannelData(c); for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 3.4); }
    room.buffer = ir; const wet = ctx.createGain(); wet.gain.value = 0.11;
    out.connect(body); body.connect(air); air.connect(ctx.destination); air.connect(room); room.connect(wet); wet.connect(ctx.destination);
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return true;
}
/** A plucked string: a short burst of noise running round a delay line and losing its edge each time. */
function string(freq, seconds, soft) {
  const key = `${freq}|${seconds}|${soft}`; if (made.has(key)) return made.get(key);
  const sr = ctx.sampleRate, len = Math.floor(sr * seconds), buf = ctx.createBuffer(1, len, sr), d = buf.getChannelData(0);
  const period = sr / freq - 0.5, n = Math.floor(period), frac = period - n, loop = new Float32Array(n + 2);
  let low = 0; for (let i = 0; i < loop.length; i++) { low += (Math.random() * 2 - 1 - low) * (soft ? 0.24 : 0.5); loop[i] = low; }
  const spot = Math.max(1, Math.floor(n * 0.18)); const seed = loop.slice(); for (let i = 0; i < loop.length; i++) loop[i] = seed[i] - seed[(i + spot) % loop.length] * 0.85;
  const keep = Math.pow(0.001, 1 / (freq * (soft ? 2.6 : 3.4)));
  let p = 0, prev = 0; const size = loop.length;
  for (let i = 0; i < len; i++) { const a = loop[p], b = loop[(p + 1) % size]; const v = a + (b - a) * frac; const y = (v + prev) * 0.5 * keep; prev = v; d[i] = v * Math.min(1, i / 40) * Math.min(1, (len - i) / 3000); loop[(p + n) % size] = y; p = (p + 1) % size; }
  let peak = 0; for (let i = 0; i < len; i++) peak = Math.max(peak, Math.abs(d[i])); for (let i = 0; i < len; i++) d[i] /= peak || 1;
  made.set(key, buf); return buf;
}
function play(freq, { at = 0, gain = 0.5, pan = 0, seconds = 2.6, soft = false } = {}) {
  const s = ctx.createBufferSource(), g = ctx.createGain(), p = ctx.createStereoPanner ? ctx.createStereoPanner() : null; s.buffer = string(freq, seconds, soft); g.gain.value = gain;
  if (p) { p.pan.value = pan; s.connect(g); g.connect(p); p.connect(out); } else { s.connect(g); g.connect(out); } s.start(ctx.currentTime + at);
}
const f = (id) => NOTE[id] || 440;
export const sound = {
  set(v) { on = v; if (!v && ctx) ctx.suspend().catch(() => {}); },
  /** a model starts */ start(id, at = 0) { if (ready()) play(f(id), { at, gain: 0.5, pan: PAN[id] || 0 }); },
  /** a model finishes: the same note, an octave up and softer */ finish(id) { if (ready()) { play(f(id) * 2, { gain: 0.34, pan: PAN[id] || 0, soft: true, seconds: 2 }); } },
  /** everything is joined: all the strings together */ chord(ids) { if (ready()) { const list = ids.length > 1 ? ids : [...ids, ...ids]; list.map(f).sort((a, b) => a - b).forEach((x, i) => play(ids.length > 1 ? x : x * (i ? 1.5 : 1), { at: i * 0.045, gain: 0.46, pan: (i / Math.max(1, list.length - 1) - 0.5) * 0.7, seconds: 3.2 })); play(73.42, { gain: 0.3, seconds: 3.2 }); } },
  /** something failed: a muted string */ thud() { if (ready()) { play(110, { gain: 0.5, seconds: 0.16, soft: true }); play(92, { at: 0.11, gain: 0.5, seconds: 0.2, soft: true }); } },
  /** a finger across a string */ touch(id, force) { if (ready()) play(f(id), { gain: 0.12 + 0.3 * force, pan: PAN[id] || 0, soft: force < 0.5 }); },
};
