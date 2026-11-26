// Run: node --test tests/js
import test from 'node:test';
import assert from 'node:assert/strict';
import { energy, water, compare, sessionTotals, fmt, STATES } from '../../web/js/scenarios.js';
import { CHALLENGES, INTENDED_STATES } from '../../web/js/scenario-library.js';

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test('every authored challenge yields its intended instructional state', () => {
  for (const [id, c] of Object.entries(CHALLENGES)) {
    assert.equal(compare(c.a, c.b).state, INTENDED_STATES[id], id);
  }
});

test('paper case 1: reversal at n* = 16/3 (0.333 vs 0.375 Wh)', () => {
  const { a, b } = CHALLENGES.reversal;
  close(energy(a).total[0], 1 / 3);
  close(energy(b).total[0], 0.375);
  const four = { ...b, ops: b.ops.slice(0, 4) };
  assert.equal(compare(a, four).state, STATES.B_LOWER);
});

test('paper case 2: equal IT energy gives 0.34 vs 0.74 mL', () => {
  const { a, b } = CHALLENGES.equal_energy_water;
  close(water(a).total[0], 0.34);
  close(water(b).total[0], 0.74);
  close(water(a).terms.siteMl[0], 0.10);
  close(water(a).terms.electricityMl[0], 0.24);
});

test('paper case 3: unknown operation is a lower bound, never zero', () => {
  const e = energy(CHALLENGES.incomplete.a);
  assert.equal(e.unknown, 1);
  close(e.known[0], 0.1);
  assert.equal(e.total[1], Infinity);
  assert.equal(compare(CHALLENGES.incomplete.a, CHALLENGES.incomplete.b).state, STATES.INSUFFICIENT);
});

test('different outcomes are incompatible even with identical boundaries', () => {
  const a = { outcome: 'x', boundary: 'device', ops: [{ energyWh: 1 }], water: { gridLPerKwh: 1 } };
  assert.equal(compare(a, { ...a, outcome: 'y' }).state, STATES.INCOMPATIBLE);
});

test('overlapping intervals are insufficient; identical workflows are not a strict ordering', () => {
  const a = { outcome: 'x', boundary: 'device', ops: [{ energyWh: [1, 3] }], water: { gridLPerKwh: 1 } };
  const b = { ...a, ops: [{ energyWh: [2, 4] }] };
  assert.equal(compare(a, b).state, STATES.INSUFFICIENT);
  assert.equal(compare(a, a).state, STATES.INSUFFICIENT);
});

test('session totals keep unknown counts separate from known subtotals', () => {
  const t = sessionTotals([
    { energyWh: [0.1, 0.2], energyBasis: 'authored', waterMl: [0.1, 0.6] },
    { energyWh: null, energyBasis: 'unknown', waterMl: null },
  ]);
  assert.deepEqual(t.energy.map(v => +v.toFixed(6)), [0.1, 0.2]);
  assert.equal(t.energyUnknown, 1);
  assert.equal(t.waterUnknown, 1);
});

test('formatting shows open upper bounds explicitly', () => {
  assert.match(fmt([0.1, Infinity], 'Wh'), /upper bound unknown/);
  assert.equal(fmt([0.5, 0.5], 'Wh'), '0.5 Wh');
});
