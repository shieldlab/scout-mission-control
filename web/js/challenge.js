// Workflow comparison challenge (resource condition only).
// The student classifies a pair of authored workflows into one of five states
// and justifies the choice; feedback is computed by the scenario engine.
import { compare, energy, water, fmt, boundaryLabel, STATE_LABELS } from './scenarios.js';
import { esc } from './util.js';

const OPTIONS = ['a_lower', 'b_lower', 'tradeoff', 'insufficient', 'incompatible'];

function workflowCard(key, w) {
  const e = energy(w), wt = water(w);
  const ops = w.ops.map(op => `<li class="op ${op.energyWh == null ? 'unknown' : ''}"><span>${esc(op.label)}</span><small>${op.energyWh == null ? 'energy unknown' : fmt([].concat(op.energyWh).length === 1 ? [op.energyWh, op.energyWh] : op.energyWh, 'Wh')}${op.note ? ' · ' + esc(op.note) : ''}</small></li>`).join('');
  const params = w.water ? Object.entries({ PUE: w.water.pue, 'WUE site (L/kWh IT)': w.water.wueSite, 'Grid water (L/kWh)': w.water.gridLPerKwh })
    .filter(([, v]) => v != null).map(([k, v]) => `${k} ${v}`).join(' · ') : '';
  return `<article class="workflow" aria-label="Workflow ${key}">
    <header><span class="wf-key">${key}</span><h4>${esc(w.label)}</h4></header>
    <p class="micro">Boundary: ${esc(boundaryLabel(w.boundary))}<br>Outcome: ${esc(w.outcome)}</p>
    <ol class="ops">${ops}</ol>
    <p class="micro">${esc(params)}</p>
    <p class="wf-total" data-reveal hidden>Energy ${fmt(e.total, 'Wh')}<br>Water ${fmt(wt.total, 'mL')}</p>
  </article>`;
}

/** Interval plot in the energy-water plane (mirrors Figure 4 of the paper). */
export function intervalPlot(a, b) {
  const W = 320, H = 210, P = 36;
  const boxes = [['A', a, '#4ea1f0'], ['B', b, '#f48a52']].map(([k, w, c]) => ({ k, c, e: energy(w).total, w: water(w).total }));
  const finite = v => (v === Infinity ? null : v);
  const emax = Math.max(...boxes.flatMap(x => [x.e[0], finite(x.e[1]) ?? x.e[0] * 2])) * 1.25 || 1;
  const wmax = Math.max(...boxes.flatMap(x => [x.w[0], finite(x.w[1]) ?? x.w[0] * 2])) * 1.25 || 1;
  const sx = v => P + (Math.min(v, emax) / emax) * (W - P - 10);
  const sy = v => H - P + 6 - (Math.min(v, wmax) / wmax) * (H - P - 4);
  const rects = boxes.map(x => {
    const open = x.e[1] === Infinity;
    const x0 = sx(x.e[0]) - (x.e[0] === x.e[1] ? 5 : 0), x1 = open ? W - 10 : Math.max(sx(x.e[1]), x0 + 10);
    const y1 = sy(x.w[0]) + (x.w[0] === x.w[1] ? 5 : 0), y0 = x.w[1] === Infinity ? 10 : Math.min(sy(x.w[1]), y1 - 10);
    return `<rect x="${x0}" y="${y0}" width="${x1 - x0}" height="${y1 - y0}" fill="${x.c}" fill-opacity=".22" stroke="${x.c}" stroke-width="1.5" ${open ? 'stroke-dasharray="4 3"' : ''}/>
      <text x="${x0 + 5}" y="${y0 + 14}" fill="${x.c}" class="plot-key">${x.k}${open ? ' → ?' : ''}</text>`;
  }).join('');
  return `<svg class="ivplot" viewBox="0 0 ${W} ${H}" role="img" aria-label="Energy and water ranges for workflows A and B">
    <line x1="${P}" y1="${H - P + 6}" x2="${W - 6}" y2="${H - P + 6}" class="axis"/><line x1="${P}" y1="${H - P + 6}" x2="${P}" y2="6" class="axis"/>
    <text x="${(W + P) / 2}" y="${H - 6}" text-anchor="middle" class="axis-label">Energy (Wh) →</text>
    <text x="12" y="${H / 2}" text-anchor="middle" class="axis-label" transform="rotate(-90 12 ${H / 2})">Water (mL) →</text>
    <text x="${P}" y="${H - P + 18}" text-anchor="middle" class="axis-label">0</text>
    <text x="${W - 10}" y="${H - P + 18}" text-anchor="end" class="axis-label">${+emax.toPrecision(2)}</text>
    <text x="${P - 4}" y="14" text-anchor="end" class="axis-label">${+wmax.toPrecision(2)}</text>
    ${rects}</svg>`;
}

export function renderChallenge(container, challenge, saved, onSubmit) {
  const result = compare(challenge.a, challenge.b);
  const answered = Boolean(saved);
  container.innerHTML = `<section class="challenge" aria-labelledby="challengeTitle">
    <span class="eyebrow">OBSERVATORY CHALLENGE · ${esc(challenge.distinction)}</span>
    <h3 id="challengeTitle">Compare two workflows</h3>
    <p>${esc(challenge.prompt)}</p>
    <p class="micro">All values are authored teaching assumptions, not measurements.</p>
    <div class="workflows">${workflowCard('A', challenge.a)}${workflowCard('B', challenge.b)}</div>
    <fieldset ${answered ? 'disabled' : ''}><legend>What does the evidence support?</legend>
      ${OPTIONS.map(o => `<label class="option"><input type="radio" name="challengeChoice" value="${o}" ${saved?.choice === o ? 'checked' : ''}> ${esc(STATE_LABELS[o])}</label>`).join('')}
    </fieldset>
    <label for="challengeWhy" class="questiontitle">Why? Name the evidence you used.</label>
    <textarea id="challengeWhy" rows="2" ${answered ? 'disabled' : ''} placeholder="e.g. A's total is lower because…">${esc(saved?.justification || '')}</textarea>
    ${answered ? '' : '<button id="challengeSubmit" class="secondary" type="button">Check my reasoning</button>'}
    <div class="challenge-feedback" aria-live="polite">${answered ? feedback(challenge, result, saved) : ''}</div>
  </section>`;
  if (answered) container.querySelectorAll('[data-reveal]').forEach(n => (n.hidden = false));
  container.querySelector('#challengeSubmit')?.addEventListener('click', () => {
    const choice = container.querySelector('[name="challengeChoice"]:checked')?.value;
    const justification = container.querySelector('#challengeWhy').value.trim();
    if (!choice || justification.length < 10) {
      container.querySelector('.challenge-feedback').innerHTML = '<p class="warn">Choose an answer and write a short reason (at least a few words).</p>';
      return;
    }
    onSubmit({ choice, justification, engineState: result.state, correct: choice === result.state, at: new Date().toISOString() });
  });
}

function feedback(challenge, result, saved) {
  return `<div class="${saved.correct ? 'good' : 'revisit'}">
    <p><b>${saved.correct ? 'Your reading matches the evidence.' : 'The evidence supports a different reading.'}</b> ${esc(STATE_LABELS[result.state])}.</p>
    <p>${esc(result.reason)}</p><p>${esc(challenge.lesson)}</p></div>${intervalPlot(challenge.a, challenge.b)}`;
}
