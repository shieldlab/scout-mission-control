// Scout research dashboard (v5.5). Reads session files locally in the browser and
// draws descriptive charts. Classic script (no modules) so it also works from file://.
(function () {
  'use strict';
  const MISSIONS = [
    ['hello', 'Hello, world!'], ['name', 'Meet Scout'], ['power', 'Power up'], ['temperature', 'Read the weather'],
    ['warning', 'Spot a hazard'], ['steps', 'Start moving'], ['readings', 'Survey the route'], ['function', 'Build a tool'],
    ['debug', 'Debug the collector'], ['launch', 'Ready for launch']];
  const MID = MISSIONS.map(m => m[0]);
  const COACH_MISSIONS = MID.slice(3, 9);
  const CHALLENGES = [['reversal', 'C1 Reversal'], ['equal_energy_water', 'C2 Water'], ['incomplete', 'C3 Missing'], ['boundary', 'C4 Boundary'], ['transfer', 'C5 Trade-off']];
  const KINDS = ['Nudge', 'Point', 'Explain', 'Explain error', 'Solution', 'Follow-up', 'Regenerate'];
  const FIRST_KINDS = KINDS.slice(0, 5);
  const CONDS = [['resource', 'Resource', 'res'], ['control', 'Control', 'ctl']];
  const NS = 'http://www.w3.org/2000/svg';
  const $ = id => document.getElementById(id);

  let EVENTS = [];
  let SESSIONS = [];
  let sortKey = 'participant', sortDir = 1;

  // ------------------------------------------------------------ loading
  async function readFiles(fileList) {
    const files = Array.from(fileList).filter(f => /\.(jsonl|json)$/i.test(f.name));
    const seen = new Set(EVENTS.map(e => e.session + '#' + e.seq));
    let added = 0, bad = 0;
    for (const f of files) {
      let text;
      try { text = await f.text(); } catch { bad++; continue; }
      let batch = [];
      try {
        if (/\.jsonl$/i.test(f.name)) batch = text.split(/\r?\n/).filter(l => l.trim()).map(l => JSON.parse(l));
        else { const j = JSON.parse(text); batch = Array.isArray(j.events) ? j.events : []; }
      } catch { bad++; continue; }
      for (const e of batch) {
        if (!e || !e.session || e.seq == null) continue;
        const k = e.session + '#' + e.seq;
        if (seen.has(k)) continue;
        seen.add(k); EVENTS.push(e); added++;
      }
    }
    EVENTS.sort((a, b) => (a.session < b.session ? -1 : a.session > b.session ? 1 : a.seq - b.seq));
    SESSIONS = summarise(EVENTS);
    $('loadStatus').textContent = `${files.length} file(s) read, ${added} new events${bad ? `, ${bad} file(s) skipped (not Scout data)` : ''}. ${SESSIONS.length} session(s) loaded.`;
    $('demoBanner').hidden = !SESSIONS.some(s => /^DEMO/i.test(s.participant));
    $('filters').hidden = $('content').hidden = SESSIONS.length === 0;
    $('exportCsv').disabled = SESSIONS.length === 0;
    const anyMeasured = SESSIONS.some(x => x.byBasis.measured);
    if (!$('fBasis').dataset.touched) $('fBasis').value = anyMeasured ? 'measured' : 'all';
    render();
  }

  // ------------------------------------------------------------ summarise
  function kindOf(h) {
    if (h.regenerate) return 'Regenerate';
    if (h.followUp) return 'Follow-up';
    if (h.kind === 'error') return 'Explain error';
    if (h.kind === 'solution') return 'Solution';
    return ['Nudge', 'Point', 'Explain'][(h.level || 1) - 1] || 'Nudge';
  }

  function summarise(events) {
    const by = new Map();
    for (const e of events) {
      if (!by.has(e.session)) by.set(e.session, []);
      by.get(e.session).push(e);
    }
    const out = [];
    for (const [session, evs] of by) {
      const s = {
        session, participant: evs[0].participant || 'anon', condition: evs.find(e => e.condition)?.condition || 'unknown',
        complete: false, missionsDone: new Set(), activeMin: 0, runs: 0, runsPassed: 0,
        kinds: Object.fromEntries(KINDS.map(k => [k, 0])), requests: 0, solutionDeclined: 0,
        promptTok: 0, outputTok: 0, eLo: 0, eHi: 0, eUnknown: 0, bases: {},
        challenge: {}, briefing: {}, quiz: {}, runsByMission: {}, hintsByMission: {}, secondsByMission: {},
        launchDone: false, reqs: [], byBasis: {}
      };
      const enter = {};
      for (const e of evs) {
        s.activeMin = Math.max(s.activeMin, (e.activeSeconds || 0) / 60);
        const m = e.mission;
        if ((e.type === 'session_start' || e.type === 'mission_enter' || e.type === 'session_resume') && m && enter[m] == null) enter[m] = e.activeSeconds || 0;
        switch (e.type) {
          case 'run_result':
            s.runs++; s.runsPassed += e.status === 'passed' ? 1 : 0;
            s.runsByMission[m] = (s.runsByMission[m] || 0) + 1; break;
          case 'hint_delivered': {
            const h = e.hint || {}; const k = kindOf(h);
            s.kinds[k]++; s.requests++;
            s.hintsByMission[m] = (s.hintsByMission[m] || 0) + 1;
            const pt = e.promptTokens ?? h.tokens?.prompt ?? 0, ot = e.outputTokens ?? h.tokens?.output ?? 0;
            s.promptTok += pt || 0; s.outputTok += ot || 0;
            const r = e.resource || {}; const en = r.energyWh; const basis = r.energyBasis || 'unknown';
            s.bases[basis] = (s.bases[basis] || 0) + 1;
            if (Array.isArray(en)) { s.eLo += en[0]; s.eHi += en[1]; s.byBasis[basis] = s.byBasis[basis] || [0, 0]; s.byBasis[basis][0] += en[0]; s.byBasis[basis][1] += en[1]; } else s.eUnknown++;
            s.reqs.push({ kind: k, mission: m, prompt: pt || 0, output: ot || 0, lo: en ? en[0] : null, hi: en ? en[1] : null, basis, meanW: r.meanW ?? null });
            break; }
          case 'solution_confirm': if (!e.confirmed) s.solutionDeclined++; break;
          case 'challenge_answer': if (!(e.challenge in s.challenge)) s.challenge[e.challenge] = !!e.correct; break;
          case 'briefing_check': if (!(m in s.briefing)) s.briefing[m] = !!e.correct; break;
          case 'mission_complete':
            s.missionsDone.add(m);
            if (e.answers && 'quizCorrect' in e.answers) s.quiz[m] = !!e.answers.quizCorrect;
            if (m === 'launch') s.launchDone = true;
            if (enter[m] != null && s.secondsByMission[m] == null) s.secondsByMission[m] = Math.max(0, (e.activeSeconds || 0) - enter[m]);
            break;
          case 'session_complete': s.complete = true; break;
        }
      }
      s.missions = s.missionsDone.size;
      s.firstRequests = FIRST_KINDS.reduce((a, k) => a + s.kinds[k], 0);
      out.push(s);
    }
    return out;
  }

  const basisSel = () => $('fBasis').value;
  // Coach energy of a session for the selected evidence basis: [lo, hi] (0,0 if none).
  const sessE = s => (basisSel() === 'all' ? [s.eLo, s.eHi] : s.byBasis[basisSel()] || [0, 0]);
  const reqOk = r => basisSel() === 'all' || r.basis === basisSel();
  function filtered() {
    const c = $('fCondition').value, done = $('fComplete').checked, hide = $('fHideTest').checked;
    return SESSIONS.filter(s => (c === 'all' || s.condition === c) && (!done || s.complete) && (!hide || !/^(anon|e2e|test)/i.test(s.participant)));
  }
  const groups = list => CONDS.map(([key, label, cls]) => ({ key, label, cls, items: list.filter(s => s.condition === key) })).filter(g => $('fCondition').value === 'all' || g.key === $('fCondition').value);

  // ------------------------------------------------------------ stats helpers
  const mean = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);
  const median = a => { if (!a.length) return NaN; const b = [...a].sort((x, y) => x - y); const i = b.length >> 1; return b.length % 2 ? b[i] : (b[i - 1] + b[i]) / 2; };
  const sd = a => { if (a.length < 2) return NaN; const m = mean(a); return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / (a.length - 1)); };
  const pct = (num, den) => (den ? (100 * num) / den : NaN);
  const f1 = v => (Number.isFinite(v) ? (Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(1)) : '–');
  const fWh = v => (!Number.isFinite(v) ? '–' : v >= 1 ? trim(v) + ' Wh' : v >= 1e-3 ? trim(v * 1000) + ' mWh' : trim(v * 1e6) + ' µWh');
  const fPct = v => (Number.isFinite(v) ? v.toFixed(0) + '%' : '–');
  const trim = n => String(+n.toPrecision(3));
  // Tick labels: drop needless decimals (2.5 not 2.50; 4 not 4.0).
  const tfmt = (v, fmt) => (fmt === f1 ? trim(v) : fmt(v));

  // ------------------------------------------------------------ svg + tooltip
  function el(tag, attrs = {}, parent) {
    const n = document.createElementNS(NS, tag);
    if (tag === 'svg' && parent) { const h = parent.querySelector('h3'); if (h) attrs = { ...attrs, 'aria-label': h.textContent + ' (chart; values in "Show data")' }; }
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    if (parent) parent.appendChild(n);
    return n;
  }
  function txt(parent, x, y, s, cls, anchor = 'middle', extra = {}) {
    const t = el('text', { x, y, class: cls, 'text-anchor': anchor, ...extra }, parent); t.textContent = s; return t;
  }
  const tip = $('tip');
  function attachTip(node, lines) {
    node.setAttribute('tabindex', '0');
    const show = ev => {
      tip.replaceChildren();
      const b = document.createElement('b'); b.textContent = lines[0]; tip.appendChild(b);
      for (const l of lines.slice(1)) { const d = document.createElement('div'); d.className = 'tl'; d.textContent = l; tip.appendChild(d); }
      tip.hidden = false;
      const r = ev.clientX != null ? { x: ev.clientX, y: ev.clientY } : (() => { const b = node.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top }; })();
      const w = tip.offsetWidth, h = tip.offsetHeight;
      tip.style.left = Math.min(window.innerWidth - w - 8, r.x + 12) + 'px';
      tip.style.top = Math.max(8, r.y - h - 10) + 'px';
    };
    node.addEventListener('pointermove', show); node.addEventListener('focus', show);
    node.addEventListener('pointerleave', () => (tip.hidden = true)); node.addEventListener('blur', () => (tip.hidden = true));
  }
  function niceStep(v) {
    const p = 10 ** Math.floor(Math.log10(v)); const n = v / p;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
  }
  // Axis maximum and tick step on round numbers (0, 2, 4, 6 ... or 0, 25, 50 ...).
  function niceAxis(v, fixedMax) {
    if (fixedMax) return { max: fixedMax, step: fixedMax / 4 };
    if (!(v > 0)) return { max: 1, step: 0.25 };
    const step = niceStep(v / 4);
    return { max: Math.ceil(v / step) * step, step };
  }
  const ticksOf = ax => Array.from({ length: Math.round(ax.max / ax.step) + 1 }, (_, i) => +(i * ax.step).toPrecision(6));
  function card(id, title, sub) {
    const c = $(id); c.replaceChildren();
    const h = document.createElement('h3'); h.textContent = title; c.appendChild(h);
    if (sub) { const p = document.createElement('p'); p.className = 'sub'; p.textContent = sub; c.appendChild(p); }
    return c;
  }
  function dataTable(c, head, rows) {
    const d = document.createElement('details'); const s = document.createElement('summary'); s.textContent = 'Show data'; d.appendChild(s);
    const t = document.createElement('table'); t.className = 'mini';
    const tr = document.createElement('tr'); head.forEach(h => { const th = document.createElement('th'); th.textContent = h; tr.appendChild(th); }); t.appendChild(tr);
    rows.forEach(r => { const tr2 = document.createElement('tr'); r.forEach(v => { const td = document.createElement('td'); td.textContent = v; tr2.appendChild(td); }); t.appendChild(tr2); });
    d.appendChild(t); c.appendChild(d);
  }
  function empty(c, msg) { const p = document.createElement('p'); p.className = 'empty'; p.textContent = msg; c.appendChild(p); }

  // Grouped bar chart: categories on x, one bar per series.
  function groupedBars(c, cats, series, { yLabel, fmt = f1, max }) {
    const W = 600, H = 250, L = 46, R = 8, T = 14, B = 46;
    const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img' }, c);
    const all = series.flatMap(s => s.values).filter(Number.isFinite);
    const ax = niceAxis(Math.max(...all, 0) * 1.05, max); const ymax = ax.max;
    const y = v => T + (H - T - B) * (1 - v / ymax);
    ticksOf(ax).forEach(v => { el('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), class: 'gridline' }, svg); txt(svg, L - 6, y(v) + 4, tfmt(v, fmt), 'tick', 'end'); });
    el('line', { x1: L, x2: W - R, y1: y(0), y2: y(0), class: 'axisline' }, svg);
    txt(svg, 12, T + (H - T - B) / 2, yLabel, 'axislabel', 'middle', { transform: `rotate(-90 12 ${T + (H - T - B) / 2})` });
    const band = (W - L - R) / cats.length, gap = 2, bw = Math.min(26, (band - 16) / series.length - gap);
    cats.forEach((cat, i) => {
      const cx = L + band * i + band / 2;
      const lines = String(cat).split('\n');
      lines.forEach((ln, j) => txt(svg, cx, H - B + 16 + j * 12, ln, 'tick'));
      series.forEach((s, j) => {
        const v = s.values[i]; if (!Number.isFinite(v)) return;
        const x = cx - (series.length * (bw + gap)) / 2 + j * (bw + gap);
        const top = y(v), h = Math.max(0, y(0) - top);
        const r = Math.min(4, h / 2, bw / 2);
        const path = `M${x},${y(0)}V${top + r}Q${x},${top} ${x + r},${top}H${x + bw - r}Q${x + bw},${top} ${x + bw},${top + r}V${y(0)}Z`;
        const p = el('path', { d: path, class: `mark ${s.cls}` }, svg);
        attachTip(p, [fmt(v), `${s.label} · ${String(cat).replace('\n', ' ')}`, ...(s.notes ? [s.notes[i]] : [])]);
      });
    });
    return svg;
  }

  // Strip plot: one dot per item, optional lo–hi whisker, mean line per group.
  function strip(c, cats, pts, { yLabel, fmt = f1, log = false }) {
    const W = 600, H = 250, L = 66, R = 8, T = 14, B = 34;
    const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img' }, c);
    const vals = pts.flatMap(p => [p.v, p.hi ?? p.v]).filter(v => Number.isFinite(v) && (!log || v > 0));
    if (!vals.length) { svg.remove(); empty(c, 'No values to show for this selection.'); return; }
    let lo = log ? Math.min(...vals) : 0, hi = Math.max(...vals);
    if (log) { lo = 10 ** Math.floor(Math.log10(lo)); hi = 10 ** Math.ceil(Math.log10(hi)); if (lo === hi) hi = lo * 10; } else hi = niceAxis(hi * 1.05).max;
    const y = v => T + (H - T - B) * (1 - (log ? (Math.log10(v) - Math.log10(lo)) / (Math.log10(hi) - Math.log10(lo)) : v / hi));
    const ticks = log ? Array.from({ length: Math.round(Math.log10(hi / lo)) + 1 }, (_, i) => lo * 10 ** i) : ticksOf(niceAxis(hi));
    ticks.forEach(v => { el('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), class: 'gridline' }, svg); txt(svg, L - 6, y(v) + 4, fmt(v), 'tick', 'end'); });
    txt(svg, 12, T + (H - T - B) / 2, yLabel + (log ? ' (log)' : ''), 'axislabel', 'middle', { transform: `rotate(-90 12 ${T + (H - T - B) / 2})` });
    const band = (W - L - R) / cats.length;
    const condsHere = [...new Set(pts.map(p => p.cls))];
    cats.forEach((cat, i) => {
      const cx = L + band * i + band / 2; txt(svg, cx, H - B + 18, cat, 'tick');
      condsHere.forEach((cls, j) => {
        const off = condsHere.length > 1 ? (j - 0.5) * Math.min(60, band * 0.42) : 0;
        const mine = pts.filter(p => p.cat === cat && p.cls === cls && Number.isFinite(p.v) && (!log || p.v > 0));
        mine.forEach((p, k) => {
          const jitter = ((k * 37) % 23 - 11) * Math.min(1.1, band / 120);
          const x = cx + off + jitter;
          if (Number.isFinite(p.hi) && p.hi !== p.lo && (!log || p.lo > 0)) el('line', { x1: x, x2: x, y1: y(p.lo), y2: y(p.hi), class: `whisker ${cls}-stroke` }, svg);
          const dot = el('circle', { cx: x, cy: y(p.v), r: 4.5, class: `mark ring ${cls}` }, svg);
          attachTip(dot, p.tip);
        });
        if (mine.length) {
          const m = log ? 10 ** mean(mine.map(p => Math.log10(p.v))) : mean(mine.map(p => p.v));
          el('line', { x1: cx + off - 16, x2: cx + off + 16, y1: y(m), y2: y(m), class: `meanline ${cls}-stroke` }, svg);
        }
      });
    });
  }

  // Line chart over ordered x categories.
  function lines(c, cats, series, { yLabel, fmt = f1, max }) {
    const W = 600, H = 250, L = 46, R = 70, T = 14, B = 46;
    const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img' }, c);
    const all = series.flatMap(s => s.values).filter(Number.isFinite);
    const ax = niceAxis(Math.max(...all, 0) * 1.05, max); const ymax = ax.max;
    const y = v => T + (H - T - B) * (1 - v / ymax);
    const x = i => L + ((W - L - R) * i) / Math.max(1, cats.length - 1);
    ticksOf(ax).forEach(v => { el('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), class: 'gridline' }, svg); txt(svg, L - 6, y(v) + 4, tfmt(v, fmt), 'tick', 'end'); });
    txt(svg, 12, T + (H - T - B) / 2, yLabel, 'axislabel', 'middle', { transform: `rotate(-90 12 ${T + (H - T - B) / 2})` });
    cats.forEach((cat, i) => String(cat).split('\n').forEach((ln, j) => txt(svg, x(i), H - B + 16 + j * 12, ln, 'tick')));
    series.forEach(s => {
      const d = s.values.map((v, i) => (Number.isFinite(v) ? `${i && Number.isFinite(s.values[i - 1]) ? 'L' : 'M'}${x(i)},${y(v)}` : '')).join('');
      el('path', { d, fill: 'none', 'stroke-width': 2, class: `${s.cls}-stroke`, 'stroke-linejoin': 'round' }, svg);
      s.values.forEach((v, i) => { if (!Number.isFinite(v)) return; const dot = el('circle', { cx: x(i), cy: y(v), r: 4.5, class: `mark ring ${s.cls}` }, svg); attachTip(dot, [fmt(v), `${s.label} · ${String(cats[i]).replace('\n', ' ')}`]); });
      const last = s.values.map((v, i) => [v, i]).filter(([v]) => Number.isFinite(v)).pop();
      if (last) txt(svg, x(last[1]) + 8, y(last[0]) + 4, s.label, 'vlabel', 'start');
    });
  }

  // ------------------------------------------------------------ render
  function render() {
    tip.hidden = true;
    const list = filtered(); const G = groups(list);
    renderKpis(G);
    // 1. requests per session by kind
    {
      const c = card('cRequests', 'Coach requests per session', 'Mean per session, by type of help (missions 4–9).');
      const series = G.map(g => ({ label: g.label, cls: g.cls, values: KINDS.map(k => mean(g.items.map(s => s.kinds[k]))), notes: KINDS.map(k => `SD ${f1(sd(g.items.map(s => s.kinds[k])))} · n = ${g.items.length}`) }));
      if (!list.length) empty(c, 'No sessions match the filters.'); else groupedBars(c, KINDS.map(k => k.replace(' ', '\n')), series, { yLabel: 'requests / session' });
      dataTable(c, ['Type', ...G.map(g => g.label + ' mean')], KINDS.map((k, i) => [k, ...series.map(s => f1(s.values[i]))]));
    }
    // 2. mix of first requests
    {
      const c = card('cMix', 'Which help do students ask for first?', 'Share of initial requests (excludes follow-ups and regenerations).');
      const series = G.map(g => { const tot = g.items.reduce((a, s) => a + s.firstRequests, 0); return { label: g.label, cls: g.cls, values: FIRST_KINDS.map(k => pct(g.items.reduce((a, s) => a + s.kinds[k], 0), tot)), notes: FIRST_KINDS.map(() => `${tot} initial requests`) }; });
      if (!list.length) empty(c, 'No sessions match the filters.'); else groupedBars(c, FIRST_KINDS.map(k => k.replace(' ', '\n')), series, { yLabel: '% of requests', fmt: fPct, max: 100 });
      dataTable(c, ['Type', ...G.map(g => g.label + ' %')], FIRST_KINDS.map((k, i) => [k, ...series.map(s => fPct(s.values[i]))]));
    }
    // 3. per mission
    {
      const c = card('cPerMission', 'Coach requests by mission', 'Mean requests per session in each coach mission.');
      const cats = COACH_MISSIONS.map(m => `M${MID.indexOf(m) + 1}`);
      const series = G.map(g => ({ label: g.label, cls: g.cls, values: COACH_MISSIONS.map(m => mean(g.items.map(s => s.hintsByMission[m] || 0))) }));
      if (!list.length) empty(c, 'No sessions match the filters.'); else lines(c, cats, series, { yLabel: 'requests / session' });
      dataTable(c, ['Mission', ...G.map(g => g.label)], COACH_MISSIONS.map((m, i) => [`${i + 4}. ${MISSIONS[i + 3][1]}`, ...series.map(s => f1(s.values[i]))]));
    }
    // 4. solutions viewed vs declined
    {
      const c = card('cSolution', 'Worked solutions', 'Mean per session: solutions viewed, and times a student chose a hint instead at the confirmation step.');
      const cats = ['Solutions viewed', 'Declined at confirmation'];
      const series = G.map(g => ({ label: g.label, cls: g.cls, values: [mean(g.items.map(s => s.kinds.Solution)), mean(g.items.map(s => s.solutionDeclined))],
        notes: [`${fPct(pct(g.items.filter(s => s.kinds.Solution > 0).length, g.items.length))} of sessions viewed any`, `n = ${g.items.length}`] }));
      if (!list.length) empty(c, 'No sessions match the filters.'); else groupedBars(c, cats, series, { yLabel: 'mean per session' });
      dataTable(c, ['Measure', ...G.map(g => g.label)], [['Solutions viewed / session', ...series.map(s => f1(s.values[0]))], ['Declined / session', ...series.map(s => f1(s.values[1]))],
        ['Sessions with any solution', ...G.map(g => fPct(pct(g.items.filter(s => s.kinds.Solution > 0).length, g.items.length)))]]);
    }
    // 4b. tokens per session
    {
      const c = card('cSessionTokens', 'Tokens per session', '');
      const ctl = document.createElement('span'); ctl.className = 'controls';
      const sel = document.createElement('select'); sel.setAttribute('aria-label', 'Token type');
      [['total', 'Prompt + output'], ['prompt', 'Prompt tokens'], ['output', 'Output tokens']].forEach(([v, l]) => { const o = document.createElement('option'); o.value = v; o.textContent = l; sel.appendChild(o); });
      sel.value = c.dataset.metric || 'total'; ctl.appendChild(sel); c.insertBefore(ctl, c.firstChild);
      sel.addEventListener('change', () => { c.dataset.metric = sel.value; render(); });
      const sub = document.createElement('p'); sub.className = 'sub'; sub.textContent = 'Each dot is one session; bar = mean. Prompt tokens include the code, question and conversation the coach re-reads.'; c.appendChild(sub);
      const val = s => (sel.value === 'prompt' ? s.promptTok : sel.value === 'output' ? s.outputTok : s.promptTok + s.outputTok);
      const kfmt = v => (v >= 1000 ? trim(v / 1000) + 'k' : String(Math.round(v)));
      const pts = G.flatMap(g => g.items.filter(s => val(s) > 0).map(s => ({ cat: g.label, cls: g.cls, v: val(s), tip: [`${val(s).toLocaleString()} tokens`, `${s.participant} · ${g.label}`, `${s.promptTok.toLocaleString()} prompt · ${s.outputTok.toLocaleString()} output`, `${s.requests} coach requests`] })));
      strip(c, G.map(g => g.label), pts, { yLabel: 'tokens per session', fmt: kfmt });
      dataTable(c, ['Group', 'Sessions', 'Mean prompt', 'Mean output', 'Mean total', 'Median total'], G.map(g => [g.label, g.items.length,
        Math.round(mean(g.items.map(s => s.promptTok))), Math.round(mean(g.items.map(s => s.outputTok))), Math.round(mean(g.items.map(s => s.promptTok + s.outputTok))), Math.round(median(g.items.map(s => s.promptTok + s.outputTok)))]));
    }
    // 4c. where the tokens go
    {
      const c = card('cTokenShare', 'Where the tokens go', 'Share of each group\'s total tokens (prompt + output), by type of help.');
      const series = G.map(g => {
        const per = Object.fromEntries(KINDS.map(k => [k, 0])); let tot = 0;
        g.items.forEach(s => s.reqs.forEach(r => { const t = r.prompt + r.output; per[r.kind] += t; tot += t; }));
        return { label: g.label, cls: g.cls, values: KINDS.map(k => pct(per[k], tot)), notes: KINDS.map(k => `${per[k].toLocaleString()} of ${tot.toLocaleString()} tokens`) };
      });
      if (!list.length) empty(c, 'No sessions match the filters.'); else groupedBars(c, KINDS.map(k => k.replace(' ', '\n')), series, { yLabel: '% of tokens', fmt: fPct });
      dataTable(c, ['Type', ...G.map(g => g.label + ' %')], KINDS.map((k, i) => [k, ...series.map(s => fPct(s.values[i]))]));
    }
    // 5. session energy
    {
      const c = card('cSessionEnergy', 'Coach energy per session', 'Each dot is one session (midpoint of its recorded range; whisker = range). Bar = mean.');
      const pts = G.flatMap(g => g.items.filter(s => sessE(s)[1] > 0).map(s => { const [lo, hi] = sessE(s); return { cat: g.label, cls: g.cls, v: (lo + hi) / 2, lo, hi, tip: [fWh((lo + hi) / 2), `${s.participant} · ${g.label}`, `range ${fWh(lo)}–${fWh(hi)}`, `${s.requests} requests · ${s.promptTok + s.outputTok} tokens`] }; }));
      strip(c, G.map(g => g.label), pts, { yLabel: 'energy per session', fmt: fWh, log: true });
      dataTable(c, ['Group', 'Sessions', 'Mean (mid)', 'Median (mid)'], G.map(g => { const v = g.items.filter(s => sessE(s)[1] > 0).map(s => (sessE(s)[0] + sessE(s)[1]) / 2); return [g.label, v.length, fWh(mean(v)), fWh(median(v))]; }));
    }
    // 6. per request by kind
    {
      const c = card('cPerRequest', 'Cost of one request, by type of help', '');
      const ctl = document.createElement('span'); ctl.className = 'controls';
      const sel = document.createElement('select'); sel.setAttribute('aria-label', 'Measure');
      [['energy', 'Energy'], ['output', 'Output tokens'], ['prompt', 'Prompt tokens']].forEach(([v, l]) => { const o = document.createElement('option'); o.value = v; o.textContent = l; sel.appendChild(o); });
      sel.value = c.dataset.metric || 'energy'; ctl.appendChild(sel); c.insertBefore(ctl, c.firstChild);
      sel.addEventListener('change', () => { c.dataset.metric = sel.value; render(); });
      const metric = sel.value;
      const sub = document.createElement('p'); sub.className = 'sub'; sub.textContent = 'Each dot is one request; bar = geometric mean.'; c.appendChild(sub);
      const pts = G.flatMap(g => g.items.flatMap(s => s.reqs.filter(r => metric !== 'energy' || reqOk(r)).map(r => {
        const v = metric === 'energy' ? (r.hi != null ? (r.lo + r.hi) / 2 : NaN) : r[metric];
        return { cat: r.kind.replace('Explain error', 'Error').replace('Regenerate', 'Regen.').replace('Follow-up', 'Follow-up'), cls: g.cls, v, lo: metric === 'energy' ? r.lo : null, hi: metric === 'energy' ? r.hi : null,
          tip: [metric === 'energy' ? fWh(v) : `${v} tokens`, `${r.kind} · ${g.label} · ${s.participant}`, `${r.prompt} in / ${r.output} out tokens`, `basis: ${r.basis}${r.meanW ? ` · ${Math.round(r.meanW)} W` : ''}`] };
      })));
      const cats = ['Nudge', 'Point', 'Explain', 'Error', 'Solution', 'Follow-up', 'Regen.'];
      strip(c, cats, pts, { yLabel: metric === 'energy' ? 'energy per request' : metric + ' tokens', fmt: metric === 'energy' ? fWh : v => (v >= 1000 ? (v / 1000).toFixed(1) + 'k' : String(Math.round(v))), log: true });
    }
    // basis note
    {
      const bases = {}; list.forEach(s => Object.entries(s.bases).forEach(([k, v]) => (bases[k] = (bases[k] || 0) + v)));
      const parts = Object.entries(bases).map(([k, v]) => `${v} ${k}`);
      $('basisNote').textContent = parts.length ? `Coach-request energy records in this selection: ${parts.join(', ')}. Energy charts show: ${basisSel() === 'all' ? 'all bases combined (mixing bases is not recommended)' : basisSel() + ' records only'}.` : '';
    }
    // 7. runs per mission
    {
      const c = card('cRuns', 'Runs per mission', 'Mean code runs per session (effort to reach a passing solution).');
      const cats = MID.map((m, i) => `M${i + 1}`);
      const series = G.map(g => ({ label: g.label, cls: g.cls, values: MID.map(m => mean(g.items.map(s => s.runsByMission[m] || 0))) }));
      if (!list.length) empty(c, 'No sessions match the filters.'); else groupedBars(c, cats, series, { yLabel: 'runs / session' });
      dataTable(c, ['Mission', ...G.map(g => g.label)], MID.map((m, i) => [`${i + 1}. ${MISSIONS[i][1]}`, ...series.map(s => f1(s.values[i]))]));
    }
    // 8. challenges
    {
      const c = card('cChallenges', 'Comparison challenges correct', 'Resource group only (the control group has matched reflections instead).');
      const res = list.filter(s => s.condition === 'resource');
      const vals = CHALLENGES.map(([id]) => { const a = res.filter(s => id in s.challenge); return { v: pct(a.filter(s => s.challenge[id]).length, a.length), n: a.length }; });
      if (!res.length) empty(c, 'No resource-group sessions in this selection.');
      else groupedBars(c, CHALLENGES.map(([, l]) => l.replace(' ', '\n')), [{ label: 'Resource', cls: 'res', values: vals.map(v => v.v), notes: vals.map(v => `n = ${v.n}`) }], { yLabel: '% correct', fmt: fPct, max: 100 });
      dataTable(c, ['Challenge', '% correct', 'n'], CHALLENGES.map(([, l], i) => [l, fPct(vals[i].v), vals[i].n]));
    }
    // 9. briefing checks
    {
      const c = card('cBriefing', 'Briefing quick check correct (first answer)', 'Resource briefings cover energy and water; control briefings cover rover engineering, so compare trends, not levels.');
      const cats = MID.map((m, i) => `M${i + 1}`);
      const series = G.map(g => ({ label: g.label, cls: g.cls, values: MID.map(m => { const a = g.items.filter(s => m in s.briefing); return pct(a.filter(s => s.briefing[m]).length, a.length); }) }));
      if (!list.length) empty(c, 'No sessions match the filters.'); else lines(c, cats, series, { yLabel: '% correct', fmt: fPct, max: 100 });
      dataTable(c, ['Mission', ...G.map(g => g.label + ' %')], MID.map((m, i) => [`${i + 1}. ${MISSIONS[i][1]}`, ...series.map(s => fPct(s.values[i]))]));
    }
    // 10. time per mission
    {
      const c = card('cTime', 'Active time per mission', 'Median minutes from entering a mission to completing it.');
      const cats = MID.map((m, i) => `M${i + 1}`);
      const series = G.map(g => ({ label: g.label, cls: g.cls, values: MID.map(m => median(g.items.map(s => s.secondsByMission[m]).filter(Number.isFinite)) / 60) }));
      if (!list.length) empty(c, 'No sessions match the filters.'); else groupedBars(c, cats, series, { yLabel: 'minutes (median)' });
      dataTable(c, ['Mission', ...G.map(g => g.label)], MID.map((m, i) => [`${i + 1}. ${MISSIONS[i][1]}`, ...series.map(s => f1(s.values[i]))]));
    }
    renderTable(list);
  }

  function renderKpis(G) {
    const box = $('kpis'); box.replaceChildren();
    const items = [
      ['Sessions', g => String(g.items.length)],
      ['Finished all 10', g => fPct(pct(g.items.filter(s => s.complete).length, g.items.length))],
      ['Mission 10 solved', g => fPct(pct(g.items.filter(s => s.launchDone).length, g.items.length))],
      ['Median active time (min)', g => f1(median(g.items.map(s => s.activeMin)))],
      ['Coach requests / session', g => f1(mean(g.items.map(s => s.requests)))],
      ['Tokens / session', g => f1(mean(g.items.map(s => s.promptTok + s.outputTok)))],
      ['Coach energy / session', g => fWh(mean(g.items.filter(s => sessE(s)[1] > 0).map(s => (sessE(s)[0] + sessE(s)[1]) / 2)))]];
    for (const [label, fn] of items) {
      const k = document.createElement('div'); k.className = 'kpi';
      const s = document.createElement('span'); s.textContent = label; k.appendChild(s);
      const v = document.createElement('div'); v.className = 'vals';
      G.forEach(g => { const d = document.createElement('div'); const b = document.createElement('b'); b.textContent = fn(g); const sm = document.createElement('small'); const i = document.createElement('i'); i.className = 'key ' + g.cls; sm.appendChild(i); sm.appendChild(document.createTextNode(g.label)); d.appendChild(b); d.appendChild(sm); v.appendChild(d); });
      k.appendChild(v); box.appendChild(k);
    }
  }

  // ------------------------------------------------------------ table + csv
  const COLS = [
    ['participant', 'Participant', s => s.participant], ['condition', 'Condition', s => s.condition], ['complete', 'Finished', s => (s.complete ? 'yes' : 'no')],
    ['missions', 'Missions', s => s.missions, 1], ['activeMin', 'Active min', s => +s.activeMin.toFixed(1), 1], ['runs', 'Runs', s => s.runs, 1],
    ['requests', 'Coach requests', s => s.requests, 1], ...KINDS.map(k => [k, k, s => s.kinds[k], 1]),
    ['solutionDeclined', 'Solution declined', s => s.solutionDeclined, 1], ['promptTok', 'Prompt tokens', s => s.promptTok, 1], ['outputTok', 'Output tokens', s => s.outputTok, 1],
    ['energy', 'Coach energy (Wh, mid)', s => (sessE(s)[1] > 0 ? +((sessE(s)[0] + sessE(s)[1]) / 2).toFixed(4) : ''), 1],
    ['challenges', 'Challenges correct', s => (Object.keys(s.challenge).length ? `${Object.values(s.challenge).filter(Boolean).length}/${Object.keys(s.challenge).length}` : '')],
    ['launch', 'Mission 10', s => (s.launchDone ? 'solved' : 'no')]];
  function renderTable(list) {
    const t = $('sessionTable'); t.replaceChildren();
    const head = document.createElement('tr');
    COLS.forEach(([key, label, , num]) => {
      const th = document.createElement('th'); th.textContent = label; if (num) th.className = 'num';
      th.setAttribute('scope', 'col'); th.tabIndex = 0;
      if (key === sortKey) th.setAttribute('aria-sort', sortDir > 0 ? 'ascending' : 'descending');
      const go = () => { sortDir = key === sortKey ? -sortDir : 1; sortKey = key; renderTable(filtered()); };
      th.addEventListener('click', go); th.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
      head.appendChild(th);
    });
    const thead = document.createElement('thead'); thead.appendChild(head); t.appendChild(thead);
    const col = COLS.find(c => c[0] === sortKey) || COLS[0];
    const rows = [...list].sort((a, b) => { const x = col[2](a), y = col[2](b); return (x > y ? 1 : x < y ? -1 : 0) * sortDir; });
    const tb = document.createElement('tbody');
    rows.forEach(s => { const tr = document.createElement('tr'); COLS.forEach(([, , fn, num]) => { const td = document.createElement('td'); td.textContent = fn(s); if (num) td.className = 'num'; tr.appendChild(td); }); tb.appendChild(tr); });
    t.appendChild(tb);
  }
  function exportCsv() {
    const esc = v => { const s = String(v ?? ''); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const lines = [COLS.map(c => esc(c[1])).join(',')].concat(filtered().map(s => COLS.map(c => esc(c[2](s))).join(',')));
    const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'scout_sessions_summary.csv'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // ------------------------------------------------------------ wiring
  $('pickFolder').addEventListener('change', e => readFiles(e.target.files));
  $('pickFiles').addEventListener('change', e => readFiles(e.target.files));
  const loader = $('loader');
  ['dragenter', 'dragover'].forEach(t => document.addEventListener(t, e => { e.preventDefault(); loader.classList.add('dragover'); }));
  ['dragleave', 'drop'].forEach(t => document.addEventListener(t, e => { e.preventDefault(); if (t === 'drop' || e.target === document.documentElement) loader.classList.remove('dragover'); }));
  document.addEventListener('drop', e => { if (e.dataTransfer?.files?.length) readFiles(e.dataTransfer.files); });
  ['fCondition', 'fComplete', 'fHideTest'].forEach(id => $(id).addEventListener('change', render));
  $('fBasis').addEventListener('change', () => { $('fBasis').dataset.touched = '1'; render(); });
  $('exportCsv').addEventListener('click', exportCsv);
  window.addEventListener('scroll', () => (tip.hidden = true), { passive: true });
})();
