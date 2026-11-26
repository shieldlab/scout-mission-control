// Authored comparison challenges. All numbers are DECLARED TEACHING ASSUMPTIONS,
// not measurements of any real model or facility. The correct answer is never
// stored here: it is computed by compare() in scenarios.js, and a unit test
// (tests/js/scenarios.test.mjs) pins the intended state for each challenge.
//
// Each challenge corresponds to a resource-literacy distinction in the paper
// (Appendix A): workflow length (A2), energy vs water (A3), missingness (A4),
// boundary compatibility, and genuine trade-offs (transfer).

const wh = (powerW, seconds) => (powerW * seconds) / 3600;
const repeat = (n, op) => Array.from({ length: n }, (_, i) => ({ ...op, label: `${op.label} ${i + 1}` }));

export const CHALLENGES = {
  reversal: {
    id: 'reversal',
    distinction: 'Visible interaction count vs complete workload',
    prompt: 'Two students fix the same hazard check on the same laptop. Ana asks once for a full worked answer. Ben asks for six short hints. Which workflow has lower modelled energy and water?',
    a: { label: 'Ana: one long answer', outcome: 'hazard check passes', boundary: 'device',
      ops: [{ label: 'Long response', kind: 'llm', energyWh: wh(60, 20), note: '60 W for 20 s' }],
      water: { gridLPerKwh: 2.0 } },
    b: { label: 'Ben: six short hints', outcome: 'hazard check passes', boundary: 'device',
      ops: repeat(6, { label: 'Hint', kind: 'llm', energyWh: wh(15, 15), note: '15 W for 15 s' }),
      water: { gridLPerKwh: 2.0 } },
    lesson: 'Short responses are not automatically cheaper. Under these assumptions the ordering flips once Ben needs more than 5.33 hints. The number of messages alone cannot settle it; and neither total says which student learned more.',
  },
  equal_energy_water: {
    id: 'equal_energy_water',
    distinction: 'Equal energy does not imply equal water',
    prompt: 'The same request runs in two serving windows at one data center. IT energy is identical. Site cooling water per kWh differs between the windows. Compare the two.',
    a: { label: 'Window A (cool night)', outcome: 'same response', boundary: 'it',
      ops: [{ label: 'Request', kind: 'llm', energyWh: 0.5, note: '0.5 Wh IT energy' }],
      water: { pue: 1.2, wueSite: 0.2, gridLPerKwh: 0.4 } },
    b: { label: 'Window B (hot afternoon)', outcome: 'same response', boundary: 'it',
      ops: [{ label: 'Request', kind: 'llm', energyWh: 0.5, note: '0.5 Wh IT energy' }],
      water: { pue: 1.2, wueSite: 1.0, gridLPerKwh: 0.4 } },
    lesson: 'Energy is equal, but attributed water is 0.34 mL vs 0.74 mL because the site water intensity differs. Water needs its own coefficients and boundary.',
  },
  incomplete: {
    id: 'incomplete',
    distinction: 'A known subtotal is a lower bound, not a total',
    prompt: 'Session S has one measured local run and one remote hint with no energy data. Workflow T is fully measured. Compare them.',
    a: { label: 'Session S (one unknown step)', outcome: 'function returns values', boundary: 'device',
      ops: [{ label: 'Local run', kind: 'run', energyWh: 0.1, note: 'measured' }, { label: 'Remote hint', kind: 'llm', energyWh: null, note: 'no data' }],
      water: { gridLPerKwh: 2.0 } },
    b: { label: 'Workflow T (complete)', outcome: 'function returns values', boundary: 'device',
      ops: [{ label: 'Local run', kind: 'run', energyWh: 0.2, note: 'measured' }],
      water: { gridLPerKwh: 2.0 } },
    lesson: 'S is at least 0.1 Wh, but its unknown hint could be tiny or large. Treating the unknown as zero would wrongly rank S as lower.',
  },
  boundary: {
    id: 'boundary',
    distinction: 'Comparisons need the same accounting boundary',
    prompt: 'A classmate reports their debugging session used 0.05 Wh (CPU-package counter). An app reports another session used 0.08 Wh (whole data-center facility). Which used less?',
    a: { label: 'Classmate: CPU-package counter', outcome: 'collector fixed', boundary: 'cpu_package',
      ops: [{ label: 'Debug runs', kind: 'run', energyWh: 0.05, note: 'CPU package only' }], water: { gridLPerKwh: 2.0 } },
    b: { label: 'App: facility estimate', outcome: 'collector fixed', boundary: 'facility',
      ops: [{ label: 'Remote session', kind: 'llm', energyWh: 0.08, note: 'facility energy' }], water: { gridLPerKwh: 2.0 } },
    lesson: 'A CPU-package counter leaves out the display, memory, GPU and more; a facility figure includes cooling and power conversion. The numbers measure different things.',
  },
  transfer: {
    id: 'transfer',
    distinction: 'Genuine trade-offs between energy and water',
    prompt: 'New context: a school can route its coding assistant to Region A or Region B. Both serve identical responses. Using the declared values, compare the regions.',
    a: { label: 'Region A', outcome: 'same response', boundary: 'it',
      ops: [{ label: 'Request', kind: 'llm', energyWh: 0.6, note: 'older hardware' }],
      water: { pue: 1.2, wueSite: 0.1, gridLPerKwh: 0.5 } },
    b: { label: 'Region B', outcome: 'same response', boundary: 'it',
      ops: [{ label: 'Request', kind: 'llm', energyWh: 0.4, note: 'newer hardware' }],
      water: { pue: 1.2, wueSite: 1.5, gridLPerKwh: 0.5 } },
    lesson: 'B uses less energy but more water; A the reverse. No option is best on both, so the decision depends on priorities such as local water stress, which must be justified rather than read off a single score.',
  },
};

export const INTENDED_STATES = { reversal: 'a_lower', equal_energy_water: 'a_lower', incomplete: 'insufficient', boundary: 'incompatible', transfer: 'tradeoff' };
