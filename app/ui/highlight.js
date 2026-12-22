// A small code colourer. It returns pieces of text, never HTML, so nothing in the code can run.
import { html } from '../vendor/ui.js';

const WORDS = {
  javascript: 'async await break case catch class const continue default delete do else export extends finally for from function if import in instanceof let new of return static super switch this throw try typeof var void while yield null true false undefined',
  python: 'and as assert async await break class continue def del elif else except finally for from global if import in is lambda None nonlocal not or pass raise return True False try while with yield self match case',
  css: 'important media supports keyframes from to and not only root hover focus',
  bash: 'if then else elif fi for while do done case esac function in echo exit export local return set cd',
  sql: 'select from where and or not insert into values update set delete create table alter drop join left right inner outer on group by order having limit as distinct null primary key foreign references index',
  java: 'abstract boolean break byte case catch char class const continue default do double else enum extends final finally float for fun if implements import in int interface internal is long namespace new null object override package private protected public return sealed short static string struct super switch this throw throws true false try use using val var void when while let mut fn impl pub match mod trait type func defer go chan map range self nil',
};
const same = { typescript: 'javascript', jsx: 'javascript', tsx: 'javascript', js: 'javascript', ts: 'javascript', json: 'javascript', py: 'python', sh: 'bash', powershell: 'bash', bat: 'bash', kt: 'java', kotlin: 'java', swift: 'java', rs: 'java', rust: 'java', go: 'java', c: 'java', cpp: 'java', cs: 'java', csharp: 'java', php: 'java', dart: 'java', ruby: 'python', rb: 'python', yaml: 'python', toml: 'python' };
const sets = {};
const RE = {
  javascript: /(\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|("(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?|`(?:\\[\s\S]|[^`\\])*`?)|(\b\d[\w.]*\b|#[0-9a-f]{3,8}\b)|([A-Za-z_$][\w$]*)(?=\s*\()|([A-Za-z_$][\w$]*)/g,
  python: /(#[^\n]*)|("""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?)|(\b\d[\w.]*\b)|([A-Za-z_]\w*)(?=\s*\()|([A-Za-z_]\w*)/g,
  css: /(\/\*[\s\S]*?(?:\*\/|$))|("[^"\n]*"?|'[^'\n]*'?)|(#[0-9a-f]{3,8}\b|-?\d*\.?\d+(?:[a-z]+|%)?)|([a-z-]+)(?=\s*\()|(--?[\w-]+|[\w-]+)(?=\s*:)/gi,
  html: /(<!--[\s\S]*?(?:-->|$))|("[^"]*"|'[^']*')|(&[#\w]+;)|(<\/?[\w-]+|\/?>)|([\w:-]+)(?==)/g,
};
export function colour(code, lang) {
  const base = lang === 'html' || lang === 'xml' || lang === 'svg' ? 'html' : lang === 'css' ? 'css' : same[lang] || lang;
  const re = RE[base] || (WORDS[base] ? (['python', 'bash'].includes(base) ? RE.python : RE.javascript) : null);
  if (!re || code.length > 60000) return code;
  const words = (sets[base] ||= new Set((WORDS[base] || '').split(' ')));
  const out = []; let at = 0, m; re.lastIndex = 0;
  while ((m = re.exec(code))) {
    if (!m[0]) { re.lastIndex++; continue; }
    if (m.index > at) out.push(code.slice(at, m.index));
    const [t, comment, str, num, call, word] = m; const known = words.has(base === 'sql' ? (call || word || '').toLowerCase() : call || word);
    const c = comment ? 'c' : str ? 's' : num ? 'n' : known ? 'k' : call ? 'f' : base === 'html' || base === 'css' ? 'a' : '';
    out.push(c ? html`<span class=${`x${c}`}>${t}</span>` : t); at = m.index + t.length;
  }
  out.push(code.slice(at)); return out;
}
