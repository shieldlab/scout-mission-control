// Scenario model: the formal model of the Scout paper (Section 6), as executable code.
//
// A workflow is an ordered list of operations under ONE declared accounting
// boundary. Every quantity is an interval [lo, hi]; an operation with
// energyWh === null is UNKNOWN (non-negative, unbounded above) - never zero.
//
//   E_s      = sum of operation energies                      (Eq. 1)
//   E_known  = sum over known operations; a LOWER BOUND only   (Eq. 2)
//   device:  W = E x I_grid                                    (Eq. 3)
//   it:      E_fac = PUE x E_IT;  W = WUE_site x E_IT + I_grid x E_fac   (Eqs. 4-5)
//   a <_R b  iff  E_a.hi <= E_b.lo and W_a.hi <= W_b.lo, one strict  (Eq. 6)
//
// compare() returns exactly one of the five instructional states below.
// This module is pure (no DOM) so it can be unit-tested with `node --test`.

export const STATES = Object.freeze({
  A_LOWER: 'a_lower',
  B_LOWER: 'b_lower',
  TRADEOFF: 'tradeoff',
  INSUFFICIENT: 'insufficient',
  INCOMPATIBLE: 'incompatible',
});

export const STATE_LABELS = Object.freeze({
  a_lower: 'A is lower on both energy and water',
  b_lower: 'B is lower on both energy and water',
  tradeoff: 'Trade-off: energy and water favour different workflows',
  insufficient: 'Cannot tell: the evidence does not support an ordering',
  incompatible: 'Not comparable: different outcomes or accounting boundaries',
});

const BOUNDARY_LABELS = Object.freeze({
  device: 'Whole local device (electricity-related water only)',
  cpu_package: 'CPU package only (measured counter)',
  it: 'Data-center IT equipment (site + electricity water)',
  facility: 'Whole data-center facility energy',
});
export const boundaryLabel = b => BOUNDARY_LABELS[b] ?? b;

const iv = x => (x == null ? null : Array.isArray(x) ? [x[0], x[1]] : [x, x]);
const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
const mul = (a, b) => [a[0] * b[0], a[1] * b[1]]; // all quantities are non-negative

/** Energy of a workflow: total interval, known-only subtotal, unknown count. */
export function energy(workflow) {
  let known = [0, 0];
  let unknown = 0;
  for (const op of workflow.ops) {
    const e = iv(op.energyWh);
    if (e === null) unknown += 1;
    else known = add(known, e);
  }
  return { known, unknown, total: unknown ? [known[0], Infinity] : known, complete: unknown === 0 };
}

/** Attributed water (mL) under the workflow's boundary. Wh x L/kWh = mL. */
export function water(workflow) {
  const e = energy(workflow).total;
  const w = workflow.water ?? {};
  const grid = iv(w.gridLPerKwh);
  if (grid === null) return { total: [0, Infinity], terms: null };
  if (workflow.boundary === 'it') {
    const pue = iv(w.pue ?? 1);
    const wue = iv(w.wueSite ?? null);
    if (wue === null) return { total: [0, Infinity], terms: null };
    const site = mul(e, wue);
    const electricity = mul(mul(e, pue), grid);
    return { total: add(site, electricity), terms: { siteMl: site, electricityMl: electricity } };
  }
  const electricity = mul(e, grid);
  return { total: electricity, terms: { electricityMl: electricity } };
}

/** Classify a pair of workflows into one of the five instructional states, with reasons. */
export function compare(a, b) {
  if (a.outcome !== b.outcome) {
    return { state: STATES.INCOMPATIBLE, reason: 'The workflows do not reach the same task outcome, so resource totals are not like-for-like.' };
  }
  if (a.boundary !== b.boundary) {
    return { state: STATES.INCOMPATIBLE, reason: `A is accounted as "${boundaryLabel(a.boundary)}" and B as "${boundaryLabel(b.boundary)}". Different boundaries include different equipment, so the numbers cannot be ranked.` };
  }
  const Ea = energy(a).total, Eb = energy(b).total, Wa = water(a).total, Wb = water(b).total;
  const le = (x, y) => x[1] <= y[0];
  const lt = (x, y) => x[1] < y[0];
  if (le(Ea, Eb) && le(Wa, Wb) && (lt(Ea, Eb) || lt(Wa, Wb))) return { state: STATES.A_LOWER, reason: 'Every value in A’s ranges is no greater than every value in B’s, and strictly lower on at least one dimension.' };
  if (le(Eb, Ea) && le(Wb, Wa) && (lt(Eb, Ea) || lt(Wb, Wa))) return { state: STATES.B_LOWER, reason: 'Every value in B’s ranges is no greater than every value in A’s, and strictly lower on at least one dimension.' };
  if ((lt(Ea, Eb) && lt(Wb, Wa)) || (lt(Eb, Ea) && lt(Wa, Wb))) return { state: STATES.TRADEOFF, reason: 'One workflow is robustly lower in energy while the other is robustly lower in water.' };
  const missing = !energy(a).complete || !energy(b).complete;
  return {
    state: STATES.INSUFFICIENT,
    reason: missing
      ? 'At least one workflow has an unknown operation. Its known subtotal is only a lower bound, so the full total could be larger or smaller than the other workflow.'
      : 'The declared ranges overlap, so the ordering depends on parameter values that are not pinned down.',
  };
}

/** Human-readable interval with units; Infinity shown as "unknown upper bound". */
export function fmt(x, unit, digits = 3) {
  if (!x) return 'unknown';
  const n = v => (v === Infinity ? '?' : Number(v.toPrecision(digits)).toString());
  return x[0] === x[1] ? `${n(x[0])} ${unit}` : x[1] === Infinity ? `≥ ${n(x[0])} ${unit} (upper bound unknown)` : `${n(x[0])}–${n(x[1])} ${unit}`;
}

// Live-session helpers: the student's own events as a workflow of interval records.
export function sessionTotals(records) {
  let known = [0, 0], unknown = 0, wKnown = [0, 0], wUnknown = 0;
  const bases = new Set();
  for (const r of records) {
    if (r.energyWh) { known = add(known, r.energyWh); bases.add(r.energyBasis); } else unknown += 1;
    if (r.waterMl) wKnown = add(wKnown, r.waterMl); else wUnknown += 1;
  }
  return { energy: known, energyUnknown: unknown, water: wKnown, waterUnknown: wUnknown, bases: [...bases], count: records.length };
}
