// Thin wrappers around the local host API (server/scout_server.py).
async function post(path, body, { keepalive = false } = {}) {
  const response = await fetch(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), keepalive,
  });
  const data = await response.json().catch(() => ({ error: `Unexpected response (${response.status})` }));
  return { ok: response.ok, status: response.status, data };
}

export const api = {
  status: () => fetch('/api/status').then(r => r.json()),
  content: () => fetch('/content/missions.json').then(r => r.json()),
  run: (missionId, runId, code) => post('/api/run', { missionId, runId, code }),
  stop: runId => post('/api/stop', { runId }),
  hint: payload => post('/api/hint', payload),
  config: values => post('/api/config', values),
  log: (payload, keepalive = false) => post('/api/log', payload, { keepalive }),
  snapshot: (participant, session, keepalive = false) => post('/api/snapshot', { participant, session }, { keepalive }),
  resume: pid => fetch('/api/resume?pid=' + encodeURIComponent(pid)).then(r => r.json()),
};
