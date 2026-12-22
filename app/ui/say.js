// Everything important is also said in words: to screen readers always, and out loud if the person wants it.
let spots, turn = 0, aloud = false, voiceBusy = null;
export function mountSay() { spots = [0, 1].map(() => { const d = document.createElement('div'); d.className = 'sr'; d.setAttribute('role', 'status'); d.setAttribute('aria-live', 'polite'); d.setAttribute('aria-atomic', 'true'); document.body.append(d); return d; }); document.addEventListener('say', (e) => say(e.detail)); }
export const setAloud = (v) => { aloud = v; if (!v) speechSynthesis?.cancel?.(); };
let queue = [], timer = null;
/** Messages that come close together are read as one, so nothing gets cut off. */
export function say(text) {
  if (!text) return; queue.push(text);
  timer ||= setTimeout(() => { const all = queue.join(' '); queue = []; timer = null; if (spots) { spots[turn].textContent = ''; turn = 1 - turn; spots[turn].textContent = all; } if (aloud) speak(all); }, 260);
}
export function speak(text, done) {
  if (!('speechSynthesis' in window)) return false;
  const clean = text.replace(/```[\s\S]*?```/g, ' Code left out. ').replace(/\{\{file:([^}]+)\}\}/g, ' File: $1. ').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/https?:\/\/\S+/g, 'link').replace(/[*_#>`|]+/g, ' ');
  const parts = clean.match(/[^.!?\n]+[.!?\n]*/g) || []; const chunks = []; for (const p of parts) { if (chunks.length && (chunks.at(-1) + p).length < 220) chunks[chunks.length - 1] += p; else chunks.push(p); }
  speechSynthesis.cancel(); voiceBusy = {}; const me = voiceBusy;
  chunks.forEach((c, i) => { const u = new SpeechSynthesisUtterance(c); u.lang = navigator.language || 'en'; if (i === chunks.length - 1) u.onend = () => { if (voiceBusy === me) { voiceBusy = null; done?.(); } }; speechSynthesis.speak(u); }); return true;
}
export const hush = () => { voiceBusy = null; if ('speechSynthesis' in window) speechSynthesis.cancel(); };
