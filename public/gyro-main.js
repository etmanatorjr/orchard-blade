"use strict";
// Orchard Blade main page: gyro controller input (WebHID) for the shared game.
//
// Aiming uses the gravity direction, so it doesn't matter how the hand is rolled:
//   yaw   = rotation around "up"                      -> cursor left/right
//   pitch = rotation around the horizontal axis that  -> cursor up/down
//           is square to where the controller points
// Normal grip points the controller's top edge at the screen; sword grip points its
// left end at the screen (you hold only the right handle, like a hilt).
(() => {
const HID = window.OrchardHID;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const STORE = 'orchardBlade.gyro';

const GRIPS = {
  sword:  { label: 'Sword',  forward: [-1, 0, 0], degPerWidth: 45, short: 'Right handle only, held like a sword hilt', help: 'Hold only the right handle, pointing forward like a sword hilt. Swing fast to slice.' },
  normal: { label: 'Normal', forward: [0, 0, -1], degPerWidth: 75, short: 'Both hands, turn and tilt to aim', help: 'Hold it with both hands. Turn and tilt to aim, and hold the right trigger to slice.' },
};
const SWING_ON = 220, SWING_OFF = 110;     // deg/s
const SWING_OFF_HOLD = 0.06, SWING_MIN = 0.08;
const SENS_MIN = 0.25, SENS_MAX = 3.0;
const CAL_TIME = 1.0, CAL_STILL = 8;       // seconds, max deg/s spread while calibrating

const cfg = Object.assign({ grip: 'sword', sensSword: 1.0, sensNormal: 1.0, invertX: false, invertY: false, last: null }, load(STORE, {}));
if (!GRIPS[cfg.grip]) cfg.grip = 'sword';
function load(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } }
function saveCfg() { try { localStorage.setItem(STORE, JSON.stringify(cfg)); } catch (e) {} }
const sensKey = () => (cfg.grip === 'sword' ? 'sensSword' : 'sensNormal');

let api = null;
let pad = null;
let phase = 'picker';            // picker | connecting | calibrating | ready
let toast = null;                // { text, until }

// ---------------------------------------------------------------- motion processing
const bias = [0, 0, 0];
let up = [0, 1, 0], right = [1, 0, 0], gRef = 1;
let pendX = 0, pendY = 0, swingSpeed = 0, swingOn = false, swingT = 0, slowT = 0;
let cal = null;

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = a => Math.hypot(a[0], a[1], a[2]);
const norm = a => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

function onSample(gyro, acc, dt) {
  if (phase === 'calibrating') return calibrateSample(gyro, acc, dt);
  if (phase !== 'ready') return;
  const w = [gyro[0] - bias[0], gyro[1] - bias[1], gyro[2] - bias[2]];
  // Follow slow drift while the controller is resting.
  if (Math.abs(w[0]) < 1.5 && Math.abs(w[1]) < 1.5 && Math.abs(w[2]) < 1.5) for (let k = 0; k < 3; k++) bias[k] += w[k] * 0.002;
  if (dt <= 0) return;
  // Gravity: rotate with the gyro, then lean toward the accelerometer when it reads ~1 g.
  const r = w.map(v => v * Math.PI / 180 * dt);
  const c = cross(r, up);
  up = norm([up[0] - c[0], up[1] - c[1], up[2] - c[2]]);
  const al = len(acc);
  if (al > 0 && Math.abs(al / gRef - 1) < 0.25) {
    const k = Math.min(0.2, dt / 0.4);
    up = norm([up[0] + (acc[0] / al - up[0]) * k, up[1] + (acc[1] / al - up[1]) * k, up[2] + (acc[2] / al - up[2]) * k]);
  }
  const side = cross(GRIPS[cfg.grip].forward, up);
  if (len(side) > 0.2) right = norm(side);           // keep the last good axis when pointing straight up/down
  let yaw = dot(w, up), pitch = dot(w, right);
  const dz = v => (Math.abs(v) < 0.8 ? 0 : v - Math.sign(v) * 0.8);
  const gain = (api.W / GRIPS[cfg.grip].degPerWidth) * cfg[sensKey()];
  pendX += -dz(yaw) * dt * gain * (cfg.invertX ? -1 : 1);
  pendY += -dz(pitch) * dt * gain * (cfg.invertY ? -1 : 1);
  // Swing speed for sword slicing, lightly smoothed.
  swingSpeed += (Math.hypot(yaw, pitch) - swingSpeed) * Math.min(1, dt / 0.02);
  const now = performance.now() / 1000;
  if (!swingOn) { if (swingSpeed > SWING_ON) { swingOn = true; swingT = now; slowT = 0; } }
  else if (swingSpeed < SWING_OFF) {
    if (!slowT) slowT = now;
    if (now - slowT >= SWING_OFF_HOLD && now - swingT >= SWING_MIN) swingOn = false;
  } else slowT = 0;
}

function startCalibration() {
  phase = 'calibrating';
  cal = { t: 0, n: 0, sum: [0, 0, 0], acc: [0, 0, 0], min: [1e9, 1e9, 1e9], max: [-1e9, -1e9, -1e9], retries: 0 };
  showCalibrating(0, false);
}
function calibrateSample(g, a, dt) {
  cal.t += dt; cal.n++;
  for (let k = 0; k < 3; k++) {
    cal.sum[k] += g[k]; cal.acc[k] += a[k];
    cal.min[k] = Math.min(cal.min[k], g[k]); cal.max[k] = Math.max(cal.max[k], g[k]);
  }
  const moving = cal.max.some((m, k) => m - cal.min[k] > CAL_STILL);
  if (moving) {
    const retries = cal.retries + 1;
    cal = { t: 0, n: 0, sum: [0, 0, 0], acc: [0, 0, 0], min: [1e9, 1e9, 1e9], max: [-1e9, -1e9, -1e9], retries };
    showCalibrating(0, true);
    return;
  }
  showCalibrating(cal.t / CAL_TIME, cal.retries > 0);
  if (cal.t < CAL_TIME || cal.n < 20) return;
  for (let k = 0; k < 3; k++) bias[k] = cal.sum[k] / cal.n;
  const meanAcc = cal.acc.map(v => v / cal.n);
  gRef = len(meanAcc) || 1;
  up = norm(meanAcc);
  pendX = pendY = 0; swingOn = false; swingSpeed = 0;
  phase = 'ready';
  hidePicker();
  api.recenter();
  toast = { text: `${pad.name} connected`, until: performance.now() + 2600 };
  applyLight(true);
}

// ---------------------------------------------------------------- buttons, rumble, light bar
let held = false, flashUntil = 0, lastLight = '';
function stateColor() {
  if (performance.now() < flashUntil) return [255, 0, 0];
  return api.state === 'playing' ? [0, 255, 40] : [255, 110, 20];
}
function applyLight(force) {
  if (!pad) return;
  const c = stateColor(), key = c.join();
  if (force || key !== lastLight) { lastLight = key; pad.setLight(c[0], c[1], c[2]); }
}

function update() {
  if (!pad) return;
  if (phase !== 'ready') { for (const k in pad.presses) pad.presses[k] = 0; return; }
  if (pendX || pendY) { api.moveBy(pendX, pendY); pendX = pendY = 0; }
  if (pad.takePress('recenter')) api.recenter();
  if (pad.takePress('pause')) api.togglePause();
  const confirmPressed = pad.takePress('confirm');   // always consume, so presses never queue up
  if (confirmPressed) {
    if (api.settingsOpen || api.state === 'menu' || api.state === 'over' || api.state === 'paused') {
      // Over a button, A/Cross clicks it; otherwise it starts / restarts / resumes.
      if (!api.clickAt(api.cursor.x, api.cursor.y) && !api.settingsOpen) api.confirm();
    }
  }
  const swingSlice = cfg.grip === 'sword' && swingOn && api.state === 'playing' && !api.settingsOpen;
  const want = pad.buttons.slice || swingSlice;
  if (want && !held) api.press();
  else if (!want && held) api.release();
  held = want;
  applyLight(false);
}

function onEvent(name) {
  if (name === 'bomb' && pad) { pad.rumble(1, 380); flashUntil = performance.now() + 600; }
  applyLight(false);
}

// ---------------------------------------------------------------- connect / disconnect
async function choose(kindId) {
  if (phase === 'connecting') return;
  api.initAudio();
  setError('');
  phase = 'connecting';
  setBusy(kindId, true);
  let next = null;
  try {
    if (pad) { const old = pad; pad = null; await old.close(); }
    next = await HID.connect(kindId);
  } catch (e) {
    phase = 'picker'; setBusy(kindId, false);
    setError(e && e.name === 'NotFoundError' ? '' : `Couldn't connect: ${(e && e.message) || e}`);
    return;
  }
  setBusy(kindId, false);
  if (!next) { phase = 'picker'; return; }          // chooser cancelled
  cfg.last = kindId; saveCfg(); markLast();
  pad = next;
  pad.onSample = onSample;
  pad.onDisconnect = () => {
    if (api.bladeActive) api.release();
    held = false;
    pad = null;
    api.pause();
    showPicker(`Controller disconnected. Choose a controller to keep playing.`);
  };
  startCalibration();
}
async function changeController() {
  api.release(); held = false;
  if (api.state === 'playing') api.pause();
  if (pad) { const old = pad; pad = null; try { await old.close(); } catch (e) {} }
  showPicker('');
}

// ---------------------------------------------------------------- picker DOM
const el = id => document.getElementById(id);
function showPicker(msg) {
  phase = 'picker';
  el('picker').hidden = false;
  el('cards').hidden = false; el('gripbox').hidden = false;
  el('calib').hidden = true;
  setError(msg || '');
  markLast();
}
function hidePicker() { el('picker').hidden = true; }
function setError(msg) { const e = el('pick-msg'); e.textContent = msg; e.hidden = !msg; }
function setBusy(kindId, on) {
  for (const c of document.querySelectorAll('.card')) c.classList.toggle('busy', on && c.dataset.kind === kindId);
  el('picker').classList.toggle('waiting', on);
}
function markLast() {
  for (const c of document.querySelectorAll('.card')) c.classList.toggle('last', c.dataset.kind === cfg.last);
}
function markGrip() {
  for (const b of document.querySelectorAll('[data-grip]')) b.classList.toggle('on', b.dataset.grip === cfg.grip);
  el('grip-help').textContent = GRIPS[cfg.grip].help;
}
function showCalibrating(frac, moved) {
  el('cards').hidden = true; el('gripbox').hidden = true; setError('');
  el('calib').hidden = false;
  el('calib-title').textContent = `${pad ? pad.name : 'Controller'} connected`;
  el('calib-text').textContent = moved ? 'It moved — hold it still. Calibrating again…' : 'Put the controller down or hold it still while it calibrates…';
  el('calib-bar').style.width = `${Math.round(clamp(frac, 0, 1) * 100)}%`;
}
function setupPicker() {
  markLast(); markGrip();
  if (!HID.supported()) {
    el('picker').classList.add('unsupported');
    el('nochrome').hidden = false;
    for (const c of document.querySelectorAll('.card')) c.disabled = true;
  }
  for (const c of document.querySelectorAll('.card')) c.addEventListener('click', () => choose(c.dataset.kind));
  for (const b of document.querySelectorAll('[data-grip]')) b.addEventListener('click', () => { cfg.grip = b.dataset.grip; saveCfg(); markGrip(); });
}

// ---------------------------------------------------------------- settings rows (drawn on the game canvas)
function settingsHeight() { return 250; }
function drawSettings(A, x, y, w) {
  const bh = 46, fs = A.clamp(14 * A.U, 11, 15);
  A.button(x, y, w, bh, `GRIP: ${GRIPS[cfg.grip].label.toUpperCase()}`, () => { cfg.grip = cfg.grip === 'sword' ? 'normal' : 'sword'; saveCfg(); markGrip(); });
  A.text(GRIPS[cfg.grip].short, x + w / 2, y + bh + 18, fs, 'rgba(255,230,200,0.6)', { weight: 600, stroke: false });
  const k = sensKey();
  const setS = v => { cfg[k] = Math.round(A.clamp(v, SENS_MIN, SENS_MAX) * 20) / 20; };
  A.slider(x, y + bh + 92, w, {
    key: 'gyro-sens', label: `Gyro sensitivity (${GRIPS[cfg.grip].label} grip)`, value: `${cfg[k].toFixed(2)}×`,
    frac: (cfg[k] - SENS_MIN) / (SENS_MAX - SENS_MIN),
    onSet: f => setS(SENS_MIN + f * (SENS_MAX - SENS_MIN)), onStep: d => setS(cfg[k] + d * 0.05), onSave: saveCfg,
  });
  const half = (w - 12) / 2, ty = y + bh + 132;
  A.button(x, ty, half, bh, `INVERT X: ${cfg.invertX ? 'ON' : 'OFF'}`, () => { cfg.invertX = !cfg.invertX; saveCfg(); }, { size: 17 });
  A.button(x + half + 12, ty, half, bh, `INVERT Y: ${cfg.invertY ? 'ON' : 'OFF'}`, () => { cfg.invertY = !cfg.invertY; saveCfg(); }, { size: 17 });
}

// ---------------------------------------------------------------- the adapter
const adapter = {
  init(a) { api = a; setupPicker(); },
  modal: () => phase !== 'ready',
  update,
  onEvent,
  settingsHeight, drawSettings,
  extraButtons: screen => (screen === 'pause' || screen === 'over' ? [{ label: 'CHANGE CONTROLLER', act: changeController }] : []),
  menuHints() {
    const L = pad ? pad.labels : HID.KINDS.dualsense.labels;
    return cfg.grip === 'sword'
      ? ['Swing fast to slice', `${L.slice} slices too`, `${L.recenter} re-centers`, 'Bombs cost a life']
      : [`Hold ${L.slice} to slice`, 'Turn and tilt to aim', `${L.recenter} re-centers`, 'Bombs cost a life'];
  },
  menuStatus() { return pad ? `${pad.name} connected  ·  ${GRIPS[cfg.grip].label} grip  ·  ${pad.labels.confirm} to play` : ''; },
  pauseHint() { return pad ? `Press ${pad.labels.pause} to resume · point and press ${pad.labels.confirm} to pick` : 'Press Enter to resume'; },
  drawOverlay(A) {
    if (!toast) return;
    const left = toast.until - performance.now();
    if (left <= 0) { toast = null; return; }
    A.text(toast.text, A.W / 2, 64, A.clamp(26 * A.U, 18, 30), '#8fd8ff', { weight: 800, alpha: Math.min(1, left / 400) });
  },
};

// The system mouse can still click canvas buttons; hide its arrow when it's idle.
const cv = document.getElementById('c');
let hideTimer = 0, mouseDrag = false;
window.addEventListener('mousemove', e => {
  cv.style.cursor = 'default';
  clearTimeout(hideTimer); hideTimer = setTimeout(() => { cv.style.cursor = 'none'; }, 1500);
  if (mouseDrag) api.dragTo(e.clientX);
});
cv.addEventListener('mousedown', e => {
  if (e.button !== 0 || phase !== 'ready') return;
  e.preventDefault();
  mouseDrag = api.clickAt(e.clientX, e.clientY);
});
window.addEventListener('mouseup', () => { if (mouseDrag) { mouseDrag = false; api.endDrag(); } });

window.__ob_gyro = { get phase() { return phase; }, get cfg() { return cfg; } };
OrchardGame.create({ bestKey: 'orchardBlade.best.gyro', input: adapter });
})();
