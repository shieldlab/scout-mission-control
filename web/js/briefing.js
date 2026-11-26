// Mission briefing: one short idea per mission, a worked example, an optional
// calculator, and an ungraded quick check whose first answer is recorded.
// Resource condition: energy/water briefings. Control condition: matched-length
// rover-engineering briefings, so time on task stays comparable.
import { esc } from './util.js';

const fmt = v => (Number.isFinite(v) ? Number(v.toPrecision(3)).toString() : '—');

const CALCULATORS = {
  energy: {
    label: 'Energy calculator',
    inputs: [['p', 'Power (W)', 20], ['t', 'Time (s)', 30]],
    out: ({ p, t }) => { const wh = (p * t) / 3600; return `${fmt(wh)} Wh = ${fmt(wh * 1000)} mWh`; },
    formula: 'E (Wh) = P (W) × t (s) / 3600',
  },
  water: {
    label: 'Water calculator',
    inputs: [['e', 'Energy (Wh)', 0.5], ['i', 'Grid water intensity (L/kWh)', 2]],
    out: ({ e, i }) => `${fmt(e * i)} mL of electricity-related water`,
    formula: 'W (mL) = E (Wh) × I (L/kWh)',
  },
  facility: {
    label: 'Data-center water calculator',
    inputs: [['e', 'IT energy (Wh)', 1], ['pue', 'PUE', 1.2], ['wue', 'WUE site (L/kWh)', 0.5], ['i', 'Grid water (L/kWh)', 2]],
    out: ({ e, pue, wue, i }) => {
      const site = e * wue, elec = e * pue * i;
      return `site ${fmt(site)} mL + electricity ${fmt(elec)} mL = ${fmt(site + elec)} mL`;
    },
    formula: 'W = WUE × E_IT + I × (PUE × E_IT)',
  },
  repeat: {
    label: 'Repetition calculator',
    inputs: [['e', 'Energy per step (mWh)', 0.3], ['n', 'Number of repeats', 50]],
    out: ({ e, n }) => `${fmt(e * n)} mWh in total`,
    formula: 'Total = n × energy per step',
  },
};

function calculatorHTML(kind) {
  const c = CALCULATORS[kind];
  if (!c) return '';
  return `<div class="calc" data-calc="${kind}"><p class="calc-title">${c.label} <span class="micro">${esc(c.formula)}</span></p>
    <div class="calc-row">${c.inputs.map(([k, label, v]) => `<label>${esc(label)}<input type="number" step="any" min="0" data-k="${k}" value="${v}"></label>`).join('')}</div>
    <p class="calc-out" aria-live="polite"></p></div>`;
}

function wireCalculator(root, onUse) {
  const box = root.querySelector('[data-calc]');
  if (!box) return;
  const c = CALCULATORS[box.dataset.calc];
  const update = () => {
    const vals = {};
    box.querySelectorAll('input').forEach(i => { vals[i.dataset.k] = parseFloat(i.value); });
    box.querySelector('.calc-out').textContent = '= ' + c.out(vals);
  };
  box.querySelectorAll('input').forEach(i => i.addEventListener('change', () => { update(); onUse(); }));
  box.querySelectorAll('input').forEach(i => i.addEventListener('input', update));
  update();
}

export function renderBriefing(container, { brief, kind, saved, keepOpen = false, onCheck, onUse, onToggle }) {
  if (!brief) { container.hidden = true; return; }
  container.hidden = false;
  const answered = Boolean(saved);
  container.innerHTML = `<details class="briefing" ${answered && !keepOpen ? '' : 'open'}>
    <summary><span class="eyebrow">${kind === 'resource' ? 'OBSERVATORY BRIEFING' : 'MISSION BRIEFING'}</span> <b>${esc(brief.title)}</b>
      ${answered ? '<span class="chip basis-measured">read</span>' : '<span class="micro">2–3 min</span>'}</summary>
    <p>${esc(brief.idea)}</p>
    <p class="example"><b>Worked example.</b> ${esc(brief.example)}</p>
    ${kind === 'resource' && brief.calc ? calculatorHTML(brief.calc) : ''}
    <fieldset class="quickcheck" ${answered ? 'disabled' : ''}><legend>Quick check: ${esc(brief.check.q)}</legend>
      ${brief.check.options.map((o, i) => `<label class="option"><input type="radio" name="bcheck" value="${i}" ${saved?.choice === i ? 'checked' : ''}> ${esc(o)}</label>`).join('')}
    </fieldset>
    ${answered ? `<p class="answerfeedback">${saved.correct ? 'Correct.' : 'Not quite.'} ${esc(brief.check.explain)}</p>`
      : '<button type="button" class="secondary" id="bcheckSubmit">Check</button>'}
  </details>`;
  const details = container.querySelector('details');
  details.addEventListener('toggle', () => onToggle(details.open));
  wireCalculator(container, onUse);
  container.querySelector('#bcheckSubmit')?.addEventListener('click', () => {
    const picked = container.querySelector('[name="bcheck"]:checked');
    if (!picked) return;
    const choice = Number(picked.value);
    onCheck({ choice, correct: choice === brief.check.correct, at: new Date().toISOString() });
  });
}

export function glossaryHTML(terms) {
  return `<p>Plain definitions of the terms used in briefings, the Observatory and the challenges.</p>
    <table><thead><tr><th>Term</th><th>Meaning</th></tr></thead><tbody>
    ${terms.map(([t, d]) => `<tr><td><b>${esc(t)}</b></td><td>${esc(d)}</td></tr>`).join('')}</tbody></table>`;
}
