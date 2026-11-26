// Coach helpers: pre-request estimates, token-aware labels, and safe rendering
// of responses (fenced code from worked solutions is shown as a code block).
import { esc, amount } from './util.js';

export const OUTPUT_TOKENS = { hint1: 60, hint2: 80, hint3: 120, error: 100, solution: 300 };
const SYSTEM_CHARS = 520; // approximate length of the coach's instructions

export const estimateTokens = text => Math.max(1, Math.round(text.length / 4));

/** Interval estimate (Wh, mL) for a request, from the authored assistant profile. */
export function estimateRequest(profile, { goal = '', code = '', question = '', history = [], kind = 'hint', level = 1 }) {
  if (!profile) return null;
  const historyChars = history.reduce((n, t) => n + (t.q || '').length + (t.a || '').length, 0);
  const prompt = Math.round((SYSTEM_CHARS + goal.length + code.length + question.length + historyChars) / 4);
  const output = kind === 'hint' ? OUTPUT_TOKENS['hint' + level] : OUTPUT_TOKENS[kind];
  const e = [0, 1].map(i => prompt * profile.whPerPromptToken[i] + output * profile.whPerOutputToken[i]);
  const g = profile.gridLPerKwh;
  const w = profile.boundary === 'it'
    ? [0, 1].map(i => e[i] * profile.wueSite[i] + e[i] * profile.pue[i] * g[i])
    : [0, 1].map(i => e[i] * g[i]);
  return { energy: e, water: w, prompt, output };
}

export const estimateLabel = est => (est ? `≈ ${amount(est.energy)}` : '');

/** Escape text; turn ```lang ... ``` blocks into <pre><code>. */
export function formatResponse(text) {
  const parts = String(text ?? '').split(/```(?:[a-zA-Z]*)\n?/);
  return parts.map((p, i) => (i % 2 ? `<pre class="code"><code>${esc(p.replace(/\n$/, ''))}</code></pre>` : `<p>${esc(p.trim()).replace(/\n/g, '<br>')}</p>`))
    .filter(h => h !== '<p></p>').join('');
}

export const KIND_LABEL = { hint: ['', 'Nudge', 'Point', 'Explain'], error: 'Error explained', solution: 'Worked solution' };
export const kindLabel = h => (h.kind === 'hint' || !h.kind ? KIND_LABEL.hint[h.level] : KIND_LABEL[h.kind]);
