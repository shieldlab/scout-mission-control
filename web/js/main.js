// Scout Mission Control v5 - application wiring.
import { api } from './api.js';
import { $, esc, amount, basisChip, download, reducedMotion } from './util.js';
import { readStudyParams, loadSession, freshSession, compatibleSession, Recorder } from './store.js';
import { renderBriefing, glossaryHTML } from './briefing.js';
import { estimateRequest, estimateLabel, formatResponse, kindLabel } from './coach.js';
import { sceneSVG } from './scene.js';
import { sessionTotals } from './scenarios.js';
import { CHALLENGES } from './scenario-library.js';
import { renderChallenge } from './challenge.js';

const params = readStudyParams();
const content = await api.content();
const MISSIONS = content.missions;
const PHASES = content.phases;

let { session, resumed } = loadSession(MISSIONS, params);
let status = null;           // /api/status payload
let busy = false;            // a run or hint is in flight
let currentRun = null;       // run id for Stop
let zoom = 1;

const rec = new Recorder(session, {
  onChange: () => { $('eventCount').textContent = session.events.length; },
  onStorageError: () => { $('saveStatus').textContent = 'Browser storage is full. Export the session now.'; },
});

const m = () => MISSIONS[session.mission];
const s = () => session.missions[session.mission];
const resourceCondition = () => session.condition === 'resource';
const passed = () => s().runCode === s().code && s().results?.results?.length === m().tests.length && s().results.results.every(r => r.pass);

// ---------------------------------------------------------------- utilities
function toast(text) {
  const t = $('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), 4000);
}

function dialog(title, html, { log = true } = {}) {
  $('dialogTitle').textContent = title;
  $('dialogBody').innerHTML = html;
  if (!$('dialog').open) $('dialog').showModal();
  if (log) rec.log('panel_open', { panel: title });
}

function setBusy(value) {
  busy = value;
  const locked = busy || s().done;
  $('code').readOnly = locked;
  $('run').disabled = locked;
  $('restore').disabled = locked;
  $('stopRun').disabled = !currentRun;
  document.querySelectorAll('[data-hint-level], #question, #showSolution, [data-regen], #followupSend, #followupText, [name="assistant"]').forEach(b => (b.disabled = locked));
  if ($('explainError')) $('explainError').disabled = locked || !lastRunProblem();
  document.querySelectorAll('[data-mission]').forEach(b => (b.disabled = busy || b.dataset.locked === '1'));
}

// ---------------------------------------------------------------- rendering
function renderTrail() {
  const done = session.missions.filter(x => x.done).length;
  $('progressText').textContent = `${done} / ${MISSIONS.length} missions complete`;
  $('progress').innerHTML = MISSIONS.map((_, i) => `<i class="${session.missions[i].done ? 'done' : i === session.mission ? 'current' : ''}"></i>`).join('');
  $('missionList').innerHTML = MISSIONS.map((mission, i) => {
    const locked = i > 0 && !session.missions[i - 1].done;
    const heading = i === 0 || mission.phase !== MISSIONS[i - 1].phase
      ? `<li class="phaseheading" aria-hidden="true"><span>${esc(PHASES[mission.phase].title)}</span><span>${PHASES[mission.phase].range}</span></li>` : '';
    return `${heading}<li><button data-mission="${i}" data-locked="${locked ? 1 : 0}" class="missionbutton ${i === session.mission ? 'active' : ''} ${session.missions[i].done ? 'done' : ''}"
      ${i === session.mission ? 'aria-current="step"' : ''} ${locked || busy ? 'disabled' : ''}>
      <span class="number" aria-hidden="true">${session.missions[i].done ? '✓' : i + 1}</span>
      <span>${esc(mission.short)}<span class="sr-only">${session.missions[i].done ? ', complete' : locked ? ', locked' : ''}</span></span></button></li>`;
  }).join('');
  document.querySelectorAll('[data-mission]').forEach(button => button.addEventListener('click', () => {
    const target = Number(button.dataset.mission);
    if (target === session.mission) return;
    rec.flushSnapshot(s().code);
    rec.log('mission_leave');
    session.mission = target;
    rec.log('mission_enter');
    render();
  }));
}

function renderScene() {
  $('scene').innerHTML = sceneSVG({
    missions: MISSIONS, progress: session.missions, current: session.mission,
    passedNow: passed() || s().done, stdout: s().results?.stdout, zoom,
  });
  $('worldStatus').textContent = passed() || s().done ? m().success
    : s().results ? 'The console shows what your code actually did.'
    : session.mission === 0 ? 'Your code will give Scout its first voice.' : `Next system: ${m().short.toLowerCase()}.`;
}

function renderLineNumbers() {
  const lines = $('code').value.split('\n').length;
  $('lineNumbers').textContent = Array.from({ length: lines }, (_, i) => i + 1).join('\n');
}

const TIPS = [
  [/unterminated string|EOL while scanning/, 'Check that every opening quotation mark has a matching closing mark.'],
  [/IndentationError|unexpected indent|expected an indented block/, 'Check indentation: lines inside a block need four spaces.'],
  [/NameError/, 'Check spelling, and define each variable before you use it.'],
  [/SyntaxError/, 'Python could not read a line. Look for a missing colon, bracket or quotation mark on the line shown.'],
  [/TypeError/, 'A value has the wrong type for this operation, e.g. adding text to a number.'],
];

function renderTests() {
  const result = s().results;
  $('stdout').textContent = result?.stdout?.trim() || (result ? (m().fn ? 'No printed output. Return values are checked below.' : 'No printed output.') : 'Your rover’s output will appear here.');
  const passCount = result?.results?.filter(r => r.pass).length || 0;
  $('testSummary').textContent = result ? `${passCount} / ${m().tests.length} checks passed` : 'Waiting for a run';
  $('tests').innerHTML = m().tests.map((t, i) => {
    const r = result?.results?.[i];
    const info = t.inputs ? Object.entries(t.inputs).map(([k, v]) => `${k} = ${JSON.stringify(v)}`).join(', ')
      : t.kind === 'call' ? `${m().fn}(${t.args.map(v => JSON.stringify(v)).join(', ')})` : '';
    const state = r ? (r.pass ? 'pass' : 'fail') : result?.error ? 'fail' : '';
    return `<li class="testrow ${state}"><span class="symbol" aria-hidden="true">${r ? (r.pass ? '✓' : '×') : '○'}</span>
      <div>${esc(t.name)}${info ? ` <code>${esc(info)}</code>` : ''}${r && !r.pass ? `<code class="detail">${esc(r.error || `Got ${r.actual}; expected ${r.expected}`)}</code>` : ''}</div>
      <span class="result">${r ? (r.pass ? 'Passed' : 'Try again') : result?.error ? 'Not run' : 'Ready'}</span></li>`;
  }).join('');
  const errors = (result?.results || []).map(r => r.error || '').join(' ') + (result?.error || '');
  const tip = TIPS.find(([re]) => re.test(errors))?.[1];
  $('runNotice').textContent = result?.error || tip
    || (passed() ? 'All checks passed. Finish the mission below.' : result ? 'Not quite yet. Read the failing check, change one thing, and run again.' : 'Run the starter first to see what it does.');
}

function tokenTotals(missionIndex = null) {
  const list = missionIndex == null ? session.missions.flatMap(x => x.hints) : session.missions[missionIndex].hints;
  return list.reduce((t, h) => ({ prompt: t.prompt + (h.tokens?.prompt || 0), output: t.output + (h.tokens?.output || 0),
    estimated: t.estimated || Boolean(h.tokensEstimated) }), { prompt: 0, output: 0, estimated: false });
}
const fmtInt = n => n.toLocaleString('en-US');

function renderObservatory() {
  const box = $('observatory');
  box.hidden = !resourceCondition();
  if (box.hidden) return;
  const records = session.events.filter(e => e.resource).map(e => e.resource);
  const t = sessionTotals(records);
  const runs = session.events.filter(e => e.type === 'run_result').length;
  const hintsN = session.events.filter(e => e.type === 'hint_delivered').length;
  box.innerHTML = `<div class="obs-head"><span class="eyebrow"><i class="live-dot" aria-hidden="true"></i> RESOURCE OBSERVATORY</span>
      <span class="obs-bases">${t.bases.length ? t.bases.map(basisChip).join(' ') : basisChip('unknown')}</span>
      <button id="ledgerButton" class="link">Ledger & evidence ↗</button></div>
    <div class="readouts">
      <div><span>ENERGY · KNOWN SUBTOTAL</span><strong>${t.count - t.energyUnknown ? amount(t.energy) : '—'}</strong><small>${t.energyUnknown} event${t.energyUnknown === 1 ? '' : 's'} with unknown energy (not zero)</small></div>
      <div><span>ELECTRICITY-RELATED WATER</span><strong>${t.count - t.waterUnknown ? amount(t.water, 'water') : '—'}</strong><small>${t.waterUnknown} unknown · no data-center cooling in this local boundary</small></div>
      <div><span>SESSION ACTIVITY</span><strong>${runs} <em>runs</em> \u00b7 ${hintsN} <em>hints</em></strong><small>${(() => { const tt = tokenTotals(); return `${tt.estimated ? '\u2248 ' : ''}${fmtInt(tt.prompt)} tokens in \u00b7 ${fmtInt(tt.output)} out. `; })()}Asking for help never costs progress.</small></div>
    </div>`;
  $('ledgerButton').onclick = showLedger;
}

let assistantChoice = 'small_local';

function lastRunProblem() {
  const r = s().results;
  if (!r) return '';
  if (r.error) return r.error;
  const failed = (r.results || []).map((x, i) => [x, m().tests[i]]).filter(([x]) => !x.pass);
  return failed.map(([x, t]) => `${t.name}: ${x.error || `Got ${x.actual}; expected ${x.expected}`}`).join('\n');
}

function threadHistory(threadId, beforeId = null) {
  const out = [];
  for (const h of s().hints) {
    if (h.id === beforeId) break;
    if (h.threadId === threadId && !h.failed) out.push({ q: h.question || kindLabel(h), a: h.text });
  }
  return out;
}

function renderCoach() {
  const assistance = m().assistance;
  const panel = $('support');
  $('toolkitTitle').textContent = assistance === 'guide' ? 'Class reminder' : assistance === 'none' ? 'Independent flight' : 'Mission coach';
  if (assistance === 'guide') {
    panel.innerHTML = `<div class="guidecard"><h3>Remember from class</h3><p>${esc(m().guide)}</p></div><p class="micro">You learned this in your Python class. The coach unlocks at mission 4.</p>`;
    return;
  }
  if (assistance === 'none') {
    panel.innerHTML = '<div class="guidecard"><h3>You have the controls</h3><p>This final mission is independent: use the syntax guide and the checks. It shows what you can do without the coach.</p></div>';
    return;
  }
  const llm = status?.ollama?.available;
  const profiles = status?.assistantProfiles || {};
  const showCost = resourceCondition();
  const draft = $('question')?.value ?? '';
  const est = (kind, level = 1) => showCost ? estimateLabel(estimateRequest(profiles[assistantChoice], { goal: m().goal, code: s().code, question: draft, kind, level })) : '';
  const problem = lastRunProblem();
  const latest = s().hints.at(-1);
  if (status?.singleModel) assistantChoice = 'small_local';
  panel.innerHTML = `${status?.singleModel ? '' : `<fieldset class="modelpick"><legend>Assistant</legend>
      <label class="option"><input type="radio" name="assistant" value="small_local" ${assistantChoice === 'small_local' ? 'checked' : ''}> Small model \u00b7 on this computer</label>
      <label class="option"><input type="radio" name="assistant" value="large_cloud" ${assistantChoice === 'large_cloud' ? 'checked' : ''}> Large model \u00b7 cloud <span class="micro">(simulated)</span></label>
    </fieldset>`}
    <label class="smalllabel" for="question">What have you tried? <span>(optional)</span></label>
    <textarea id="question" rows="3" placeholder="I expected\u2026 but my code\u2026">${esc(draft)}</textarea>
    <div class="hintlevels" role="group" aria-label="Hint level">
      <button data-hint-level="1"><b>Nudge</b><span>a question to think about</span><em>${est('hint', 1)}</em></button>
      <button data-hint-level="2"><b>Point</b><span>where to look</span><em>${est('hint', 2)}</em></button>
      <button data-hint-level="3"><b>Explain</b><span>the idea, with another example</span><em>${est('hint', 3)}</em></button>
    </div>
    <div class="coachrow">
      <button id="explainError" class="secondary" ${problem ? '' : 'disabled'} title="${problem ? 'Explain the latest error or failing check' : 'Run your code first; available when something fails'}">Explain my error <em>${est('error')}</em></button>
      <button id="showSolution" class="ghost">Show a solution <em>${est('solution')}</em></button>
    </div>
    ${showCost ? `<p class="micro">\u2248 values are estimates before you ask${profiles[assistantChoice]?.calibrated ? ', from measurements on this server' : ', from declared ranges'}. The ledger shows what each request recorded.</p>` : ''}
    <p class="micro">Text source: ${llm ? `local model <b>${esc(status.config.model)}</b> on this computer. Generated text can be wrong; check it with the tests.` : '<b>authored hints</b> written by the designers (no local model detected).'}${'' /* large model text note */}</p>
    <ol class="responses">${s().hints.slice().reverse().map(h => `<li class="response ${h.kind === 'solution' ? 'solution' : ''}" data-hint="${h.id}">
        <small>${h.assistant === 'large_cloud' ? 'Large \u00b7 cloud (simulated)' : status?.singleModel ? 'This computer' : 'Small \u00b7 this computer'} \u00b7 ${esc(kindLabel(h))}${h.followUp ? ' \u00b7 follow-up' : ''}${h.regenerate ? ' \u00b7 regenerated' : ''}
          \u00b7 ${h.source === 'local_llm' ? esc(h.model) : 'authored'}${h.leakGuard?.withheld ? ' \u00b7 withheld by answer guard' : ''}</small>
        ${formatResponse(h.text)}
        ${showCost && h.tokens ? `<p class="tokens" title="Longer prompts and replies need more computation">${h.tokensEstimated ? '\u2248 ' : ''}${h.tokens.prompt} tokens in \u00b7 ${h.tokens.output} tokens out</p>` : ''}
        <div class="respactions"><button class="link" data-regen="${h.id}">Regenerate</button></div>
        ${h.id === latest?.id && h.kind !== 'solution' ? `<div class="followup"><label class="sr-only" for="followupText">Follow-up question</label>
          <input id="followupText" placeholder="Ask a follow-up about this answer\u2026"><button class="secondary" id="followupSend">Ask${showCost ? ` <em>${estimateLabel(estimateRequest(profiles[assistantChoice], { goal: m().goal, code: s().code, history: threadHistory(h.threadId), kind: h.kind || 'hint', level: h.level }))}</em>` : ''}</button></div>` : ''}
      </li>`).join('')}</ol>`;
  panel.querySelectorAll('[name="assistant"]').forEach(r => r.addEventListener('change', () => {
    assistantChoice = r.value; rec.log('assistant_choice', { assistant: assistantChoice }); renderCoach();
  }));
  $('question').addEventListener('change', () => renderCoach());
  panel.querySelectorAll('[data-hint-level]').forEach(b => b.addEventListener('click', () => requestHint({ kind: 'hint', level: Number(b.dataset.hintLevel) })));
  $('explainError').addEventListener('click', () => requestHint({ kind: 'error', level: 2, error: lastRunProblem() }));
  $('showSolution').addEventListener('click', confirmSolution);
  panel.querySelectorAll('[data-regen]').forEach(b => b.addEventListener('click', () => {
    const h = s().hints.find(x => x.id === b.dataset.regen);
    requestHint({ kind: h.kind || 'hint', level: h.level, question: h.question, error: h.error, threadId: h.threadId,
      history: threadHistory(h.threadId, h.id), regenerate: true, assistant: h.assistant });
  }));
  $('followupSend')?.addEventListener('click', () => {
    const q = $('followupText').value.trim();
    if (!q) return;
    requestHint({ kind: latest.kind || 'hint', level: latest.level, question: q, threadId: latest.threadId, history: threadHistory(latest.threadId) });
  });
}

function confirmSolution() {
  dialog('Show a full solution?', `<p>A worked solution lets you move on, but students usually learn more by trying a hint first.</p>
    <p>You will still need to run the code and finish the mission yourself.</p>
    <button id="solutionYes" class="primary">Show the solution</button> <button id="solutionNo" class="secondary">Try a hint first</button>`, { log: false });
  const decide = yes => { rec.log('solution_confirm', { confirmed: yes }); $('dialog').close(); if (yes) requestHint({ kind: 'solution', level: 3 }); };
  $('solutionYes').onclick = () => decide(true);
  $('solutionNo').onclick = () => decide(false);
}

function renderReview() {
  const review = $('review');
  review.hidden = !passed() && !s().done;
  if (review.hidden) return;
  const answers = s().answers;
  const quiz = m().quiz;
  const challenge = resourceCondition() && m().challenge ? CHALLENGES[m().challenge] : null;
  const controlPrompt = !resourceCondition() && m().controlPrompt;
  const needsReflection = m().reflection || controlPrompt;
  review.innerHTML = `<span class="badge">✓ ${session.mission === MISSIONS.length - 1 ? 'EXPEDITION READY' : 'SYSTEM ACTIVATED'}</span>
    <h2>${esc(m().success)}</h2><p>${esc(m().conceptNote)}</p>
    ${quiz ? `<fieldset class="quiz" ${answers ? 'disabled' : ''}><legend>${esc(quiz.q)}</legend>${quiz.options.map((o, i) => `<label class="option"><input type="radio" name="quiz" value="${i}" ${(answers?.quiz ?? s().draftQuiz) === i ? 'checked' : ''}> ${esc(o)}</label>`).join('')}</fieldset>
      ${answers ? `<p class="answerfeedback">${answers.quizCorrect ? 'Correct.' : 'Not quite.'} ${esc(quiz.explain)}</p>` : ''}` : ''}
    <div id="challengeSlot"></div>
    ${needsReflection ? `<label class="questiontitle" for="reflection">${esc(controlPrompt || 'What did you change, and which check helped you verify it?')}</label>
      <textarea id="reflection" rows="3" ${answers ? 'disabled' : ''}>${esc(s().reflection)}</textarea>` : ''}
    ${answers ? `<div class="completion"><p class="micro">Mission saved. Learning checks are recorded separately from resource use.</p>
      <button id="next" class="primary">${session.mission === MISSIONS.length - 1 ? 'View expedition report' : `Next: ${esc(MISSIONS[session.mission + 1].short)}`}</button></div>`
      : '<button id="complete" class="primary">Finish mission</button>'}`;

  if (challenge) {
    renderChallenge($('challengeSlot'), challenge, s().challenge, result => {
      s().challenge = result;
      rec.log('challenge_answer', { challenge: challenge.id, ...result });
      renderReview();
    });
  }
  review.querySelectorAll('[name="quiz"]').forEach(r => r.addEventListener('change', () => { s().draftQuiz = Number(r.value); rec.save(); }));
  $('reflection')?.addEventListener('input', e => { s().reflection = e.target.value; });
  $('reflection')?.addEventListener('change', e => rec.log('reflection_saved', { text: e.target.value }));
  $('complete')?.addEventListener('click', () => {
    const choice = review.querySelector('[name="quiz"]:checked');
    s().reflection = $('reflection')?.value ?? s().reflection;
    const missing = (quiz && !choice) || (challenge && !s().challenge) || (needsReflection && !s().reflection.trim());
    if (missing) { toast('Answer the review questions before finishing.'); return; }
    s().answers = quiz ? { quiz: Number(choice.value), quizCorrect: Number(choice.value) === quiz.correct } : {};
    s().done = true;
    rec.log('mission_complete', { code: s().code, answers: s().answers, reflection: s().reflection, runs: s().runs, hints: s().hints.length });
    render();
    if (!reducedMotion()) document.querySelector('.world').classList.add('celebrate');
    setTimeout(() => document.querySelector('.world').classList.remove('celebrate'), 1600);
    $('next')?.focus();
  });
  $('next')?.addEventListener('click', () => {
    if (session.mission === MISSIONS.length - 1) { showReport(); return; }
    session.mission += 1;
    rec.log('mission_enter');
    render();
    $('missionTitle').focus();
  });
}

let briefingJustAnswered = null; // keep the feedback visible right after answering
function renderBriefingPanel() {
  const resource = resourceCondition();
  renderBriefing($('briefingSlot'), {
    brief: resource ? m().briefing : m().controlBriefing,
    kind: resource ? 'resource' : 'control',
    saved: s().briefing,
    keepOpen: briefingJustAnswered === m().id,
    onCheck: result => {
      s().briefing = result;
      briefingJustAnswered = m().id;
      rec.log('briefing_check', { briefing: (resource ? m().briefing : m().controlBriefing).title, kind: resource ? 'resource' : 'control', ...result });
      renderBriefingPanel();
    },
    onUse: () => rec.log('calculator_use', { calculator: m().briefing?.calc }),
    onToggle: open => rec.log('briefing_toggle', { open }),
  });
}

function render() {
  const mission = m();
  $('phaseLabel').textContent = `${PHASES[mission.phase].title.toUpperCase()} · MISSION ${String(session.mission + 1).padStart(2, '0')}`;
  $('missionTitle').textContent = mission.title;
  $('missionStory').textContent = mission.story;
  $('missionConcept').textContent = mission.concept;
  $('fileName').textContent = mission.file;
  $('missionGoal').textContent = mission.goal;
  $('guide').textContent = mission.guide;
  $('syntax').open = false;
  $('code').value = s().code;
  $('editStatus').textContent = s().done ? 'Mission complete · code archived' : 'Ready when you are.';
  $('conditionTag').textContent = session.study ? `Study · ${session.participant}` : '';
  renderLineNumbers();
  renderTrail();
  renderScene();
  renderTests();
  renderObservatory();
  renderBriefingPanel();
  renderCoach();
  renderReview();
  $('glossary').hidden = !resourceCondition();
  $('tutorial').hidden = !resourceCondition() || Boolean(session.study);
  setBusy(busy);
}

// ---------------------------------------------------------------- actions
async function run() {
  if (busy || s().done) return;
  rec.flushSnapshot(s().code);
  const code = s().code;
  const runId = crypto.randomUUID();
  s().started = true;
  s().runs += 1;
  s().results = null;
  s().runCode = null;
  currentRun = runId;
  setBusy(true);
  $('run').textContent = 'Running…';
  rec.log('run_start', { runId, code });
  renderTests();
  renderReview();
  try {
    const { ok, data } = await api.run(m().id, runId, code);
    s().results = ok ? data : { results: [], error: data.error };
    s().runCode = code;
    const runStatus = data.timeout ? 'timeout' : data.stopped ? 'stopped' : data.error ? 'error' : data.results?.every(r => r.pass) ? 'passed' : 'failed_checks';
    rec.log('run_result', { runId, status: runStatus, results: data.results, error: data.error, pythonDurationMs: data.pythonDurationMs, resource: data.resource ?? null });
  } catch {
    s().results = { results: [], error: 'Lost contact with the local service. Is server.py still running?' };
    rec.log('run_result', { runId, status: 'service_unavailable', resource: null });
  } finally {
    currentRun = null;
    $('run').innerHTML = 'Run code <kbd>Ctrl ↵</kbd>';
    setBusy(false);
    renderTrail(); renderTests(); renderScene(); renderObservatory(); renderReview(); renderCoach();
    if (passed()) $('review').scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'nearest' });
  }
}

async function requestHint({ kind = 'hint', level = 1, question = null, error = '', threadId = null, history = [], regenerate = false, assistant = null } = {}) {
  if (busy || s().done || m().assistance !== 'coach') return;
  rec.flushSnapshot(s().code);
  const q = question ?? ($('question')?.value.trim() || '');
  const who = assistant || assistantChoice;
  const estimate = resourceCondition() ? estimateRequest(status?.assistantProfiles?.[who], { goal: m().goal, code: s().code, question: q, history, kind, level }) : null;
  s().started = true;
  setBusy(true);
  rec.log('hint_request', { kind, level, assistant: who, question: q, code: s().code, runsSoFar: s().runs,
    followUp: history.length > 0, regenerate, estimate: estimate ? { energyWh: estimate.energy, waterMl: estimate.water } : null });
  toast(kind === 'solution' ? 'Preparing a worked solution\u2026' : 'Coach is thinking\u2026');
  try {
    const { ok, data } = await api.hint({ missionId: m().id, code: s().code, question: q, level, kind, error, history, regenerate, assistant: who, source: 'auto' });
    if (!ok) { toast(data.error); rec.log('hint_error', { kind, level, assistant: who, message: data.error, resource: data.resource ?? null }); return; }
    const entry = { id: crypto.randomUUID(), threadId: threadId || crypto.randomUUID(), kind, level, assistant: who, question: q, error,
      followUp: history.length > 0, regenerate, text: data.text, source: data.source, model: data.model, leakGuard: data.leakGuard,
      tokens: { prompt: data.promptTokens, output: data.outputTokens }, tokensEstimated: Boolean(data.tokensEstimated), at: new Date().toISOString() };
    s().hints.push(entry);
    if (kind === 'solution') s().solutionViewed = true;
    rec.log('hint_delivered', { hint: entry, promptTokens: data.promptTokens, outputTokens: data.outputTokens, fallbackReason: data.fallbackReason, resource: data.resource ?? null });
  } catch {
    toast('Could not reach the local service.');
  } finally {
    $('toast').hidden = true;
    setBusy(false);
    renderCoach(); renderObservatory();
  }
}

async function stop() {
  if (!currentRun) return;
  rec.log('run_stop_request', { runId: currentRun });
  await api.stop(currentRun).catch(() => {});
}

// ---------------------------------------------------------------- dialogs
function showLedger() {
  const rows = session.events.filter(e => e.resource).slice(-40).reverse().map(e => {
    const r = e.resource;
    const label = { run_result: 'Code run', hint_delivered: `${kindLabel(e.hint || {}) || 'Hint'}${r.scenario ? ' (scenario)' : ''}${e.hint?.assistant === 'large_cloud' ? ' \u00b7 large cloud' : ''}`, hint_error: 'Failed hint request' }[e.type] || e.type;
    return `<tr><td>${esc(label)}<br><small>${esc(e.mission)} · ${(r.durationMs || 0).toFixed(0)} ms</small></td>
      <td>${amount(r.energyWh)} ${basisChip(r.energyBasis)}</td><td>${amount(r.waterMl, 'water')} ${basisChip(r.waterBasis)}</td></tr>`;
  }).join('');
  const cfg = status?.config || {};
  dialog('Resource ledger and evidence', `
    <div class="equation">E (Wh) = ∫ P(t) dt / 3600    W (mL) = E (Wh) × I<sub>grid</sub> (L/kWh)</div>
    <p>Each event shows <b>where its number comes from</b>. ${basisChip('measured')} hardware counter · ${basisChip('estimated')} your calibration · ${basisChip('authored')} declared teaching range · ${basisChip('unknown')} no evidence (never zero).</p>
    <p class="micro">This computer: GPU power ${status?.gpu?.available ? `measured (idle baseline ${status.gpu.baselineW != null ? status.gpu.baselineW.toFixed(0) + ' W' : 'not set'})` : 'not available'}; CPU energy counters ${esc(status?.rapl?.reason || 'unknown')}. Ranges like 1.2\u20134.1 mWh come from intervals, not error bars.</p>
    <div class="tablewrap"><table><thead><tr><th>Event</th><th>Energy</th><th>Water</th></tr></thead><tbody>${rows || '<tr><td colspan="3">No computational events yet.</td></tr>'}</tbody></table></div>
    <details><summary>Calibrate (instructor / researcher)</summary>
    <form id="calibration" class="form">
      <label>Ollama model <input id="cModel" value="${esc(cfg.model || '')}"></label>
      <label>Average power (W), measured externally <input id="cPower" type="number" min="0" step="any" value="${cfg.powerW ?? ''}"></label>
      <label>Power source, device and boundary <input id="cSource" value="${esc(cfg.source || '')}"></label>
      <label>Grid water intensity (L/kWh, consumption) <input id="cWater" type="number" min="0" step="any" value="${cfg.gridWaterLPerKwh ?? ''}"></label>
      <label>Water intensity source, region, year <input id="cWaterSource" value="${esc(cfg.waterSource || '')}"></label>
      <label class="inline"><input id="cTeaching" type="checkbox" ${cfg.useTeachingProfile ? 'checked' : ''}> Use the authored teaching profile when nothing better is available</label>
      <button class="primary">Save for future events</button>
      ${status?.gpu?.available ? '<button type="button" class="secondary" id="remeasureBaseline">Re-measure idle GPU power (10 s)</button>' : ''}
      <p class="micro">Changes never rewrite earlier events. Each event stores the inputs used.</p>
    </form></details>`);
  $('remeasureBaseline')?.addEventListener('click', async () => {
    toast('Measuring idle GPU power for 10 s. Keep the computer idle.');
    const res = await fetch('/api/baseline', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ seconds: 10 }) }).then(r => r.json());
    if (res.baselineW != null) { status.gpu.baselineW = res.baselineW; rec.log('gpu_baseline', res); toast(`Idle GPU baseline: ${res.baselineW.toFixed(0)} W`); }
  });
  $('calibration').addEventListener('submit', async e => {
    e.preventDefault();
    const { ok, data } = await api.config({ model: $('cModel').value, powerW: $('cPower').value, source: $('cSource').value,
      gridWaterLPerKwh: $('cWater').value, waterSource: $('cWaterSource').value, useTeachingProfile: $('cTeaching').checked });
    if (!ok) { toast(data.error); return; }
    status.config = data;
    rec.log('calibration_change', { config: data });
    $('dialog').close();
    toast('Saved. Earlier records are unchanged.');
  });
}

async function showReport() {
  const saved = await finishSession();
  const done = session.missions.filter(x => x.done);
  const quiz = done.filter(x => x.answers && 'quizCorrect' in x.answers);
  const challenges = session.missions.filter(x => x.challenge);
  const t = sessionTotals(session.events.filter(e => e.resource).map(e => e.resource));
  dialog('Expedition report', `
    <div class="reportcards">
      <div><b>${done.length}/${MISSIONS.length}</b><span>Missions complete</span></div>
      <div><b>${quiz.filter(x => x.answers.quizCorrect).length}/${quiz.length}</b><span>Coding checks, first answer</span></div>
      ${resourceCondition() ? `<div><b>${challenges.filter(x => x.challenge.correct).length}/${challenges.length}</b><span>Observatory challenges</span></div>` : ''}
    </div>
    <table class="mini"><thead><tr><th>Mission</th><th>Runs</th><th>Hints</th>${resourceCondition() ? '<th>Tokens in / out</th>' : ''}</tr></thead><tbody>
      ${MISSIONS.map((mission, i) => { const tt = tokenTotals(i); return `<tr><td>${esc(mission.short)}</td><td>${session.missions[i].runs}</td><td>${session.missions[i].hints.length}</td>${resourceCondition() ? `<td>${tt.prompt || tt.output ? `${fmtInt(tt.prompt)} / ${fmtInt(tt.output)}` : '\u2014'}</td>` : ''}</tr>`; }).join('')}</tbody></table>
    ${resourceCondition() ? `<p>Known resource subtotal: ${amount(t.energy)} and ${amount(t.water, 'water')} across ${t.count} events (${t.energyUnknown} unknown).</p>` : ''}
    <p class="micro">These in-game checks are exploratory, not validated measures of lasting learning. Hints and runs are shown to support reflection, not as a score.</p>
    <div class="endsave ${saved.serverOk === false ? 'warn' : ''}">
      <p><b>${saved.serverOk === false ? '\u26a0 Your session could not be saved to file.' : 'Your session is saved.'}</b></p>
      <ul>
        ${saved.serverOk === null ? '' : `<li>${saved.serverOk ? `Saved to file \u2713 <code>${esc(serverSave.file || '')}</code>` : 'File save failed. Please tell the researcher before you log out.'}</li>`}
        <li>Copy: ${saved.downloaded ? 'downloaded to this computer \u2713' : 'use the button below to download it again'}</li>
      </ul>
      <p>${saved.serverOk === false ? 'Do not log out yet.' : 'Thank you! You can now close the browser and log out.'}</p>
    </div>
    <button class="secondary" id="reportExport">Download session file again</button>`);
  $('reportExport').onclick = exportSession;
}

function showJournal() {
  dialog('Expedition journal', `<p>${session.events.length} events in this session. The export contains all of them.</p>
    <button id="journalExport" class="primary">Export session</button>
    <ol class="journal">${session.events.slice(-80).reverse().map(e => `<li><span>${esc(e.at.slice(11, 19))} · ${esc(e.mission)}</span><b>${esc(e.type.replaceAll('_', ' '))}</b>
      <details><summary>Details</summary><pre>${esc(JSON.stringify(e, null, 2))}</pre></details></li>`).join('')}</ol>`);
  $('journalExport').onclick = exportSession;
}

function showAbout() {
  dialog('About this build', `<p><b>Scout Mission Control ${esc(status?.version || '')}.</b> Ten staged Python missions, from Hello World to an independent function.</p>
    <ul><li>Missions 1–3: class reminder only. Missions 4–9: graduated coach (nudge → point → explain). Mission 10: no coach.</li>
    <li>Coach source: ${status?.ollama?.available ? 'local Ollama model' : 'authored hints (no model detected)'}; the source is shown on every hint.</li>
    <li>Condition: <b>${esc(session.condition)}</b>. ${resourceCondition() ? 'Observatory and comparison challenges are on.' : 'Resource displays are hidden; matched reflection prompts are shown instead.'}</li>
    <li>Research collection on this computer: ${status?.collection ? 'on' : 'off'}. Sessions are always exportable as JSON.</li></ul>
    <p><b>Session:</b> all ten missions in one sitting, about ${status?.course?.estimatedMinutes?.join('\u2013') || '75\u201395'} minutes. ${esc(status?.course?.prerequisites || '')}</p>
    <p class="micro">A research prototype, not a validated intervention. See docs/ in the source for design rationale and limitations.</p>`);

}

function exportSession({ quiet = false } = {}) {
  rec.flushSnapshot(s().code);
  rec.log('session_export');
  session.lastExportSeq = session.seq;
  rec.save();
  download(rec.exportBlob({ hostStatus: status }), `scout-${session.participant}-${session.id.slice(0, 8)}.json`);
  if (!quiet) toast('Session exported.');
  updateSaveStatus();
}

function newSession() {
  dialog('Start a new expedition?', `<p>This replaces the session saved in this browser. Export first if you need it.</p>
    <button id="exportFirst" class="secondary">Export current session</button> <button id="confirmNew" class="primary">Start again</button>`);
  $('exportFirst').onclick = exportSession;
  $('confirmNew').onclick = () => {
    session = freshSession(MISSIONS, { condition: session.condition, pid: session.participant === 'anon' ? null : session.participant, study: session.study });
    rec.session = session;
    rec.log('session_start', { userAgent: navigator.userAgent });
    $('dialog').close();
    render();
  };
}

function consentGate() {
  if (!session.study || session.consent) return Promise.resolve();
  return new Promise(resolve => {
    dialog('Before you start', `<p>This activity is part of a research study. <b>Replace this text with your IRB-approved information sheet.</b></p>
      <p>Your code, runs, hint requests and answers are recorded with a study ID (${esc(session.participant)}), not your name.</p>
      <button id="consentYes" class="primary">I agree to take part</button> <button id="consentNo" class="secondary">Continue without data use</button>`, { log: false });
    const done = decision => { session.consent = decision; rec.log('consent', { decision }); $('dialog').close(); resolve(); };
    $('consentYes').onclick = () => done('agreed');
    $('consentNo').onclick = () => done('declined');
    $('dialog').addEventListener('cancel', e => e.preventDefault(), { once: true });
  });
}

// ---------------------------------------------------------------- research collection
// Off-computer save state, shown in the footer so problems are seen during the session.
let serverSave = { ok: null, at: null };

function updateSaveStatus() {
  const el = $('saveStatus');
  el.classList.remove('save-ok', 'save-warn');
  if (status?.collection && session.consent !== 'declined') {
    if (serverSave.ok === false) {
      el.textContent = '\u26a0 Could not save to file. Tell the researcher.';
      el.classList.add('save-warn');
    } else if (serverSave.at) {
      el.textContent = `Saved to file \u2713 ${serverSave.at.toTimeString().slice(0, 5)}`;
      el.classList.add('save-ok');
    } else el.textContent = 'Saving\u2026';
  } else {
    const exported = session.lastExportSeq && session.lastExportSeq >= session.seq - 2;
    el.textContent = exported ? 'Exported \u2713' : 'Saved in this browser only. Export before you log out.';
    el.classList.add(exported ? 'save-ok' : 'save-warn');
  }
}

async function flush(keepalive = false) {
  if (!status?.collection || session.consent === 'declined') { updateSaveStatus(); return true; }
  let ok = true;
  const events = rec.unsentEvents().slice(0, 500);
  try {
    if (events.length) {
      const res = await api.log({ sessionId: session.id, participant: session.participant, events }, keepalive);
      ok = res.ok;
      if (ok) rec.markSent(events.at(-1).seq);
    }
    if (events.length || !serverSave.at) {
      const snap = await api.snapshot(session.participant, session, keepalive);
      ok = ok && snap.ok;
      if (snap.ok && snap.data?.file) serverSave.file = snap.data.file;
    }
  } catch { ok = false; }
  serverSave = { ...serverSave, ok, at: ok ? new Date() : serverSave.at };
  updateSaveStatus();
  return ok;
}

/** End of the single sitting: save everywhere, then tell the student it is safe to log out. */
async function finishSession() {
  if (!session.completedAt) {
    session.completedAt = new Date().toISOString();
    rec.log('session_complete', { activeSeconds: session.activeSeconds });
  }
  const serverOk = await flush();
  const firstFinish = !session.endExported;
  if (firstFinish) { exportSession({ quiet: true }); session.endExported = true; rec.save(); }
  return { serverOk: status?.collection ? serverOk : null, downloaded: firstFinish };
}

// ---------------------------------------------------------------- wiring
$('code').addEventListener('input', e => {
  s().code = e.target.value;
  s().started = true;
  s().results = null;
  s().runCode = null;
  rec.noteEdit(() => s().code);
  rec.save();
  renderLineNumbers();
  renderTests();
  renderReview();
  $('editStatus').textContent = 'Edited · saved in this browser';
});
$('code').addEventListener('scroll', () => { $('lineNumbers').scrollTop = $('code').scrollTop; });
$('code').addEventListener('keydown', e => {
  if (e.key === 'Tab' && !e.shiftKey && !$('code').readOnly) {
    // Escape key then Tab leaves the editor (keyboard trap avoidance, WCAG 2.1.2).
    if (escapeArmed) { escapeArmed = false; return; }
    e.preventDefault();
    e.target.setRangeText('    ', e.target.selectionStart, e.target.selectionEnd, 'end');
    e.target.dispatchEvent(new Event('input'));
  }
  if (e.key === 'Escape') escapeArmed = true;
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); run(); }
});
let escapeArmed = false;
$('run').addEventListener('click', run);
$('stopRun').addEventListener('click', stop);
$('restore').addEventListener('click', () => {
  dialog('Restore the starter code?', '<p>Your current code is kept in the journal.</p><button id="confirmRestore" class="primary">Restore starter</button>');
  $('confirmRestore').onclick = () => {
    rec.flushSnapshot(s().code);
    s().code = m().starter; s().results = null; s().runCode = null;
    rec.log('starter_restore');
    $('dialog').close();
    render();
  };
});
$('download').addEventListener('click', () => download(new Blob([s().code], { type: 'text/x-python' }), m().file));
$('zoomIn').addEventListener('click', () => { zoom = Math.min(2, zoom + 0.25); renderScene(); });
$('zoomOut').addEventListener('click', () => { zoom = Math.max(1, zoom - 0.25); renderScene(); });
$('closeDialog').addEventListener('click', () => $('dialog').close());
$('dialog').addEventListener('click', e => { if (e.target === $('dialog')) $('dialog').close(); });
$('journal').addEventListener('click', showJournal);
$('export').addEventListener('click', exportSession);
$('about').addEventListener('click', showAbout);
$('newSession').addEventListener('click', newSession);
$('glossary').addEventListener('click', () => dialog('Glossary', glossaryHTML(status?.course?.glossary || [])));
$('tutorial').addEventListener('click', () => {
  rec.log('panel_open', { panel: 'Tutorial' });
  window.open('tutorial.html', '_blank', 'noopener');
});
$('importSession').addEventListener('click', () => $('importFile').click());
$('importFile').addEventListener('change', async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const candidate = compatibleSession(JSON.parse(await file.text()), MISSIONS);
    if (!candidate) throw new Error('not a Scout 5 session');
    ['exportedAt', 'hostStatus'].forEach(k => delete candidate[k]);
    session = candidate;
    rec.session = session;
    rec.log('session_import', { fileName: file.name });
    render();
    toast(`Expedition loaded: ${session.missions.filter(x => x.done).length} missions complete.`);
  } catch (err) {
    toast('Could not load that file: ' + err.message);
  }
});

// Active time: visible, focused, and interacted with in the last 2 minutes.
let lastActivity = Date.now(), lastTick = Date.now();
['pointerdown', 'keydown', 'input', 'scroll'].forEach(t => document.addEventListener(t, () => (lastActivity = Date.now()), { capture: true, passive: true }));
setInterval(() => {
  const now = Date.now();
  const delta = Math.min((now - lastTick) / 1000, 2);
  lastTick = now;
  if (!document.hidden && document.hasFocus() && now - lastActivity < 120_000) session.activeSeconds = +(session.activeSeconds + delta).toFixed(1);
}, 1000);
setInterval(() => { rec.save(); flush(); }, 10_000);
document.addEventListener('visibilitychange', () => { lastTick = Date.now(); rec.log('visibility', { visible: !document.hidden }); if (document.hidden) flush(true); });
window.addEventListener('beforeunload', e => {
  const started = session.missions.some(x => x.started);
  const offComputer = status?.collection ? serverSave.ok !== false && !rec.unsentEvents().length
    : session.lastExportSeq && session.lastExportSeq >= session.seq - 2;
  if (started && !offComputer) { e.preventDefault(); e.returnValue = ''; }
});
window.addEventListener('pagehide', () => { rec.flushSnapshot(s().code); rec.save(); flush(true); });

// ---------------------------------------------------------------- start
try {
  status = await api.status();
  $('connection').textContent = 'LOCAL SERVICE ONLINE';
  $('connection').classList.add('online');
  $('runtime').textContent = `Python ${status.python} · runs on this computer`;
} catch {
  $('connection').textContent = 'LOCAL SERVICE OFFLINE';
  $('runtime').textContent = 'Start server.py to run Python';
}
if (!resumed && !params.reset && params.pid && status?.collection) {
  try {
    const saved = await api.resume(params.pid);
    const candidate = saved.found ? compatibleSession(saved.session, MISSIONS) : null;
    if (candidate && !(params.condition && params.condition !== candidate.condition)) {
      session = candidate;
      rec.session = session;
      resumed = true;
      toast(`Welcome back, ${session.participant}. Your expedition was restored.`);
    }
  } catch { /* start fresh */ }
}
if (!session.events.length) rec.log('session_start', { userAgent: navigator.userAgent, hostVersion: status?.version });
else {
  const open = session.events.filter(e => e.type === 'run_start' && !session.events.some(r => r.type === 'run_result' && r.runId === e.runId));
  open.forEach(e => rec.log('run_interrupted', { runId: e.runId }));
  rec.log('session_resume', { resumed });
}
if (params.condition && params.condition !== session.condition) toast(`This browser already holds a ${session.condition} session. Use ?reset=1 to start over.`);
render();
updateSaveStatus();
flush();
await consentGate();
$('loading').hidden = true;
window.scout = { session: () => session, run, requestHint }; // for automated tests and debugging
