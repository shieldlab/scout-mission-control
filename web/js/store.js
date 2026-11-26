// Session state, study condition, and the research event log.
//
// Design choices (see docs/DATA_DICTIONARY.md):
//  * One session = one participant x one condition. The condition is fixed at
//    session creation and cannot be changed by reloading with another URL.
//  * Code edits are recorded as debounced snapshots (after 1.5 s idle, and on
//    every run), not per keystroke, so long sessions fit in browser storage.
//  * Every event has a monotonically increasing seq so exports and server-side
//    JSONL files can be merged and de-duplicated.

export const SCHEMA = 'scout.session/5.0';
const KEY = 'scout-session-v5';
const CONDITIONS = ['resource', 'control'];

export function readStudyParams(search = location.search) {
  const p = new URLSearchParams(search);
  const condition = CONDITIONS.includes(p.get('condition')) ? p.get('condition') : null;
  const pid = (p.get('pid') || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || null;
  return { condition, pid, study: p.get('study') === '1', reset: p.get('reset') === '1' };
}

export function freshSession(missions, { condition = 'resource', pid = null, study = false } = {}) {
  return {
    schema: SCHEMA,
    id: crypto.randomUUID(),
    participant: pid || 'anon',
    condition,
    study,
    consent: study ? null : 'not_required',
    startedAt: new Date().toISOString(),
    mission: 0,
    activeSeconds: 0,
    seq: 0,
    flushedSeq: 0,
    events: [],
    missions: missions.map(m => ({
      id: m.id, code: m.starter, started: false, done: false,
      results: null, runCode: null, runs: 0, hints: [], answers: null, reflection: '', challenge: null, briefing: null,
    })),
  };
}

export function loadSession(missions, params) {
  if (params.reset) localStorage.removeItem(KEY);
  try {
    const saved = JSON.parse(localStorage.getItem(KEY));
    const compatible = saved?.schema === SCHEMA && saved.missions?.length === missions.length &&
      saved.missions.every((s, i) => s.id === missions[i].id);
    const sameParticipant = !params.pid || saved?.participant === params.pid;
    if (compatible && sameParticipant) return { session: saved, resumed: true };
  } catch { /* fall through to a new session */ }
  return { session: freshSession(missions, { ...params, condition: params.condition || 'resource' }), resumed: false };
}

/** Validate an exported or server-saved session before adopting it. */
export function compatibleSession(candidate, missions) {
  return candidate?.schema === SCHEMA && Array.isArray(candidate.events) && candidate.missions?.length === missions.length &&
    candidate.missions.every((x, i) => x.id === missions[i].id) ? candidate : null;
}

export class Recorder {
  constructor(session, { onChange = () => {}, onStorageError = () => {} } = {}) {
    this.session = session;
    this.onChange = onChange;
    this.onStorageError = onStorageError;
    this.snapshotTimer = null;
    this.pendingEdits = 0;
  }

  save() {
    try { localStorage.setItem(KEY, JSON.stringify(this.session)); return true; }
    catch { this.onStorageError(); return false; }
  }

  log(type, data = {}) {
    const s = this.session;
    const event = {
      seq: ++s.seq, type, at: new Date().toISOString(), session: s.id, participant: s.participant,
      condition: s.condition, mission: s.missions[s.mission]?.id, activeSeconds: s.activeSeconds, ...data,
    };
    s.events.push(event);
    this.save();
    this.onChange(event);
    return event;
  }

  /** Record that the code changed; a snapshot is written after 1.5 s of inactivity. */
  noteEdit(getCode) {
    this.pendingEdits += 1;
    clearTimeout(this.snapshotTimer);
    this.snapshotTimer = setTimeout(() => this.flushSnapshot(getCode()), 1500);
  }

  flushSnapshot(code) {
    clearTimeout(this.snapshotTimer);
    if (!this.pendingEdits) return;
    this.log('code_snapshot', { code, editsSinceLast: this.pendingEdits });
    this.pendingEdits = 0;
  }

  unsentEvents() { return this.session.events.filter(e => e.seq > this.session.flushedSeq); }

  markSent(seq) { this.session.flushedSeq = Math.max(this.session.flushedSeq, seq); this.save(); }

  exportBlob(extra = {}) {
    const payload = { exportedAt: new Date().toISOString(), ...this.session, ...extra };
    return new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  }
}
