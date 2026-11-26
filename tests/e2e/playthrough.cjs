// End-to-end playthrough with Playwright (Chromium).
//   python server.py --port 8770 &      then      node tests/e2e/playthrough.cjs [resource|control]
// Completes all ten missions with the reference solutions, requests a hint at
// every coach level, answers every review item, and checks the export.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const BASE = process.env.SCOUT_URL || 'http://127.0.0.1:8770';
const condition = process.argv[2] || 'resource';
const shots = process.env.SCOUT_SHOTS;
const root = path.resolve(__dirname, '..', '..');
const solutions = JSON.parse(fs.readFileSync(path.join(root, 'content', 'solutions.json'), 'utf8'));
const { missions } = JSON.parse(fs.readFileSync(path.join(root, 'content', 'missions.json'), 'utf8'));

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
  const problems = [];
  page.on('pageerror', e => problems.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') problems.push('console: ' + m.text()); });

  await page.goto(`${BASE}/?reset=1&condition=${condition}&pid=E2E01`);
  await page.waitForSelector('#loading', { state: 'hidden' });

  for (const [i, mission] of missions.entries()) {
    // 0. answer the briefing quick check (resource or matched control briefing)
    const brief = condition === 'resource' ? mission.briefing : mission.controlBriefing;
    await page.check(`[name="bcheck"][value="${brief.check.correct}"]`);
    await page.click('#bcheckSubmit');
    await page.waitForSelector('#briefingSlot .answerfeedback');
    // 1. run the starter, which should not pass
    await page.click('#run');
    await page.waitForFunction(() => /checks passed/.test(document.querySelector('#testSummary').textContent));
    assert.ok(await page.isHidden('#review'), `${mission.id}: starter should not pass`);

    // 2. ask for help where the coach is available
    if (mission.assistance === 'coach') {
      const count = () => page.evaluate(() => document.querySelectorAll('.response').length);
      const ask = async action => { const n = await count(); await action(); await page.waitForFunction(k => document.querySelectorAll('.response').length > k, n); };
      for (const level of [1, 2, 3]) await ask(() => page.click(`[data-hint-level="${level}"]`));
      await ask(() => page.click('#explainError'));                       // starter fails, so an error/check is available
      await page.fill('#followupText', 'Which line should I look at?');
      await ask(() => page.click('#followupSend'));                       // follow-up in the same thread
      await ask(() => page.locator('[data-regen]').first().click());      // regenerate the latest answer
      if (mission.id === 'readings') {                                     // large model (if offered) + worked solution once
        const picker = await page.$('[name="assistant"][value="large_cloud"]');
        if (picker) {
          await page.check('[name="assistant"][value="large_cloud"]');
          await ask(() => page.click('[data-hint-level="1"]'));
        }
        await page.click('#showSolution');
        await ask(() => page.click('#solutionYes'));
        if (picker) await page.check('[name="assistant"][value="small_local"]');
      }
      if (condition === 'resource') assert.ok(await page.isVisible('.hintlevels em'), 'estimates shown');
    }
    if (shots && i === 6) await page.screenshot({ path: `${shots}/${condition}_coach.png` });

    // 3. submit the reference solution
    await page.fill('#code', solutions[mission.id]);
    await page.click('#run');
    await page.waitForSelector('#review:not([hidden])');

    // 4. review: quiz, challenge (resource) or matched prompt (control), reflection
    if (mission.quiz) await page.check(`[name="quiz"][value="${mission.quiz.correct}"]`);
    if (condition === 'resource' && mission.challenge) {
      await page.check('[name="challengeChoice"][value="insufficient"]');
      await page.fill('#challengeWhy', 'Comparing the totals and boundaries shown on each card.');
      await page.click('#challengeSubmit');
      await page.waitForSelector('.challenge-feedback .ivplot');
      if (shots && mission.challenge === 'incomplete') await page.locator('.challenge').screenshot({ path: `${shots}/challenge_incomplete.png` });
    }
    if (await page.isVisible('#reflection')) await page.fill('#reflection', 'I moved the return and the empty-list check confirmed it.');
    await page.click('#complete');
    await page.waitForSelector('#next', { timeout: 5000 }).catch(async () => {
      throw new Error(`${mission.id}: could not finish (toast: ${await page.textContent('#toast')})`);
    });
    if (i < missions.length - 1) await page.click('#next');
  }

  assert.equal(await page.textContent('#progressText'), '10 / 10 missions complete');
  const session = await page.evaluate(() => window.scout.session());
  assert.equal(session.condition, condition);
  assert.equal(session.participant, 'E2E01');
  const types = new Set(session.events.map(e => e.type));
  for (const t of ['session_start', 'briefing_check', 'run_start', 'run_result', 'hint_request', 'hint_delivered', 'solution_confirm', 'mission_complete', 'code_snapshot'])
    assert.ok(types.has(t), `missing event type ${t}`);
  assert.equal(types.has('challenge_answer'), condition === 'resource');
  assert.equal(await page.isVisible('#observatory'), condition === 'resource');
  const seqs = session.events.map(e => e.seq);
  assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b), 'event seq must increase');

  await page.click('#next'); // final report
  await page.waitForSelector('#reportExport');
  if (shots) await page.screenshot({ path: `${shots}/${condition}_report.png` });
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#reportExport')]);
  const exported = JSON.parse(fs.readFileSync(await download.path(), 'utf8'));
  if (process.env.SCOUT_EXPORT_DIR) fs.copyFileSync(await download.path(), path.join(process.env.SCOUT_EXPORT_DIR, `${condition}.json`));
  assert.equal(exported.schema, 'scout.session/5.0');
  assert.equal(exported.missions.filter(m => m.done).length, 10);

  // resume on "another lab computer": a fresh browser context with the same participant ID
  if (process.env.SCOUT_RESUME === '1') {
    await page.evaluate(() => fetch('/api/snapshot', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ participant: 'E2E01', session: window.scout.session() }) }));
    const other = await browser.newContext();
    const page2 = await other.newPage();
    await page2.goto(`${BASE}/?pid=E2E01`);
    await page2.waitForSelector('#loading', { state: 'hidden' });
    assert.equal(await page2.textContent('#progressText'), '10 / 10 missions complete', 'resume on another browser');
  }

  assert.deepEqual(problems, [], 'browser errors');
  const delivered = session.events.filter(e => e.type === 'hint_delivered').map(e => e.hint);
  assert.ok(delivered.some(h => h.kind === 'error') && delivered.some(h => h.kind === 'solution'), 'error + solution kinds');
  assert.ok(delivered.some(h => h.followUp) && delivered.some(h => h.regenerate), 'follow-up, regenerate');
  if (process.env.SCOUT_EXPECT_MEASURED === '1')
    assert.ok(session.events.filter(e => e.type === 'hint_delivered').every(e => e.resource.energyBasis === 'measured'), 'all hints measured on GPU');
  const hintResources = session.events.filter(e => e.type === 'hint_delivered').map(e => e.resource);
  assert.ok(hintResources.every(r => r && r.energyWh && r.tokens), 'every hint has an interval record with tokens');
  console.log(`PASS ${condition}: ${session.events.length} events, ${exported.missions.reduce((n, m) => n + m.hints.length, 0)} hints`);
  await browser.close();
})().catch(err => { console.error('FAIL', err); process.exit(1); });
