// Small DOM and formatting helpers shared by the UI modules.
export const $ = id => document.getElementById(id);

export const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Scale a Wh or mL interval to readable units (mWh / µL for small values). */
export function amount(interval, kind = 'energy') {
  if (!interval) return 'unknown';
  const [lo, hi] = interval;
  const big = kind === 'water' ? 'mL' : 'Wh';
  const small = kind === 'water' ? 'µL' : 'mWh';
  const useSmall = hi > 0 && hi < 1;
  const k = useSmall ? 1000 : 1;
  const unit = useSmall ? small : big;
  const n = v => (v === Infinity ? '?' : Number((v * k).toPrecision(3)).toString());
  if (lo === hi) return `${n(lo)} ${unit}`;
  return `${n(lo)}–${n(hi)} ${unit}`;
}

export const BASIS = Object.freeze({
  measured: { label: 'Measured', help: 'Hardware counter reading (CPU package only).' },
  estimated: { label: 'Estimated', help: 'Your calibrated average power × time.' },
  authored: { label: 'Authored', help: 'Declared teaching assumption × time. Not a measurement.' },
  unknown: { label: 'Unknown', help: 'No evidence. Unknown is not zero.' },
});

export function basisChip(basis) {
  const b = BASIS[basis] ?? BASIS.unknown;
  return `<span class="chip basis-${esc(basis)}" title="${esc(b.help)}">${b.label}</span>`;
}

export function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
