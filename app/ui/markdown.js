// Turns a model's Markdown into real elements. It never uses innerHTML: whatever a model writes stays text.
import { html } from '../vendor/ui.js';
import { lexer } from '../vendor/marked.js';
import { colour } from './highlight.js';

const okLink = (u) => (/^(https?:|mailto:)/i.test(u || '') ? u : null);
const plain = (s) => String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

function inline(tokens = []) {
  return tokens.map((t) => {
    switch (t.type) {
      case 'text': case 'escape': return t.tokens ? inline(t.tokens) : plain(t.text);
      case 'strong': return html`<strong>${inline(t.tokens)}</strong>`;
      case 'em': return html`<em>${inline(t.tokens)}</em>`;
      case 'del': return html`<del>${inline(t.tokens)}</del>`;
      case 'codespan': return html`<code>${plain(t.text)}</code>`;
      case 'br': return html`<br />`;
      case 'link': { const u = okLink(t.href); return u ? html`<a href=${u} target="_blank" rel="noopener noreferrer">${inline(t.tokens)}</a>` : inline(t.tokens); }
      case 'image': { const u = okLink(t.href); return u ? html`<a href=${u} target="_blank" rel="noopener noreferrer">${t.text || 'Picture'}</a>` : t.text; }
      default: return t.raw ?? '';
    }
  });
}
function block(t, ctx) {
  switch (t.type) {
    case 'space': case 'def': return null;
    case 'heading': { const H = `h${Math.min(6, t.depth + 2)}`; return html`<${H}>${inline(t.tokens)}<//>`; }
    case 'paragraph': {
      const only = t.raw.trim().match(/^\{\{file:([^}]+)\}\}$/); if (only) return ctx.file(only[1].trim());
      if (/\{\{file:/.test(t.raw)) return html`<p>${inline(t.tokens).flat(9).map((x) => (typeof x === 'string' ? x.replace(/\{\{file:([^}]+)\}\}/g, '$1') : x))}</p>`;
      return html`<p>${inline(t.tokens)}</p>`;
    }
    case 'text': return t.tokens ? html`<p>${inline(t.tokens)}</p>` : plain(t.text);
    case 'code': return html`<${CodeBlock} code=${t.text} lang=${(t.lang || '').split(/\s/)[0].toLowerCase()} />`;
    case 'blockquote': return html`<blockquote>${blocks(t.tokens, ctx)}</blockquote>`;
    case 'hr': return html`<hr />`;
    case 'list': { const L = t.ordered ? 'ol' : 'ul'; return html`<${L} start=${t.ordered && t.start > 1 ? t.start : undefined}>${t.items.map((i) => html`<li class=${i.task ? 'task' : undefined}>${i.task ? html`<span class="sr">${i.checked ? 'Done: ' : 'To do: '}</span><span class="tick" aria-hidden="true" data-on=${i.checked ? '' : undefined}></span>` : null}${i.tokens.filter((x) => x.type !== 'checkbox').map((x) => (x.type === 'text' ? inline(x.tokens || [x]) : block(x, ctx)))}</li>`)}<//>`; }
    case 'table': return html`<div class="scroll" tabindex="0" role="region" aria-label="Table"><table><thead><tr>${t.header.map((c, i) => html`<th scope="col" style=${{ textAlign: t.align[i] || undefined }}>${inline(c.tokens)}</th>`)}</tr></thead><tbody>${t.rows.map((r) => html`<tr>${r.map((c, i) => html`<td style=${{ textAlign: t.align[i] || undefined }}>${inline(c.tokens)}</td>`)}</tr>`)}</tbody></table></div>`;
    default: return t.raw?.trim() ? html`<p>${t.raw}</p>` : null;
  }
}
const blocks = (tokens, ctx) => tokens.map((t) => block(t, ctx));

// Finished blocks are remembered by their text, so a long answer stays quick while it is still being written.
const memory = new Map();
export function Markdown({ text, file = (f) => html`<p>${f}</p>`, keyed = '' }) {
  let tokens; try { tokens = lexer(text, { gfm: true }); } catch { return html`<div class="md"><p>${text}</p></div>`; }
  return html`<div class="md">${tokens.map((t, i) => {
    if (/\{\{file:/.test(t.raw)) return block(t, { file });
    const k = `${keyed}|${t.type}|${t.raw}`; let v = memory.get(k);
    if (!v) { v = block(t, { file }); if (i < tokens.length - 1) { memory.set(k, v); if (memory.size > 1500) memory.delete(memory.keys().next().value); } }
    return v && typeof v === 'object' ? { ...v } : v;
  })}</div>`;
}

export function CodeBlock({ code, lang, name, actions }) {
  const lines = code.split('\n').length;
  return html`<figure class="code"><figcaption><span>${name || lang || 'text'}</span><span class="grow"></span>${actions}<${CopyButton} text=${code} what=${name || 'code'} /></figcaption><pre tabindex="0" role="region" aria-label=${`${name || lang || 'Code'}, ${lines} lines`}><code>${colour(code, lang)}</code></pre></figure>`;
}
export function CopyButton({ text, what = 'text', label = 'Copy' }) {
  const copy = async (e) => {
    const b = e.currentTarget; let ok = true; const value = typeof text === 'function' ? await text() : text;
    try { await navigator.clipboard.writeText(value); } catch { const t = document.createElement('textarea'); t.value = value; document.body.append(t); t.select(); ok = document.execCommand('copy'); t.remove(); b.focus(); }
    b.textContent = ok ? 'Copied' : 'Could not copy'; b.dispatchEvent(new CustomEvent('say', { bubbles: true, detail: ok ? `Copied ${what}.` : 'Could not copy.' })); setTimeout(() => { b.textContent = label; }, 1600);
  };
  return html`<button type="button" class="quiet" onClick=${copy} aria-label=${`${label} ${what}`}>${label}</button>`;
}
