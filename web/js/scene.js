// Rover surface scene. Pure function of mission progress -> SVG markup.
// Systems come online as missions are completed, so the world shows the
// causal effect of the student's code (design principle P1).
import { esc } from './util.js';

const SYSTEMS = [
  ['COMMS', 'hello'], ['ID', 'name'], ['POWER', 'power'], ['MOBILITY', 'steps'], ['SENSORS', 'readings'], ['TOOLS', 'function'],
];
const STARS = [[80, 40], [190, 28], [280, 62], [355, 30], [460, 52], [530, 22], [620, 46], [745, 30], [860, 54], [940, 26]];

export function sceneSVG({ missions, progress, current, passedNow, stdout, zoom = 1 }) {
  const done = progress.filter(p => p.done).length;
  const online = id => {
    const i = missions.findIndex(m => m.id === id);
    return progress[i].done || (i === current && passedNow);
  };
  const lit = { comms: online('hello'), power: online('power'), move: online('steps'), sense: online('readings'), launch: online('launch') };
  const mission = missions[current];
  let stepBonus = 0;
  if (mission.id === 'steps' && !progress[current].done) {
    stepBonus = Math.min(5, (stdout || '').trim().split('\n').filter((v, i) => v === String(i + 1)).length) * 13;
  } else if (passedNow && !progress[current].done) stepBonus = 65;
  const x = Math.min(830, 140 + done * 66 + stepBonus);

  let message = (stdout || '').trim();
  if (mission.id === 'steps' && message) message = 'Steps: ' + message.split('\n').join(' · ');
  if (!message) message = lit.launch ? 'Ready for expedition' : lit.comms ? 'Scout standing by' : 'No transmission yet';
  message = message.length > 40 ? message.slice(0, 39) + '…' : message;

  const width = 1000 / zoom;
  const viewX = Math.max(0, Math.min(1000 - width, x - width * 0.45));
  const lamp = on => (on ? '#a2edce' : '#6f8a96');
  const wheels = [-32, 0, 32].map(a => `<circle cx="${a}" cy="28" r="12" fill="#0b1b28" stroke="#627e83" stroke-width="3"/><circle cx="${a}" cy="28" r="4" fill="${lamp(lit.move)}"/>`).join('');
  const status = SYSTEMS.map(([label, id], i) => {
    const on = online(id);
    return `<g transform="translate(${i * 108},0)"><circle r="4" fill="${on ? '#a2edce' : '#5d7684'}"/><text x="9" y="4" class="sys ${on ? 'on' : ''}">${label}</text></g>`;
  }).join('');

  return `<svg viewBox="${viewX} 0 ${width} 260" preserveAspectRatio="xMidYMid meet" role="img"
    aria-label="Rover scene. ${done} of ${missions.length} missions complete. ${lit.comms ? 'Radio online.' : 'Radio offline.'} Rover display: ${esc(message)}">
  <defs>
    <linearGradient id="sky" x2="0" y2="1"><stop stop-color="#0f2233"/><stop offset="1" stop-color="#23434d"/></linearGradient>
    <linearGradient id="ground" x2="0" y2="1"><stop stop-color="#31504d"/><stop offset="1" stop-color="#16303a"/></linearGradient>
  </defs>
  <rect width="1000" height="260" fill="url(#sky)"/>
  <g fill="#8aafbe" opacity=".6">${STARS.map(([a, b]) => `<circle cx="${a}" cy="${b}" r="1.2"/>`).join('')}</g>
  <circle cx="820" cy="48" r="20" fill="#9bb9bc" opacity=".2"/>
  <path d="M0 160L95 100L191 161L306 98L438 159L590 108L704 156L857 104L1000 158V260H0Z" fill="#24434a"/>
  <path d="M0 178Q150 154 310 182T640 178T1000 176V260H0Z" fill="url(#ground)"/>
  <path d="M70 210Q340 188 565 210T915 202" fill="none" stroke="#86b79b" stroke-width="2" stroke-dasharray="3 11" opacity=".5"/>
  <g transform="translate(905,118)"><path d="M0 65L10 0L20 65" fill="none" stroke="#72938f" stroke-width="4"/>
    <path d="M-12 10Q10 40 32 10" fill="none" stroke="${lamp(lit.launch)}" stroke-width="4"/><circle cx="10" cy="16" r="4" fill="${lamp(lit.launch)}"/>
    <text x="10" y="84" text-anchor="middle" class="lbl">SURVEY SITE</text></g>
  <g transform="translate(40,118)"><path d="M0 64H43V30H0Z" fill="#41616a"/><path d="M-4 30L22 12L47 30" fill="#759b98"/>
    <rect x="7" y="40" width="10" height="12" fill="${lamp(lit.comms)}"/><rect x="26" y="40" width="10" height="12" fill="${lit.power ? '#f4cf88' : '#6f8a96'}"/>
    <path d="M22 12V-20" stroke="#9bb6b3" stroke-width="2"/><circle cx="22" cy="-22" r="3" fill="${lamp(lit.comms)}"/>
    <text x="22" y="82" text-anchor="middle" class="lbl">BASE</text></g>
  ${lit.comms ? '<path class="signal" d="M88 108Q128 66 163 100M90 123Q130 80 164 115" fill="none" stroke="#a2edce" stroke-width="2" opacity=".6"/>' : ''}
  <g class="rover" transform="translate(${x},166)">
    <ellipse cy="40" rx="61" ry="9" fill="#0a2028" opacity=".6"/>
    <path d="M-46 3L-30 -15H30L47 4V27H-46Z" fill="${lit.power ? '#a2c7b4' : '#91a9b4'}" stroke="#d4e5df"/>
    <path d="M-25 -11H23L33 1H-34Z" fill="#183846"/>
    <rect x="-18" y="-7" width="10" height="6" rx="1" fill="${lamp(lit.comms)}"/><rect x="6" y="-7" width="10" height="6" rx="1" fill="${lamp(lit.comms)}"/>
    <rect x="-8" y="10" width="16" height="6" rx="2" fill="${lit.power ? '#f4cf88' : '#4e6879'}"/>
    <path d="M-23 -14L-27 -37" stroke="#bfd7d0" stroke-width="2"/><circle cx="-27" cy="-39" r="4" fill="${lamp(lit.comms)}"/>
    ${wheels}
    ${lit.sense ? '<path d="M45 2L72 -8V15L45 6" fill="#a2edce" opacity=".3"/>' : ''}
    <rect x="-92" y="-94" width="184" height="32" rx="8" fill="#102a36" stroke="${passedNow ? '#a2edce' : '#698d9a'}"/>
    <path d="M-7 -62L0 -54L7 -62" fill="#102a36"/>
    <text y="-73" text-anchor="middle" class="bubble">${esc(message)}</text>
    <text y="8" text-anchor="middle" class="plate">${online('name') ? 'SCOUT' : 'ROVER'}</text>
  </g>
  <g transform="translate(${viewX + 24 / zoom},${28 / zoom}) scale(${1 / zoom})">${status}</g>
</svg>`;
}
