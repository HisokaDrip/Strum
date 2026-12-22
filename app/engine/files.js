// Files that models hand back: reading them out of a reply, fitting them together, packing them up.

const TYPES = {
  html: 'text/html', htm: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', json: 'application/json',
  ts: 'text/plain', tsx: 'text/plain', jsx: 'text/plain', py: 'text/plain', md: 'text/markdown', txt: 'text/plain', csv: 'text/csv',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', pdf: 'application/pdf',
  xml: 'text/plain', yml: 'text/plain', yaml: 'text/plain', sh: 'text/plain', bat: 'text/plain', ps1: 'text/plain', sql: 'text/plain',
  mp3: 'audio/mpeg', wav: 'audio/wav', mp4: 'video/mp4', webm: 'video/webm',
};
const EXT_FOR = { html: 'html', css: 'css', javascript: 'js', js: 'js', jsx: 'jsx', typescript: 'ts', ts: 'ts', tsx: 'tsx', python: 'py', py: 'py', json: 'json', svg: 'svg', bash: 'sh', sh: 'sh', sql: 'sql', markdown: 'md', md: 'md', java: 'java', kotlin: 'kt', swift: 'swift', rust: 'rs', go: 'go', c: 'c', cpp: 'cpp', 'c++': 'cpp', csharp: 'cs', cs: 'cs', php: 'php', ruby: 'rb', yaml: 'yml', yml: 'yml', toml: 'toml', powershell: 'ps1', batch: 'bat', csv: 'csv', xml: 'xml', dart: 'dart' };

export const extOf = (name) => (String(name).match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();
export const mimeOf = (name) => TYPES[extOf(name)] || 'text/plain';
export const isPicture = (name) => /^image\//.test(mimeOf(name));
export const isText = (name) => !/^(image\/(?!svg)|audio|video|application\/pdf)/.test(mimeOf(name));
export const langOf = (name) => ({ js: 'javascript', mjs: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript', py: 'python', htm: 'html', sh: 'bash', yml: 'yaml', md: 'markdown' }[extOf(name)] || extOf(name) || 'text');

/** A file name that can never leave its folder. */
export function safePath(name) {
  const parts = String(name).replace(/\\/g, '/').split('/').filter((s) => !/^[a-z]:$/i.test(s.trim())).map((s) => s.replace(/[<>:"|?*\u0000-\u001f]/g, '').trim()).filter((s) => s && s !== '.' && s !== '..');
  return parts.slice(-6).map((s) => s.replace(/[. ]+$/, '').slice(0, 80).replace(/^(con|prn|aux|nul|com\d|lpt\d)(?=\.|$)/i, '_$1')).filter(Boolean).join('/') || 'file.txt';
}

const looksLikeName = (s) => /^[\w@()\-./ ]{1,120}\.[a-z0-9]{1,8}$/i.test(s) && !/^\d+\.\d+$/.test(s);

/**
 * Reads fenced blocks. A block that names a file becomes a file; any other block stays in the text.
 * Understands ```html file=index.html, ```js src/app.js, ```css title="a.css", and a line above such as **index.html** or `index.html`:
 * @returns {{text:string, files:{path:string, content:string, lang:string}[]}} text has {{file:NAME}} where each file was.
 */
export function readFiles(reply, { nameLoose = false } = {}) {
  const lines = String(reply || '').split('\n');
  const out = [], files = [];
  const put = (path, content, lang) => {
    const clean = safePath(path);
    const old = files.findIndex((f) => f.path === clean);
    if (old >= 0) files[old] = { path: clean, content, lang }; else files.push({ path: clean, content, lang });
    out.push('', `{{file:${clean}}}`, '');
  };
  for (let i = 0; i < lines.length; i++) {
    const open = lines[i].match(/^(\s{0,3})(`{3,}|~{3,})\s*(.*)$/);
    if (!open) { out.push(lines[i]); continue; }
    const [, , fence, info] = open;
    const body = [];
    let j = i + 1, closed = false;
    for (; j < lines.length; j++) {
      const c = lines[j].match(/^\s{0,3}(`{3,}|~{3,})\s*$/);
      if (c && c[1][0] === fence[0] && c[1].length >= fence.length) { closed = true; break; }
      body.push(lines[j]);
    }
    const lang = (info.match(/^[\w+#.-]+/)?.[0] || '').toLowerCase();
    let name = info.match(/(?:file(?:name)?|path|title)\s*[=:]\s*(?:"([^"]+)"|'([^']+)'|(\S+))/i)?.slice(1).find(Boolean);
    if (!name) { const rest = info.replace(/^[\w+#-]+\s+/, '').trim(); if (rest !== info.trim() && looksLikeName(rest)) name = rest; else if (looksLikeName(info.trim()) && /\./.test(info)) name = info.trim(); }
    if (!name) {
      let k = out.length - 1; while (k >= 0 && !out[k].trim()) k--;
      const above = k >= 0 ? out[k].trim().replace(/^#+\s*/, '').replace(/^(?:file(?:name)?|path)\s*:\s*/i, '').replace(/[:*`]+$/g, '').replace(/^[*`]+/g, '').trim() : '';
      if (above && looksLikeName(above) && out[k].trim().length < 90) { name = above; out.length = k; }
    }
    if (!name && nameLoose && body.length > 14 && EXT_FOR[lang]) name = lang === 'html' ? 'index.html' : `${{ css: 'style', js: 'script', py: 'script', sh: 'script' }[EXT_FOR[lang]] || 'file'}.${EXT_FOR[lang]}`;
    if (name && closed) put(name, body.join('\n').replace(/\s+$/, '') + '\n', lang || langOf(name));
    else { out.push(lines[i], ...body); if (closed) out.push(lines[j]); }
    i = j;
  }
  return { text: out.join('\n').replace(/\n{3,}/g, '\n\n').trim(), files };
}

/* ---------- One page out of several files ---------- */

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Puts pictures, styles and scripts inside an HTML file so that it works on its own, for example in the preview.
 * @param {string} html
 * @param {(name:string)=>({dataUrl?:string,text?:string}|null)} get looks up a file from the same folder
 */
export function selfContained(html, names, get) {
  let out = html;
  const byLen = [...names].sort((a, b) => b.length - a.length);
  for (const name of byLen) {
    const ref = `(?:\\./|/)?${esc(name).replace(/ /g, '(?: |%20)')}(?:\\?[^"')\\s]*)?`;
    if (/\.css$/i.test(name)) out = out.replace(new RegExp(`<link\\b[^>]*href=["']${ref}["'][^>]*>`, 'gi'), () => { const t = get(name)?.text; return t == null ? '' : `<style>\n${t.replace(/<\/style/gi, '<\\/style')}\n</style>`; });
    if (/\.m?js$/i.test(name)) out = out.replace(new RegExp(`<script\\b([^>]*)\\bsrc=["']${ref}["']([^>]*)>\\s*</script>`, 'gi'), (_m, a, b) => { const t = get(name)?.text; const attrs = `${a} ${b}`.replace(/\b(?:defer|async)\b(?:=["'][^"']*["'])?/gi, '').trim(); return t == null ? '' : `<script ${attrs}>\n${t.replace(/<\/script/gi, '<\\/script')}\n</script>`; });
  }
  for (const name of byLen) {
    if (/\.(css|m?js|html?)$/i.test(name)) continue;
    const ref = `(?:\\./|/)?${esc(name).replace(/ /g, '(?: |%20)')}`;
    out = out.replace(new RegExp(`(["'(=]\\s*)${ref}(?=\\s*["') >,?#]|\\s\\d)`, 'g'), (all, lead) => { const d = get(name)?.dataUrl; return d ? lead + d : all; });
  }
  return out;
}

/* ---------- Bytes ---------- */

export const utf8 = (s) => new TextEncoder().encode(s);
export function toBase64(bytes) {
  let s = ''; const n = 0x8000;
  for (let i = 0; i < bytes.length; i += n) s += String.fromCharCode.apply(null, bytes.subarray(i, i + n));
  return btoa(s);
}
export function fromBase64(b64) {
  const s = atob(b64.replace(/\s+/g, '')); const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
/** What a picture really is, from its first bytes, whatever its name says. */
export function sniffPicture(bytes) {
  const b = bytes;
  if (b[0] === 0x89 && b[1] === 0x50) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'image/gif';
  if (b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57 && b[9] === 0x45) return 'image/webp';
  const head = new TextDecoder().decode(b.subarray(0, 300)).trimStart();
  if (/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)?(<!DOCTYPE svg[^>]*>\s*)?<svg/i.test(head)) return 'image/svg+xml';
  return null;
}

/* ---------- A plain .zip, without compression ---------- */

let table;
function crc32(b) {
  table ||= Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = table[(c ^ b[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
export function zip(files, when = new Date()) {
  const time = (when.getHours() << 11) | (when.getMinutes() << 5) | (when.getSeconds() >> 1);
  const date = ((when.getFullYear() - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate();
  const parts = [], dir = []; let at = 0;
  const head = (sig, fields) => { const size = fields.reduce((a, f) => a + f[0], 4); const v = new DataView(new ArrayBuffer(size)); v.setUint32(0, sig, true); let p = 4; for (const [n, x] of fields) { n === 4 ? v.setUint32(p, x, true) : v.setUint16(p, x, true); p += n; } return new Uint8Array(v.buffer); };
  for (const { path, bytes } of files) {
    const name = utf8(path), crc = crc32(bytes), n = bytes.length;
    const local = head(0x04034b50, [[2, 20], [2, 0x0800], [2, 0], [2, time], [2, date], [4, crc], [4, n], [4, n], [2, name.length], [2, 0]]);
    parts.push(local, name, bytes);
    dir.push(head(0x02014b50, [[2, 20], [2, 20], [2, 0x0800], [2, 0], [2, time], [2, date], [4, crc], [4, n], [4, n], [2, name.length], [2, 0], [2, 0], [2, 0], [2, 0], [4, 0], [4, at]]), name);
    at += local.length + name.length + n;
  }
  const size = dir.reduce((a, d) => a + d.length, 0);
  const all = [...parts, ...dir, head(0x06054b50, [[2, 0], [2, 0], [2, files.length], [2, files.length], [4, size], [4, at], [2, 0]])];
  const out = new Uint8Array(all.reduce((a, p) => a + p.length, 0)); let p = 0;
  for (const a of all) { out.set(a, p); p += a.length; }
  return out;
}
