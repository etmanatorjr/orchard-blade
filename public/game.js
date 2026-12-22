"use strict";
// Orchard Blade: shared game code. Each page loads this file and plugs in its own
// input adapter:
//   OrchardGame.create({ bestKey, input })
// The adapter drives the cursor and the slice button through the `api` object
// and can add settings rows, menu buttons, hints and an overlay.
window.OrchardGame = { create(opts) {
const input = opts.input || {};
const modal = () => !!(input.modal && input.modal());
const emit = (name, data) => { if (input.onEvent) input.onEvent(name, data); };
// ---------------------------------------------------------------- utils
const TAU = Math.PI * 2;
const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
function mulberry32(a) { return function () { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const FONT = '"Avenir Next","Avenir","Helvetica Neue",system-ui,sans-serif';
const font = (w, s) => `${w} ${Math.round(s)}px ${FONT}`;
const nowS = () => performance.now() / 1000;

function load(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } }
function save(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }

// ---------------------------------------------------------------- canvas / sizing
const cv = document.getElementById('c');
const ctx = cv.getContext('2d', { alpha: false });
let W = 0, H = 0, DPR = 1, U = 1, BASE_R = 40;
let bg = null;
const SPR = { whole: [], cut: [], bomb: null, bombGlow: null, glowBlue: null, glowWarm: null };

// ---------------------------------------------------------------- persistent state
const BEST_KEY = opts.bestKey || 'orchardBlade.best';
let best = load(BEST_KEY, 0) | 0;
const settings = Object.assign({ sens: 1.0, sound: true }, load('orchardBlade.settings', {}));
function saveSettings() { save('orchardBlade.settings', settings); }

// ---------------------------------------------------------------- fruit definitions (original procedural art)
const FRUITS = [
  { name: 'orange', sz: 1.00, skin: ['#ffd27a', '#f5951c', '#9c4706'], juice: '#ff9a1a', pitch: 1.0 },
  { name: 'melon',  sz: 1.30, skin: ['#8ed98a', '#2e8a38', '#0f3a17'], juice: '#ff2b4b', pitch: 0.7 },
  { name: 'apple',  sz: 0.95, skin: ['#ff8080', '#d4202f', '#5e0610'], juice: '#f3e3a2', pitch: 1.15 },
  { name: 'kiwi',   sz: 0.85, skin: ['#c9a06a', '#8a6236', '#3e2712'], juice: '#93d63c', pitch: 1.25 },
  { name: 'plum',   sz: 0.85, skin: ['#c88ae6', '#6d2690', '#26073a'], juice: '#c13ae0', pitch: 1.3 },
  { name: 'lemon',  sz: 0.92, skin: ['#fff7a8', '#f2d51a', '#9c7f05'], juice: '#ffe63a', pitch: 1.1 },
];

// ---------------------------------------------------------------- audio (Web Audio, all synthesized)
let AC = null, master = null, noiseBuf = null;
function initAudio() {
  if (AC) { if (AC.state === 'suspended') AC.resume(); return; }
  try {
    AC = new (window.AudioContext || window.webkitAudioContext)();
    master = AC.createGain();
    master.gain.value = settings.sound ? 0.8 : 0;
    const comp = AC.createDynamicsCompressor();
    comp.threshold.value = -14; comp.ratio.value = 4;
    master.connect(comp); comp.connect(AC.destination);
    noiseBuf = AC.createBuffer(1, Math.floor(AC.sampleRate * 2), AC.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  } catch (e) { AC = null; }
}
function noise(dur, type, f0, f1, q, vol, delay = 0) {
  if (!AC || !settings.sound) return;
  const t = AC.currentTime + delay;
  const src = AC.createBufferSource(); src.buffer = noiseBuf;
  const f = AC.createBiquadFilter(); f.type = type; f.Q.value = q;
  f.frequency.setValueAtTime(f0, t); f.frequency.exponentialRampToValueAtTime(f1, t + dur);
  const g = AC.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + Math.min(0.015, dur * 0.2));
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(f); f.connect(g); g.connect(master);
  src.start(t, Math.random() * 0.5); src.stop(t + dur + 0.05);
}
function tone(type, f0, f1, dur, vol, delay = 0) {
  if (!AC || !settings.sound) return;
  const t = AC.currentTime + delay;
  const o = AC.createOscillator(); o.type = type;
  o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + dur);
  const g = AC.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g); g.connect(master);
  o.start(t); o.stop(t + dur + 0.05);
}
const sfx = {
  swoosh() { noise(0.22, 'bandpass', 450, 3400, 1.4, 0.32); },
  slice(p) {
    noise(0.07, 'highpass', 4000, 7000, 0.7, 0.22);
    noise(0.28, 'lowpass', 2200 * p, 250, 1.2, 0.55);
    tone('sine', 240 * p, 70, 0.16, 0.35);
  },
  bomb() {
    noise(1.5, 'lowpass', 3000, 60, 0.8, 1.0);
    tone('sine', 95, 28, 1.0, 0.9);
    tone('sawtooth', 160, 40, 0.45, 0.22);
  },
  combo(n) {
    const steps = [0, 4, 7, 12, 16, 19, 24];
    for (let i = 0; i < Math.min(n, steps.length); i++) {
      const f = 587 * Math.pow(2, steps[i] / 12);
      tone('triangle', f, f * 1.01, 0.28, 0.22, i * 0.065);
    }
  },
  launch() { tone('sine', 110, 230, 0.2, 0.16); noise(0.16, 'bandpass', 250, 900, 2, 0.07); },
  click() { tone('triangle', 900, 680, 0.07, 0.15); },
  start() { tone('triangle', 440, 880, 0.18, 0.2); tone('triangle', 660, 1320, 0.22, 0.18, 0.09); },
  over() { tone('triangle', 520, 260, 0.6, 0.22); tone('triangle', 390, 160, 0.9, 0.2, 0.18); },
  hurt() { tone('square', 220, 110, 0.25, 0.08, 0.05); },
};
function applySound() { if (master) master.gain.value = settings.sound ? 0.8 : 0; }

// ---------------------------------------------------------------- sprite rendering
function makeCanvas(w, h) { const c = document.createElement('canvas'); c.width = Math.max(1, Math.ceil(w)); c.height = Math.max(1, Math.ceil(h)); return c; }
function makeSprite(r, pad, draw) {
  const size = Math.ceil(r * 2 * pad * DPR);
  const c = makeCanvas(size, size);
  const g = c.getContext('2d');
  g.setTransform(DPR, 0, 0, DPR, size / 2, size / 2);
  draw(g, r);
  return { c, pad };
}
function drawSprite(s, r) { const h = r * s.pad; ctx.drawImage(s.c, -h, -h, h * 2, h * 2); }

function drawWhole(g, f, r) {
  const body = () => { g.beginPath(); if (f.name === 'lemon') g.ellipse(0, 0, r * 1.1, r * 0.9, 0, 0, TAU); else g.arc(0, 0, r, 0, TAU); };
  // lemon tips (behind body)
  if (f.name === 'lemon') {
    g.fillStyle = f.skin[1];
    g.beginPath(); g.ellipse(r * 1.08, 0, r * 0.16, r * 0.12, 0, 0, TAU); g.fill();
    g.beginPath(); g.ellipse(-r * 1.08, 0, r * 0.13, r * 0.1, 0, 0, TAU); g.fill();
  }
  body();
  const gr = g.createRadialGradient(-r * 0.35, -r * 0.4, r * 0.08, 0, 0, r * 1.15);
  gr.addColorStop(0, f.skin[0]); gr.addColorStop(0.5, f.skin[1]); gr.addColorStop(1, f.skin[2]);
  g.fillStyle = gr; g.fill();
  g.save(); body(); g.clip();
  switch (f.name) {
    case 'orange': case 'lemon': {
      g.fillStyle = f.name === 'orange' ? 'rgba(110,45,0,0.17)' : 'rgba(120,95,0,0.14)';
      for (let i = 0; i < 180; i++) { const a = Math.random() * TAU, d = Math.sqrt(Math.random()) * r * 1.1; g.beginPath(); g.arc(Math.cos(a) * d, Math.sin(a) * d, r * 0.022, 0, TAU); g.fill(); }
      break;
    }
    case 'melon': {
      g.strokeStyle = 'rgba(14,62,22,0.85)'; g.lineWidth = r * 0.15; g.lineCap = 'round';
      for (let i = -4; i <= 4; i++) {
        g.beginPath();
        for (let k = 0; k <= 24; k++) {
          const y = -r + (2 * r * k) / 24;
          const bulge = Math.sqrt(Math.max(0, 1 - (y / r) ** 2));
          const x = i * r * 0.27 * bulge + Math.sin((y / r) * 9 + i * 1.7) * r * 0.035;
          k ? g.lineTo(x, y) : g.moveTo(x, y);
        }
        g.stroke();
      }
      break;
    }
    case 'apple': {
      g.strokeStyle = 'rgba(255,210,120,0.13)'; g.lineWidth = r * 0.035;
      for (let i = 0; i < 16; i++) { const x = rand(-r, r); g.beginPath(); g.moveTo(x, r); g.quadraticCurveTo(x * 1.1, 0, x * 0.5, -r * 0.75); g.stroke(); }
      g.fillStyle = 'rgba(255,240,180,0.25)';
      for (let i = 0; i < 40; i++) { g.beginPath(); g.arc(rand(-r, r), rand(-r, r), r * 0.015, 0, TAU); g.fill(); }
      break;
    }
    case 'kiwi': {
      g.lineWidth = Math.max(0.6, r * 0.018);
      for (let i = 0; i < 700; i++) {
        const a = Math.random() * TAU, d = Math.sqrt(Math.random()) * r, x = Math.cos(a) * d, y = Math.sin(a) * d, b = Math.random() * TAU, l = r * rand(0.03, 0.07);
        g.strokeStyle = Math.random() < 0.7 ? 'rgba(45,25,8,0.28)' : 'rgba(235,205,150,0.16)';
        g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(b) * l, y + Math.sin(b) * l); g.stroke();
      }
      break;
    }
    case 'plum': {
      const bl = g.createRadialGradient(-r * 0.2, -r * 0.3, 0, -r * 0.2, -r * 0.3, r * 1.0);
      bl.addColorStop(0, 'rgba(235,215,255,0.28)'); bl.addColorStop(1, 'rgba(235,215,255,0)');
      g.fillStyle = bl; g.fillRect(-r, -r, r * 2, r * 2);
      g.strokeStyle = 'rgba(30,0,45,0.4)'; g.lineWidth = r * 0.05;
      g.beginPath(); g.moveTo(0, -r); g.quadraticCurveTo(r * 0.4, 0, 0, r); g.stroke();
      break;
    }
  }
  const ed = g.createRadialGradient(0, 0, r * 0.55, 0, 0, r * 1.1);
  ed.addColorStop(0, 'rgba(0,0,0,0)'); ed.addColorStop(1, 'rgba(0,0,0,0.38)');
  g.fillStyle = ed; g.fillRect(-r * 1.2, -r * 1.2, r * 2.4, r * 2.4);
  g.restore();
  // stems & leaves
  if (f.name === 'orange') {
    g.fillStyle = '#4f7d22'; g.beginPath(); g.arc(0, -r * 0.9, r * 0.1, 0, TAU); g.fill();
    g.fillStyle = '#2f5212'; g.beginPath(); g.arc(0, -r * 0.9, r * 0.045, 0, TAU); g.fill();
  } else if (f.name === 'apple') {
    g.fillStyle = 'rgba(60,0,8,0.45)'; g.beginPath(); g.ellipse(0, -r * 0.82, r * 0.16, r * 0.07, 0, 0, TAU); g.fill();
    g.strokeStyle = '#5a3a1a'; g.lineWidth = r * 0.08; g.lineCap = 'round';
    g.beginPath(); g.moveTo(0, -r * 0.8); g.quadraticCurveTo(r * 0.02, -r * 1.05, r * 0.12, -r * 1.22); g.stroke();
    g.save(); g.translate(r * 0.14, -r * 1.06); g.rotate(-0.45);
    g.fillStyle = '#4ca63a'; g.beginPath(); g.ellipse(r * 0.22, 0, r * 0.24, r * 0.1, 0, 0, TAU); g.fill();
    g.strokeStyle = '#2d6e22'; g.lineWidth = r * 0.025; g.beginPath(); g.moveTo(0, 0); g.lineTo(r * 0.42, 0); g.stroke();
    g.restore();
  } else if (f.name === 'plum') {
    g.strokeStyle = '#5a3a1a'; g.lineWidth = r * 0.07; g.lineCap = 'round';
    g.beginPath(); g.moveTo(0, -r * 0.95); g.lineTo(r * 0.07, -r * 1.18); g.stroke();
  } else if (f.name === 'kiwi') {
    g.fillStyle = '#3a2410'; g.beginPath(); g.arc(r * 0.98, 0, r * 0.06, 0, TAU); g.fill();
  }
  // specular
  g.fillStyle = 'rgba(255,255,255,0.38)';
  g.beginPath(); g.ellipse(-r * 0.38, -r * 0.42, r * 0.26, r * 0.13, -0.7, 0, TAU); g.fill();
  g.fillStyle = 'rgba(255,255,255,0.5)';
  g.beginPath(); g.arc(-r * 0.12, -r * 0.6, r * 0.04, 0, TAU); g.fill();
}

function disc(g, r, fill) { g.beginPath(); g.arc(0, 0, r, 0, TAU); g.fillStyle = fill; g.fill(); }
function radial(g, r, stops) { const gr = g.createRadialGradient(0, 0, 0, 0, 0, r); for (const [p, c] of stops) gr.addColorStop(p, c); return gr; }

function drawCut(g, f, r) {
  switch (f.name) {
    case 'orange': case 'lemon': {
      const o = f.name === 'orange';
      disc(g, r, f.skin[1]);
      disc(g, r * 0.9, o ? '#fff0d4' : '#fffbe0');
      disc(g, r * 0.82, radial(g, r * 0.82, o ? [[0, '#ffdc90'], [1, '#f58d14']] : [[0, '#fffab8'], [1, '#efd21a']]));
      const n = o ? 10 : 8;
      g.strokeStyle = o ? '#fff2d8' : '#fffbe6'; g.lineWidth = r * 0.05; g.lineCap = 'round';
      for (let i = 0; i < n; i++) { const a = (i / n) * TAU; g.beginPath(); g.moveTo(Math.cos(a) * r * 0.12, Math.sin(a) * r * 0.12); g.lineTo(Math.cos(a) * r * 0.8, Math.sin(a) * r * 0.8); g.stroke(); }
      g.fillStyle = 'rgba(255,255,255,0.28)';
      for (let i = 0; i < 50; i++) { const a = Math.random() * TAU, d = rand(0.2, 0.75) * r; g.beginPath(); g.ellipse(Math.cos(a) * d, Math.sin(a) * d, r * 0.05, r * 0.018, a, 0, TAU); g.fill(); }
      disc(g, r * 0.1, o ? '#fff2d8' : '#fffbe6');
      break;
    }
    case 'melon': {
      disc(g, r, '#1d6628');
      disc(g, r * 0.94, '#d2f0b4');
      disc(g, r * 0.86, radial(g, r * 0.86, [[0, '#ff7e8a'], [0.7, '#f0344f'], [1, '#d8183a']]));
      const seed = (a, d) => { g.save(); g.rotate(a); g.translate(d, 0); g.fillStyle = '#1b0f0f'; g.beginPath(); g.ellipse(0, 0, r * 0.075, r * 0.042, 0, 0, TAU); g.fill(); g.fillStyle = 'rgba(255,255,255,0.35)'; g.beginPath(); g.arc(-r * 0.02, -r * 0.012, r * 0.012, 0, TAU); g.fill(); g.restore(); };
      for (let i = 0; i < 12; i++) seed((i / 12) * TAU + 0.2, r * 0.55);
      for (let i = 0; i < 7; i++) seed((i / 7) * TAU, r * 0.3);
      break;
    }
    case 'apple': {
      disc(g, r, f.skin[1]);
      disc(g, r * 0.94, radial(g, r * 0.94, [[0, '#fffbea'], [1, '#f0dea0']]));
      g.strokeStyle = 'rgba(170,130,60,0.45)'; g.lineWidth = r * 0.025;
      for (let i = 0; i < 5; i++) { g.save(); g.rotate((i / 5) * TAU); g.beginPath(); g.ellipse(r * 0.17, 0, r * 0.13, r * 0.065, 0, 0, TAU); g.stroke(); g.restore(); }
      for (let i = 0; i < 5; i++) { g.save(); g.rotate((i / 5) * TAU); g.fillStyle = '#4a2a10'; g.beginPath(); g.ellipse(r * 0.17, 0, r * 0.06, r * 0.03, 0, 0, TAU); g.fill(); g.restore(); }
      break;
    }
    case 'kiwi': {
      disc(g, r, '#7a5530');
      disc(g, r * 0.94, radial(g, r * 0.94, [[0, '#f0fad0'], [0.25, '#c6ec7a'], [0.7, '#7cc23a'], [1, '#559a1e']]));
      g.strokeStyle = 'rgba(255,255,255,0.14)'; g.lineWidth = r * 0.02;
      for (let i = 0; i < 40; i++) { const a = (i / 40) * TAU; g.beginPath(); g.moveTo(Math.cos(a) * r * 0.25, Math.sin(a) * r * 0.25); g.lineTo(Math.cos(a) * r * 0.85, Math.sin(a) * r * 0.85); g.stroke(); }
      g.fillStyle = '#f6fbe6'; g.beginPath(); g.ellipse(0, 0, r * 0.2, r * 0.14, 0, 0, TAU); g.fill();
      g.fillStyle = '#111';
      for (let i = 0; i < 40; i++) { const a = (i / 40) * TAU + rand(-0.05, 0.05), d = r * rand(0.27, 0.38); g.save(); g.rotate(a); g.beginPath(); g.ellipse(d, 0, r * 0.032, r * 0.014, 0, 0, TAU); g.fill(); g.restore(); }
      break;
    }
    case 'plum': {
      disc(g, r, f.skin[1]);
      disc(g, r * 0.93, radial(g, r * 0.93, [[0, '#ffd65a'], [0.7, '#f2a033'], [1, '#c8402a']]));
      g.fillStyle = '#9a6430'; g.strokeStyle = '#5a3510'; g.lineWidth = r * 0.03;
      g.beginPath(); g.ellipse(0, 0, r * 0.3, r * 0.21, 0, 0, TAU); g.fill(); g.stroke();
      g.strokeStyle = 'rgba(70,40,10,0.5)'; g.lineWidth = r * 0.02;
      for (let i = 0; i < 5; i++) { g.beginPath(); g.moveTo(-r * 0.22 + i * r * 0.1, -r * 0.12); g.quadraticCurveTo(-r * 0.18 + i * r * 0.1, 0, -r * 0.22 + i * r * 0.1, r * 0.12); g.stroke(); }
      break;
    }
  }
  g.fillStyle = 'rgba(255,255,255,0.16)';
  g.beginPath(); g.ellipse(-r * 0.3, -r * 0.35, r * 0.35, r * 0.15, -0.7, 0, TAU); g.fill();
}

function drawBombSprite(g, r) {
  // fuse
  g.strokeStyle = '#c9a26a'; g.lineWidth = r * 0.09; g.lineCap = 'round';
  g.beginPath(); g.moveTo(0, -r * 1.05); g.bezierCurveTo(r * 0.05, -r * 1.35, r * 0.3, -r * 1.25, r * 0.45, -r * 1.45); g.stroke();
  g.strokeStyle = 'rgba(80,50,20,0.6)'; g.lineWidth = r * 0.03; g.setLineDash([r * 0.06, r * 0.06]);
  g.beginPath(); g.moveTo(0, -r * 1.05); g.bezierCurveTo(r * 0.05, -r * 1.35, r * 0.3, -r * 1.25, r * 0.45, -r * 1.45); g.stroke();
  g.setLineDash([]);
  // cap
  const cg = g.createLinearGradient(-r * 0.3, 0, r * 0.3, 0);
  cg.addColorStop(0, '#555'); cg.addColorStop(0.5, '#b8b8b8'); cg.addColorStop(1, '#444');
  g.fillStyle = cg; g.fillRect(-r * 0.28, -r * 1.12, r * 0.56, r * 0.24);
  // body
  g.beginPath(); g.arc(0, 0, r, 0, TAU);
  const gr = g.createRadialGradient(-r * 0.35, -r * 0.4, r * 0.05, 0, 0, r * 1.1);
  gr.addColorStop(0, '#6a6a76'); gr.addColorStop(0.45, '#25252c'); gr.addColorStop(1, '#050507');
  g.fillStyle = gr; g.fill();
  // red danger mark
  g.strokeStyle = 'rgba(230,40,30,0.9)'; g.lineWidth = r * 0.14; g.lineCap = 'round';
  g.beginPath(); g.moveTo(-r * 0.3, -r * 0.3); g.lineTo(r * 0.3, r * 0.3); g.moveTo(r * 0.3, -r * 0.3); g.lineTo(-r * 0.3, r * 0.3); g.stroke();
  g.strokeStyle = 'rgba(230,40,30,0.55)'; g.lineWidth = r * 0.05;
  g.beginPath(); g.arc(0, 0, r * 0.62, 0, TAU); g.stroke();
  // shine
  g.fillStyle = 'rgba(255,255,255,0.35)';
  g.beginPath(); g.ellipse(-r * 0.4, -r * 0.45, r * 0.22, r * 0.1, -0.7, 0, TAU); g.fill();
}
function glowSprite(r, rgb, a) {
  const size = Math.ceil(r * 2 * DPR);
  const c = makeCanvas(size, size), g = c.getContext('2d');
  const gr = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gr.addColorStop(0, `rgba(${rgb},${a})`); gr.addColorStop(0.35, `rgba(${rgb},${a * 0.45})`); gr.addColorStop(1, `rgba(${rgb},0)`);
  g.fillStyle = gr; g.fillRect(0, 0, size, size);
  return { c, pad: 1 };
}

function buildSprites() {
  SPR.whole = FRUITS.map(f => makeSprite(BASE_R * f.sz, 1.45, (g, r) => drawWhole(g, f, r)));
  SPR.cut = FRUITS.map(f => makeSprite(BASE_R * f.sz, 1.05, (g, r) => drawCut(g, f, r)));
  SPR.bomb = makeSprite(BASE_R * 0.95, 1.7, drawBombSprite);
  SPR.bombGlow = glowSprite(64, '255,50,25', 0.7);
  SPR.glowBlue = glowSprite(64, '110,200,255', 0.9);
  SPR.glowWarm = glowSprite(64, '255,180,80', 1.0);
}

// ---------------------------------------------------------------- dojo background (rendered once per resize)
function buildBackground() {
  bg = makeCanvas(W * DPR, H * DPR);
  const g = bg.getContext('2d');
  g.setTransform(DPR, 0, 0, DPR, 0, 0);
  const rng = mulberry32(7);
  g.fillStyle = '#26150b'; g.fillRect(0, 0, W, H);
  const pw = clamp(W / 8, 90, 170);
  const n = Math.ceil(W / pw) + 1;
  for (let i = 0; i < n; i++) {
    const x = i * pw;
    g.save(); g.beginPath(); g.rect(x, 0, pw, H); g.clip();
    g.fillStyle = `hsl(${21 + rng() * 9},${36 + rng() * 12}%,${12 + rng() * 6}%)`;
    g.fillRect(x, 0, pw, H);
    for (let j = 0; j < 28; j++) {
      const gx = x + rng() * pw, amp = 2 + rng() * 7, fq = 0.003 + rng() * 0.01, ph = rng() * TAU;
      g.beginPath();
      for (let y = -10; y <= H + 10; y += 10) { const xx = gx + Math.sin(y * fq + ph) * amp + Math.sin(y * fq * 3.3 + ph) * amp * 0.25; y < 0 ? g.moveTo(xx, y) : g.lineTo(xx, y); }
      g.strokeStyle = rng() < 0.72 ? `rgba(0,0,0,${0.07 + rng() * 0.15})` : `rgba(255,190,130,${0.03 + rng() * 0.05})`;
      g.lineWidth = 0.4 + rng() * 1.8; g.stroke();
    }
    if (rng() < 0.55) {
      const kx = x + pw * (0.3 + rng() * 0.4), ky = rng() * H;
      for (let k = 6; k >= 1; k--) { g.beginPath(); g.ellipse(kx, ky, k * 3, k * 7.5, 0, 0, TAU); g.strokeStyle = `rgba(20,8,2,${0.12 + (6 - k) * 0.04})`; g.lineWidth = 1.2; g.stroke(); }
      g.fillStyle = 'rgba(15,6,2,0.6)'; g.beginPath(); g.ellipse(kx, ky, 2.5, 5, 0, 0, TAU); g.fill();
    }
    const sh = g.createLinearGradient(x, 0, x + pw, 0);
    sh.addColorStop(0, 'rgba(0,0,0,0.32)'); sh.addColorStop(0.15, 'rgba(255,220,180,0.03)'); sh.addColorStop(0.6, 'rgba(255,220,180,0.02)'); sh.addColorStop(1, 'rgba(0,0,0,0.3)');
    g.fillStyle = sh; g.fillRect(x, 0, pw, H);
    g.restore();
    g.fillStyle = 'rgba(0,0,0,0.6)'; g.fillRect(x - 1.5, 0, 3, H);
    g.fillStyle = 'rgba(255,200,150,0.06)'; g.fillRect(x + 1.5, 0, 1, H);
  }
  // top crossbeam
  const bh = clamp(H * 0.065, 28, 64), by = H * 0.055;
  const bgr = g.createLinearGradient(0, by, 0, by + bh);
  bgr.addColorStop(0, '#3a2213'); bgr.addColorStop(0.5, '#2a170b'); bgr.addColorStop(1, '#170c05');
  g.fillStyle = 'rgba(0,0,0,0.5)'; g.fillRect(0, by + bh, W, 8);
  g.fillStyle = bgr; g.fillRect(0, by, W, bh);
  for (let j = 0; j < 16; j++) {
    const gy = by + rng() * bh, amp = 1 + rng() * 2, ph = rng() * TAU;
    g.beginPath(); for (let xx = 0; xx <= W; xx += 14) { const yy = gy + Math.sin(xx * 0.01 + ph) * amp; xx ? g.lineTo(xx, yy) : g.moveTo(xx, yy); }
    g.strokeStyle = `rgba(0,0,0,${0.1 + rng() * 0.15})`; g.lineWidth = 0.5 + rng(); g.stroke();
  }
  for (let i = 0; i < n; i++) { const x = i * pw + pw / 2; g.fillStyle = '#0d0703'; g.beginPath(); g.arc(x, by + bh / 2, 3.2, 0, TAU); g.fill(); g.fillStyle = 'rgba(255,220,180,0.15)'; g.beginPath(); g.arc(x - 0.8, by + bh / 2 - 0.8, 1.2, 0, TAU); g.fill(); }
  // paper lanterns
  const lu = clamp(Math.min(W, H) / 800, 0.6, 1.5);
  const lanterns = W > 700 ? [W * 0.13, W * 0.87] : [W * 0.82];
  for (const lx of lanterns) {
    const ly = by + bh + 70 * lu, lw = 34 * lu, lh = 46 * lu;
    g.save(); g.globalCompositeOperation = 'lighter';
    const glow = g.createRadialGradient(lx, ly, 0, lx, ly, 260 * lu);
    glow.addColorStop(0, 'rgba(255,140,50,0.28)'); glow.addColorStop(0.4, 'rgba(255,110,40,0.08)'); glow.addColorStop(1, 'rgba(255,100,40,0)');
    g.fillStyle = glow; g.fillRect(lx - 260 * lu, ly - 260 * lu, 520 * lu, 520 * lu);
    g.restore();
    g.strokeStyle = '#120904'; g.lineWidth = 2; g.beginPath(); g.moveTo(lx, by + bh); g.lineTo(lx, ly - lh); g.stroke();
    const lg = g.createRadialGradient(lx - lw * 0.2, ly - lh * 0.2, 2, lx, ly, lh);
    lg.addColorStop(0, '#ffe2a0'); lg.addColorStop(0.45, '#ff9440'); lg.addColorStop(1, '#a42a12');
    g.fillStyle = lg; g.beginPath(); g.ellipse(lx, ly, lw, lh, 0, 0, TAU); g.fill();
    g.save(); g.beginPath(); g.ellipse(lx, ly, lw, lh, 0, 0, TAU); g.clip();
    g.strokeStyle = 'rgba(120,30,10,0.45)'; g.lineWidth = 1.2;
    for (let k = -4; k <= 4; k++) { const yy = ly + k * lh * 0.22; g.beginPath(); g.moveTo(lx - lw, yy); g.lineTo(lx + lw, yy); g.stroke(); }
    g.beginPath(); g.ellipse(lx, ly, lw * 0.45, lh, 0, 0, TAU); g.stroke();
    g.restore();
    g.fillStyle = '#1a0d05';
    g.fillRect(lx - lw * 0.55, ly - lh - 5 * lu, lw * 1.1, 8 * lu);
    g.fillRect(lx - lw * 0.55, ly + lh - 3 * lu, lw * 1.1, 8 * lu);
    g.strokeStyle = '#a42a12'; g.lineWidth = 2;
    for (let k = -2; k <= 2; k++) { g.beginPath(); g.moveTo(lx + k * 4 * lu, ly + lh + 5 * lu); g.lineTo(lx + k * 4 * lu, ly + lh + 22 * lu); g.stroke(); }
  }
  // warm overhead light + vignette
  g.save(); g.globalCompositeOperation = 'lighter';
  const top = g.createRadialGradient(W / 2, -H * 0.1, 0, W / 2, -H * 0.1, Math.max(W, H) * 0.9);
  top.addColorStop(0, 'rgba(255,150,70,0.13)'); top.addColorStop(1, 'rgba(255,150,70,0)');
  g.fillStyle = top; g.fillRect(0, 0, W, H);
  g.restore();
  const vg = g.createRadialGradient(W / 2, H * 0.45, Math.min(W, H) * 0.25, W / 2, H * 0.5, Math.hypot(W, H) * 0.62);
  vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(0,0,0,0.78)');
  g.fillStyle = vg; g.fillRect(0, 0, W, H);
}

function resize() {
  W = Math.max(320, window.innerWidth); H = Math.max(240, window.innerHeight);
  DPR = Math.min(2, window.devicePixelRatio || 1);
  cv.width = Math.round(W * DPR); cv.height = Math.round(H * DPR);
  U = Math.min(W, H) / 800;
  BASE_R = clamp(46 * U, 24, 80);
  buildSprites(); buildBackground();
  cx = clamp(cx, 0, W); cy = clamp(cy, 0, H);
}

// ---------------------------------------------------------------- game state
let state = 'menu';            // menu | playing | paused | over
let settingsOpen = false;
let score = 0, lives = 3, elapsed = 0, nextWave = 1, overT = 0, menuT = 0;
let sliced = 0, bestCombo = 0, newBest = false;
let objs = [], halves = [], parts = [], popups = [], stains = [], queue = [];
let shake = 0, flash = 0, timeScale = 1, scorePulse = 0, heartHit = -1, heartT = 0;
const swing = { count: 0, last: 0, x: 0, y: 0 };

const diff = () => clamp(elapsed / 150, 0, 1);
const grav = () => H * (1.5 + 0.8 * diff());

function resetWorld() { objs = []; halves = []; parts = []; popups = []; stains = []; queue = []; swing.count = 0; }
function startGame() {
  resetWorld();
  state = 'playing'; settingsOpen = false;
  score = 0; lives = 3; elapsed = 0; nextWave = 0.9; sliced = 0; bestCombo = 0; newBest = false;
  timeScale = 1; flash = 0; shake = 0;
  sfx.start();
  emit('start');
}
function toMenu() { resetWorld(); state = 'menu'; settingsOpen = false; emit('menu'); }
function pauseGame() { if (state === 'playing') { endSwing(); state = 'paused'; mouseDown = false; blade = false; emit('pause'); } }
function resumeGame() { if (state === 'paused') { state = 'playing'; settingsOpen = false; emit('resume'); } }
function gameOver() {
  endSwing();
  state = 'over'; overT = 0; queue = [];
  if (score > best) { best = score; newBest = true; save(BEST_KEY, best); }
  sfx.over();
  emit('over');
}

function scheduleWave() {
  const d = diff();
  let n = 1 + Math.floor(Math.random() * (1.7 + d * 3.6));
  if (Math.random() < 0.07 + 0.15 * d) n += 2;
  n = Math.min(n, 7);
  const bombP = elapsed < 7 ? 0 : 0.06 + 0.22 * d;
  const maxBombs = 1 + Math.floor(d * 2.2);
  const stagger = Math.random() < 0.5 ? rand(0.07, 0.2) : rand(0, 0.03);
  let bombs = 0;
  const items = [];
  for (let i = 0; i < n; i++) {
    let b = Math.random() < bombP && bombs < maxBombs;
    if (b) bombs++;
    items.push(b);
  }
  if (items.every(b => b)) items[0] = false;
  if (n === 1 && elapsed > 25 && Math.random() < bombP * 0.6) items.push(true); // lone fruit with a bomb chaser
  items.forEach((b, i) => queue.push({ t: i * stagger, bomb: b }));
  nextWave = lerp(2.0, 0.75, d) * rand(0.85, 1.15) + items.length * stagger * 0.6;
}
function launch(isBomb) {
  const type = Math.floor(Math.random() * FRUITS.length);
  const r = isBomb ? BASE_R * 0.95 : BASE_R * FRUITS[type].sz;
  const x = rand(W * 0.12, W * 0.88);
  const g = grav();
  const rise = H * rand(0.5, 0.88);
  const vy = -Math.sqrt(2 * g * (rise + r));
  const tApex = -vy / g;
  const tx = rand(W * 0.25, W * 0.75);
  const vx = (tx - x) / (tApex * rand(1.1, 1.8)) * (1 + diff() * 0.25);
  objs.push({ bomb: isBomb, type, x, y: H + r, vx, vy, rot: rand(0, TAU), vr: rand(-4, 4) * (isBomb ? 0.35 : 1), r, dead: false, seed: Math.random() * 10 });
  sfx.launch();
}

// ---------------------------------------------------------------- slicing
function segHitsCircle(ax, ay, bx, by, cx0, cy0, r) {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((cx0 - ax) * dx + (cy0 - ay) * dy) / l2 : 0;
  t = clamp(t, 0, 1);
  const px = ax + dx * t - cx0, py = ay + dy * t - cy0;
  return px * px + py * py <= r * r;
}
function sliceSegment(ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy);
  if (len < 0.5) return;
  const ang = Math.atan2(dy, dx), ux = dx / len, uy = dy / len;
  for (const o of objs) {
    if (o.dead || state !== 'playing') continue;
    if (o.y - o.r > H) continue;
    if (!segHitsCircle(ax, ay, bx, by, o.x, o.y, o.r * 1.02)) continue;
    o.dead = true;
    if (o.bomb) hitBomb(o); else sliceFruit(o, ang, ux, uy);
  }
}
function sliceFruit(o, ang, ux, uy) {
  const F = FRUITS[o.type];
  score += 1; sliced++; scorePulse = 1;
  const nx = -Math.sin(ang), ny = Math.cos(ang);
  const sep = 70 * U + Math.hypot(o.vx, o.vy) * 0.06;
  for (const s of [1, -1]) {
    halves.push({ type: o.type, x: o.x + nx * s * 2, y: o.y + ny * s * 2,
      vx: o.vx * 0.55 + nx * s * sep + ux * 60 * U, vy: Math.min(o.vy, 0) * 0.35 + ny * s * sep + uy * 60 * U,
      rot: ang, vr: s * rand(1.5, 4.5), skinRot: o.rot - ang, side: s, r: o.r });
  }
  splash(o.x, o.y, F.juice, o.r, ux, uy);
  addStain(o.x, o.y, F.juice, o.r);
  sfx.slice(F.pitch * rand(0.92, 1.08));
  swing.count++; swing.last = nowS(); swing.x = o.x; swing.y = o.y;
}
function hitBomb(o) {
  lives = Math.max(0, lives - 1);
  heartHit = lives; heartT = 1;
  flash = 1; shake = Math.max(shake, 26 * U + 8); timeScale = 0.22;
  explode(o.x, o.y);
  sfx.bomb(); sfx.hurt();
  emit('bomb');
  popups.push({ text: '−1 LIFE', sub: '', x: o.x, y: o.y - o.r, life: 1.1, max: 1.1, size: 34 * U + 10, col: '#ff5a48' });
  swing.count = 0;
  if (lives <= 0) gameOver();
}
function endSwing() {
  if (swing.count >= 3 && state === 'playing') {
    const n = swing.count;
    score += n; scorePulse = 1.4;
    bestCombo = Math.max(bestCombo, n);
    popups.push({ text: `+${n} COMBO`, sub: `${n} FRUIT SWING`, x: swing.x, y: swing.y - BASE_R * 1.4, life: 1.4, max: 1.4, size: 46 * U + 12, col: '#ffd54a' });
    sfx.combo(n);
  }
  swing.count = 0;
}

// ---------------------------------------------------------------- particles & effects
const MAX_PARTS = 900;
function addPart(p) { if (parts.length >= MAX_PARTS) parts.splice(0, 40); parts.push(p); }
function splash(x, y, col, r, ux, uy) {
  const g = grav();
  for (let i = 0; i < 26; i++) {
    const a = Math.random() * TAU, sp = rand(60, 430) * U, push = rand(0, 320) * U;
    const life = rand(0.45, 1.0);
    addPart({ k: 0, x, y, vx: Math.cos(a) * sp + ux * push, vy: Math.sin(a) * sp + uy * push - 80 * U, g: g * 0.55, life, max: life, sz: r * rand(0.05, 0.15), col });
  }
  for (let i = 0; i < 8; i++) {
    const life = rand(0.25, 0.5);
    addPart({ k: 1, x, y, vx: ux * rand(300, 900) * U + rand(-80, 80) * U, vy: uy * rand(300, 900) * U + rand(-80, 80) * U, g: 0, life, max: life, sz: 2 + 2 * U, col: '255,255,255' });
  }
}
function addStain(x, y, col, r) {
  if (stains.length > 28) stains.shift();
  const blobs = [{ dx: 0, dy: 0, r: r * rand(0.55, 0.8) }];
  for (let i = 0; i < 9; i++) { const a = Math.random() * TAU, d = r * rand(0.6, 1.9); blobs.push({ dx: Math.cos(a) * d, dy: Math.sin(a) * d, r: r * rand(0.06, 0.24) }); }
  stains.push({ x, y, col, blobs, life: 1 });
}
function explode(x, y) {
  for (let i = 0; i < 70; i++) {
    const a = Math.random() * TAU, sp = rand(150, 1000) * U, life = rand(0.3, 0.9);
    addPart({ k: 1, x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, g: grav() * 0.3, life, max: life, sz: rand(2, 4.5) * (0.6 + U * 0.5), col: Math.random() < 0.5 ? '255,200,90' : '255,110,40' });
  }
  for (let i = 0; i < 18; i++) {
    const a = Math.random() * TAU, sp = rand(20, 160) * U, life = rand(0.8, 1.6);
    addPart({ k: 2, x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 40 * U, g: -20 * U, life, max: life, sz: BASE_R * rand(0.4, 0.8), col: '#2a2420' });
  }
  addPart({ k: 3, x, y, vx: 0, vy: 0, g: 0, life: 0.5, max: 0.5, sz: BASE_R * 6, col: '255,190,120' });
}

// ---------------------------------------------------------------- input (driven by the page's adapter)
let cx = window.innerWidth / 2, cy = window.innerHeight / 2;
let mouseDown = false, blade = false, dragging = null;
let lastSwoosh = 0, lastMoveT = 0;
const trail = [];
const TRAIL_LIFE = 0.14;

function isFullscreen() { return !!(document.fullscreenElement || document.webkitFullscreenElement); }
function toggleFullscreen() {
  try {
    if (isFullscreen()) { (document.exitFullscreen || document.webkitExitFullscreen).call(document); }
    else {
      const el = document.documentElement, req = el.requestFullscreen || el.webkitRequestFullscreen;
      const p = req && req.call(el);
      if (p && p.catch) p.catch(() => {});
    }
  } catch (e) {}
}

function endDrag() {
  if (!dragging) return;
  if (dragging.save) dragging.save(); else saveSettings();
  dragging = null;
}
function releaseButton() {
  endDrag();
  mouseDown = false; blade = false;
  endSwing();
}
// The slice button went down: click a button under the cursor, resume, or start a blade.
function pressButton() {
  initAudio();
  mouseDown = true;
  const b = hitUI(cx, cy);
  if (b) { blade = false; b.act(cx); if (!b.silent) sfx.click(); return; }
  if (settingsOpen) { blade = false; return; }
  if (state === 'paused') { blade = false; resumeGame(); return; }
  blade = true;
  trail.length = 0; trail.push({ x: cx, y: cy, t: nowS() });
  if (state === 'playing') { sfx.swoosh(); lastSwoosh = nowS(); }
}
// Move the cursor; while the blade is down this slices along the path.
function moveCursor(nx, ny) {
  nx = clamp(nx, 0, W); ny = clamp(ny, 0, H);
  const px = cx, py = cy;
  cx = nx; cy = ny;
  if (dragging) { dragging.set(cx); return; }
  if (!blade || !mouseDown) return;
  const t = nowS();
  const last = trail[trail.length - 1];
  if (!last || Math.hypot(cx - last.x, cy - last.y) > 1.5) { trail.push({ x: cx, y: cy, t }); if (trail.length > 90) trail.shift(); }
  if (state === 'playing') {
    sliceSegment(px, py, cx, cy);
    const dt = Math.max(0.004, t - lastMoveT);
    const speed = Math.hypot(cx - px, cy - py) / dt;
    if (speed > 2600 * U && t - lastSwoosh > 0.2) { sfx.swoosh(); lastSwoosh = t; }
  }
  lastMoveT = t;
}
// Jump the cursor without slicing (used for re-centering).
function setCursor(x, y) {
  cx = clamp(x, 0, W); cy = clamp(y, 0, H);
  trail.length = 0;
  if (blade && mouseDown) trail.push({ x: cx, y: cy, t: nowS() });
}
// Enter / Space / controller confirm: start, restart or resume.
function confirmAction() {
  initAudio();
  if (state === 'menu' && !settingsOpen) startGame();
  else if (state === 'over' && overT > 1) startGame();
  else if (state === 'paused') resumeGame();
}
function togglePause() { if (state === 'playing') pauseGame(); else if (state === 'paused') resumeGame(); }

window.addEventListener('blur', () => { releaseButton(); pauseGame(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) { releaseButton(); pauseGame(); } });
window.addEventListener('contextmenu', e => e.preventDefault());
window.addEventListener('keydown', e => {
  if (input.onKey && input.onKey(e) === true) return;
  if (modal()) return;
  const k = e.key.toLowerCase();
  if (k === 'f') { toggleFullscreen(); }
  else if (k === 'p') { togglePause(); }
  else if (k === 'enter' || k === ' ') { confirmAction(); e.preventDefault(); }
});
window.addEventListener('resize', resize);

// ---------------------------------------------------------------- canvas UI
let ui = [];
function hitUI(x, y) { for (let i = ui.length - 1; i >= 0; i--) { const b = ui[i]; if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) return b; } return null; }
function rr(x, y, w, h, r) { ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); }
function text(str, x, y, size, col, o = {}) {
  ctx.font = font(o.weight || 800, size); ctx.textAlign = o.align || 'center'; ctx.textBaseline = o.base || 'middle';
  ctx.globalAlpha = o.alpha == null ? 1 : o.alpha;
  if (o.stroke !== false) { ctx.lineJoin = 'round'; ctx.lineWidth = Math.max(3, size * 0.16); ctx.strokeStyle = 'rgba(18,7,2,0.92)'; ctx.strokeText(str, x, y); }
  ctx.fillStyle = col; ctx.fillText(str, x, y);
  ctx.globalAlpha = 1;
}
function button(x, y, w, h, label, act, o = {}) {
  const enabled = o.enabled !== false;
  const hov = enabled && cx >= x && cx <= x + w && cy >= y && cy <= y + h;
  ctx.save();
  ctx.globalAlpha = enabled ? 1 : 0.5;
  rr(x, y + 4, w, h, h * 0.28); ctx.fillStyle = 'rgba(0,0,0,0.45)'; ctx.fill();
  rr(x, y, w, h, h * 0.28);
  if (o.primary) { const gr = ctx.createLinearGradient(0, y, 0, y + h); gr.addColorStop(0, hov ? '#f0643a' : '#d9482a'); gr.addColorStop(1, hov ? '#b8321a' : '#9c2812'); ctx.fillStyle = gr; }
  else ctx.fillStyle = hov ? 'rgba(255,225,190,0.24)' : 'rgba(255,225,190,0.1)';
  ctx.fill();
  ctx.lineWidth = hov ? 2.5 : 1.5; ctx.strokeStyle = o.primary ? 'rgba(255,200,150,0.7)' : 'rgba(255,210,160,0.4)'; ctx.stroke();
  if (o.progress != null && o.progress < 1) {
    ctx.save(); rr(x, y, w, h, h * 0.28); ctx.clip();
    ctx.fillStyle = 'rgba(255,255,255,0.18)'; ctx.fillRect(x, y, w * o.progress, h); ctx.restore();
  }
  ctx.restore();
  ctx.globalAlpha = enabled ? 1 : 0.6;
  text(label, x + w / 2, y + h / 2 + 1, o.size || h * 0.42, '#fff4e4', { weight: 700, stroke: false, alpha: enabled ? 1 : 0.6 });
  ctx.globalAlpha = 1;
  if (enabled) ui.push({ x, y, w, h, act, silent: o.silent });
}
function panel(x, y, w, h) {
  ctx.save();
  rr(x, y + 8, w, h, 22); ctx.fillStyle = 'rgba(0,0,0,0.45)'; ctx.fill();
  rr(x, y, w, h, 22);
  const gr = ctx.createLinearGradient(0, y, 0, y + h); gr.addColorStop(0, 'rgba(46,26,14,0.94)'); gr.addColorStop(1, 'rgba(24,12,6,0.94)');
  ctx.fillStyle = gr; ctx.fill();
  ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(255,190,130,0.35)'; ctx.stroke();
  rr(x + 7, y + 7, w - 14, h - 14, 16); ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(255,190,130,0.12)'; ctx.stroke();
  ctx.restore();
}
function dim(a) { ctx.fillStyle = `rgba(8,3,1,${a})`; ctx.fillRect(0, 0, W, H); }
const BW = () => clamp(280 * U, 200, 340), BH = () => clamp(64 * U, 48, 74);

function fsButton() {
  const s = clamp(52 * U, 40, 60), x = W - s - 18, y = H - s - 18;
  const hov = cx >= x && cx <= x + s && cy >= y && cy <= y + s;
  rr(x, y, s, s, 12); ctx.fillStyle = hov ? 'rgba(255,225,190,0.25)' : 'rgba(255,225,190,0.1)'; ctx.fill();
  ctx.strokeStyle = 'rgba(255,210,160,0.45)'; ctx.lineWidth = 1.5; ctx.stroke();
  const fs = isFullscreen(), m = s * 0.27, l = s * 0.16, c = s / 2;
  ctx.strokeStyle = '#fff4e4'; ctx.lineWidth = 2.5; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    const px = x + c + sx * (c - m), py = y + c + sy * (c - m);
    ctx.beginPath();
    if (!fs) { ctx.moveTo(px - sx * l, py); ctx.lineTo(px, py); ctx.lineTo(px, py - sy * l); }
    else { const qx = px - sx * l * 0.9, qy = py - sy * l * 0.9; ctx.moveTo(qx + sx * l, qy); ctx.lineTo(qx, qy); ctx.lineTo(qx, qy + sy * l); }
    ctx.stroke();
  }
  ui.push({ x, y, w: s, h: s, act: toggleFullscreen });
  if (hov) text(fs ? 'Exit fullscreen (F)' : 'Fullscreen (F)', x - 10, y + s / 2, 14, 'rgba(255,230,200,0.8)', { align: 'right', weight: 600 });
}

// ---------------------------------------------------------------- screens
function drawTitle(cxT, cyT, t) {
  const size = clamp(Math.min(W * 0.11, H * 0.15), 44, 128);
  // ink brush circle
  ctx.save(); ctx.translate(cxT, cyT); ctx.rotate(-0.25);
  const R = size * 1.25;
  for (let i = 0; i < 3; i++) {
    ctx.beginPath();
    for (let k = 0; k <= 64; k++) {
      const a = 0.2 + (k / 64) * (TAU - 0.55), rr0 = R * (1 + Math.sin(a * 3 + i) * 0.02);
      const x = Math.cos(a) * rr0 * 1.7, y = Math.sin(a) * rr0 * 0.75;
      k ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    }
    ctx.strokeStyle = `rgba(190,35,20,${0.35 - i * 0.1})`; ctx.lineWidth = size * (0.22 - i * 0.06); ctx.lineCap = 'round'; ctx.stroke();
  }
  ctx.restore();
  ctx.save(); ctx.translate(cxT, cyT);
  ctx.font = font(900, size); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const y1 = -size * 0.45, y2 = size * 0.55;
  ctx.lineJoin = 'round';
  for (const [str, y, s] of [['ORCHARD', y1, 1], ['BLADE', y2, 1.08]]) {
    ctx.font = font(900, size * s);
    ctx.lineWidth = size * 0.2; ctx.strokeStyle = '#140802'; ctx.strokeText(str, 0, y + 4);
    const gr = ctx.createLinearGradient(0, y - size * 0.5, 0, y + size * 0.5);
    if (str === 'BLADE') { gr.addColorStop(0, '#e9fbff'); gr.addColorStop(0.5, '#8fd8ff'); gr.addColorStop(1, '#3c8fd0'); }
    else { gr.addColorStop(0, '#ffe7a0'); gr.addColorStop(0.5, '#ffad3a'); gr.addColorStop(1, '#e0561c'); }
    ctx.fillStyle = gr; ctx.fillText(str, 0, y);
  }
  // blade glint sweeping over BLADE
  const tw = ctx.measureText('BLADE').width;
  const gx = ((t * 0.5) % 1.6 - 0.3) * tw * 1.4 - tw * 0.7;
  ctx.globalCompositeOperation = 'lighter';
  ctx.globalAlpha = 0.6;
  ctx.drawImage(SPR.glowBlue.c, gx - size * 0.5, y2 - size * 0.5, size, size);
  ctx.restore();
  return size;
}
function drawMenu(t) {
  dim(0.25);
  const ty = H * 0.3;
  const size = drawTitle(W / 2, ty, t);
  // decorative fruit
  const deco = [[0, -1, -0.3], [1, 1, -0.45], [3, -1, 0.75], [4, 1, 0.65]];
  ctx.font = font(900, size);
  const titleHalf = ctx.measureText('ORCHARD').width / 2;
  const showDeco = W / 2 - titleHalf > BASE_R * 1.3 * 1.15 * 2.6 + 10;
  if (showDeco) deco.forEach(([ti, side, dy], i) => {
    const r = BASE_R * FRUITS[ti].sz * 1.15;
    const off = titleHalf + r * 1.35 + 10;
    ctx.save(); ctx.translate(W / 2 + side * off, ty + dy * size + Math.sin(t * 1.6 + i) * 8);
    ctx.rotate(Math.sin(t * 0.8 + i) * 0.4 + i);
    drawSprite(SPR.whole[ti], r); ctx.restore();
  });
  if (settingsOpen) return;
  const bw = BW(), bh = BH(), bx = W / 2 - bw / 2;
  let by = Math.max(ty + size * 1.6, H * 0.52);
  button(bx, by, bw, bh, 'PLAY', startGame, { primary: true });
  let ny = by + bh + 16;
  button(bx, ny, bw, bh * 0.85, 'SETTINGS', () => { settingsOpen = true; });
  ny += bh * 0.85 + 12;
  for (const x of extras('menu')) { button(bx, ny, bw, bh * 0.75, x.label, x.act); ny += bh * 0.75 + 12; }
  text(`BEST  ${best}`, W / 2, ny + 26, clamp(24 * U, 17, 28), '#ffd27a', { weight: 700 });
  const status = input.menuStatus ? input.menuStatus() : '';
  if (status) text(status, W / 2, ny + 62, clamp(16 * U, 12, 18), '#8fd8ff', { weight: 700, stroke: false });
  const hints = input.menuHints ? input.menuHints() : ['Hold the button and swing to slice', 'Bombs cost a life', '3+ fruit in one swing = combo'];
  const hs = clamp(17 * U, 12, 18);
  ctx.font = font(600, hs);
  const one = hints.join('  ·  ');
  const lines = ctx.measureText(one).width < W - 200 ? [one] : hints;
  const hy = H - clamp(52 * U, 40, 60) - 30 - (lines.length - 1) * hs * 1.5;
  lines.forEach((l, i) => text(l, W / 2, hy + i * hs * 1.5, hs, 'rgba(255,230,200,0.6)', { weight: 600, stroke: false }));
}
const extras = screen => (input.extraButtons && input.extraButtons(screen)) || [];
function drawPause() {
  dim(0.55);
  if (settingsOpen) return;
  const ex = extras('pause');
  const s = clamp(U, 0.75, 1.1), bh = clamp(54 * U, 42, 60), n = 3 + ex.length;
  const pw = clamp(420 * U, 300, 460), ph = 150 * s + n * (bh + 12) + 18 * s;
  const px = W / 2 - pw / 2, py = Math.max(10, H / 2 - ph / 2);
  panel(px, py, pw, ph);
  text('PAUSED', W / 2, py + 56 * s, clamp(48 * U, 32, 54), '#ffd27a', { weight: 900 });
  const hint = input.pauseHint ? input.pauseHint() : 'Click anywhere to resume';
  text(hint, W / 2, py + 106 * s, clamp(17 * U, 13, 19), 'rgba(255,230,200,0.75)', { weight: 600, stroke: false });
  const bw = pw * 0.72, bx = W / 2 - bw / 2;
  let by = py + 142 * s;
  button(bx, by, bw, bh, 'RESUME', resumeGame, { primary: true }); by += bh + 12;
  button(bx, by, bw, bh, 'SETTINGS', () => { settingsOpen = true; }); by += bh + 12;
  button(bx, by, bw, bh, 'QUIT TO MENU', toMenu); by += bh + 12;
  for (const x of ex) { button(bx, by, bw, bh, x.label, x.act); by += bh + 12; }
}
function drawOver() {
  dim(clamp(overT * 0.8, 0, 0.6));
  if (overT < 0.35) return;
  const a = clamp((overT - 0.35) * 4, 0, 1);
  ctx.globalAlpha = a;
  const ex = extras('over');
  const bh = clamp(56 * U, 44, 62);
  const pw = clamp(460 * U, 310, 500), ph0 = clamp(440 * U, 360, 480), ph = ph0 + ex.length * (bh * 0.85 + 12);
  const px = W / 2 - pw / 2, py = Math.max(10, H / 2 - ph / 2) + (1 - a) * 30;
  panel(px, py, pw, ph);
  text('GAME OVER', W / 2, py + ph0 * 0.12, clamp(50 * U, 32, 56), '#ff6a4a', { weight: 900, alpha: a });
  text(String(score), W / 2, py + ph0 * 0.3, clamp(84 * U, 54, 92), '#fff4e4', { weight: 900, alpha: a });
  text('SCORE', W / 2, py + ph0 * 0.41, clamp(15 * U, 12, 17), 'rgba(255,230,200,0.6)', { weight: 700, stroke: false, alpha: a });
  if (newBest) {
    const pulse = 1 + Math.sin(overT * 6) * 0.05;
    text('NEW BEST!', W / 2, py + ph0 * 0.49, clamp(24 * U, 18, 28) * pulse, '#ffd54a', { weight: 900, alpha: a });
  } else text(`BEST  ${best}`, W / 2, py + ph0 * 0.49, clamp(22 * U, 16, 26), '#ffd27a', { weight: 800, alpha: a });
  text(`Fruit sliced ${sliced}   ·   Best combo ${bestCombo || '–'}`, W / 2, py + ph0 * 0.57, clamp(15 * U, 12, 17), 'rgba(255,230,200,0.7)', { weight: 600, stroke: false, alpha: a });
  ctx.globalAlpha = 1;
  const ready = overT > 1.0;
  const bw = pw * 0.7, bx = W / 2 - bw / 2;
  let by = py + ph0 * 0.65;
  button(bx, by, bw, bh, 'RESTART', startGame, { primary: true, enabled: ready, progress: clamp(overT, 0, 1) }); by += bh + 12;
  button(bx, by, bw, bh * 0.85, 'MENU', toMenu, { enabled: ready }); by += bh * 0.85 + 12;
  for (const x of ex) { button(bx, by, bw, bh * 0.85, x.label, x.act, { enabled: ready }); by += bh * 0.85 + 12; }
}
// A labelled slider with − / + buttons. `frac` is 0..1; onSet(frac) and onStep(±1) change the value.
function slider(sx, sy, sw, o) {
  const fs = clamp(18 * U, 14, 20);
  text(o.label, sx, sy - 34, fs, '#fff4e4', { align: 'left', weight: 700, stroke: false });
  text(o.value, sx + sw, sy - 34, fs, '#8fd8ff', { align: 'right', weight: 800, stroke: false });
  const tx = sx + 40, tw = sw - 80, f = clamp(o.frac, 0, 1);
  rr(tx, sy - 4, tw, 8, 4); ctx.fillStyle = 'rgba(255,255,255,0.15)'; ctx.fill();
  rr(tx, sy - 4, tw * f, 8, 4); ctx.fillStyle = '#5ab8f0'; ctx.fill();
  const kx = tx + tw * f, hovK = Math.hypot(cx - kx, cy - sy) < 22 || (dragging && dragging.key === o.key);
  ctx.beginPath(); ctx.arc(kx, sy, hovK ? 14 : 12, 0, TAU); ctx.fillStyle = '#fff4e4'; ctx.fill();
  ctx.lineWidth = 3; ctx.strokeStyle = '#3c8fd0'; ctx.stroke();
  const setFrom = x => o.onSet(clamp((x - tx) / tw, 0, 1));
  const save = o.onSave || saveSettings;
  ui.push({ x: tx - 16, y: sy - 24, w: tw + 32, h: 48, silent: true, act: x => { dragging = { key: o.key, set: setFrom, save }; setFrom(x); } });
  button(sx, sy - 16, 30, 32, '−', () => { o.onStep(-1); save(); }, { size: 22 });
  button(sx + sw - 30, sy - 16, 30, 32, '+', () => { o.onStep(1); save(); }, { size: 22 });
}
function drawSettings() {
  ui = [];
  dim(0.35);
  const pw = clamp(520 * U, 320, 560), pad = pw * 0.1, sw = pw - pad * 2;
  const secH = input.settingsHeight ? input.settingsHeight(api, sw) : 0;
  const titleH = clamp(96 * U, 76, 104), bh = clamp(52 * U, 42, 56);
  const ph = titleH + secH + bh * 2 + 14 + 34;
  const px = W / 2 - pw / 2, py = Math.max(10, H / 2 - ph / 2), sx = px + pad;
  panel(px, py, pw, ph);
  text('SETTINGS', W / 2, py + titleH * 0.5, clamp(38 * U, 28, 42), '#ffd27a', { weight: 900 });
  if (input.drawSettings) input.drawSettings(api, sx, py + titleH, sw);
  const by = py + titleH + secH;
  button(sx, by, sw, bh, `SOUND: ${settings.sound ? 'ON' : 'OFF'}`, () => { settings.sound = !settings.sound; applySound(); saveSettings(); });
  button(sx, by + bh + 14, sw, bh, 'BACK', () => { settingsOpen = false; saveSettings(); }, { primary: true });
}

function heartPath(x, y, s) {
  ctx.beginPath();
  ctx.moveTo(x, y + s * 0.3);
  ctx.bezierCurveTo(x - s * 0.05, y - s * 0.15, x - s * 0.6, y - s * 0.15, x - s * 0.6, y + s * 0.2);
  ctx.bezierCurveTo(x - s * 0.6, y + s * 0.55, x - s * 0.15, y + s * 0.75, x, y + s * 0.95);
  ctx.bezierCurveTo(x + s * 0.15, y + s * 0.75, x + s * 0.6, y + s * 0.55, x + s * 0.6, y + s * 0.2);
  ctx.bezierCurveTo(x + s * 0.6, y - s * 0.15, x + s * 0.05, y - s * 0.15, x, y + s * 0.3);
}
function drawHUD() {
  const sz = clamp(54 * U, 34, 64) * (1 + scorePulse * 0.15);
  text(String(score), 26, 22 + sz * 0.5, sz, '#fff4e4', { align: 'left', weight: 900 });
  text(`BEST ${Math.max(best, score)}`, 28, 22 + clamp(54 * U, 34, 64) + 14, clamp(17 * U, 13, 19), '#ffd27a', { align: 'left', weight: 800 });
  const hs = clamp(36 * U, 26, 42);
  for (let i = 0; i < 3; i++) {
    const x = W - 30 - hs * 0.6 - i * hs * 1.35, y = 24;
    const alive = i < lives;
    let s = hs;
    if (i === heartHit && heartT > 0) s *= 1 + heartT * 0.5;
    heartPath(x, y + (hs - s) * 0.4, s);
    if (alive) {
      const gr = ctx.createLinearGradient(0, y, 0, y + s); gr.addColorStop(0, '#ff7a6a'); gr.addColorStop(1, '#c8142a');
      ctx.fillStyle = gr; ctx.fill(); ctx.lineWidth = 2.5; ctx.strokeStyle = '#3a0808'; ctx.stroke();
    } else {
      ctx.fillStyle = 'rgba(20,8,4,0.6)'; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(255,120,100,0.4)'; ctx.stroke();
    }
  }
}

// ---------------------------------------------------------------- world rendering
function drawWorld(t) {
  // stains
  for (const s of stains) {
    ctx.globalAlpha = 0.42 * Math.min(1, s.life * 2);
    ctx.fillStyle = s.col;
    for (const b of s.blobs) { ctx.beginPath(); ctx.arc(s.x + b.dx, s.y + b.dy, b.r, 0, TAU); ctx.fill(); }
  }
  ctx.globalAlpha = 1;
  // bomb glows (additive)
  ctx.globalCompositeOperation = 'lighter';
  for (const o of objs) {
    if (!o.bomb || o.dead) continue;
    const pulse = 0.55 + 0.35 * Math.sin(t * 12 + o.seed);
    ctx.globalAlpha = pulse;
    const gs = o.r * 3.2; ctx.drawImage(SPR.bombGlow.c, o.x - gs / 2, o.y - gs / 2, gs, gs);
  }
  ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
  // halves
  for (const h of halves) {
    ctx.save(); ctx.translate(h.x, h.y); ctx.rotate(h.rot);
    const R = h.r;
    ctx.save(); ctx.beginPath();
    if (h.side > 0) ctx.rect(-R * 1.7, 0, R * 3.4, R * 1.7); else ctx.rect(-R * 1.7, -R * 1.7, R * 3.4, R * 1.7);
    ctx.clip(); ctx.rotate(h.skinRot); drawSprite(SPR.whole[h.type], R); ctx.restore();
    ctx.scale(1, 0.42); drawSprite(SPR.cut[h.type], R);
    ctx.restore();
  }
  // whole fruit & bombs
  for (const o of objs) {
    if (o.dead) continue;
    ctx.save(); ctx.translate(o.x, o.y); ctx.rotate(o.rot);
    drawSprite(o.bomb ? SPR.bomb : SPR.whole[o.type], o.r);
    ctx.restore();
    if (o.bomb) {
      const c = Math.cos(o.rot), s = Math.sin(o.rot), lx = o.r * 0.45, ly = -o.r * 1.45;
      const fx = o.x + lx * c - ly * s, fy = o.y + lx * s + ly * c;
      ctx.globalCompositeOperation = 'lighter';
      const gs = o.r * (0.9 + Math.random() * 0.5);
      ctx.drawImage(SPR.glowWarm.c, fx - gs / 2, fy - gs / 2, gs, gs);
      ctx.globalCompositeOperation = 'source-over';
    }
  }
}
function drawParticles() {
  // normal: juice drops + smoke
  for (const p of parts) {
    if (p.k === 0) {
      ctx.globalAlpha = Math.min(1, (p.life / p.max) * 1.6);
      ctx.fillStyle = p.col; ctx.beginPath(); ctx.arc(p.x, p.y, p.sz * (0.5 + 0.5 * p.life / p.max), 0, TAU); ctx.fill();
    } else if (p.k === 2) {
      ctx.globalAlpha = 0.5 * (p.life / p.max);
      ctx.fillStyle = p.col; ctx.beginPath(); ctx.arc(p.x, p.y, p.sz, 0, TAU); ctx.fill();
    }
  }
  ctx.globalCompositeOperation = 'lighter'; ctx.lineCap = 'round';
  for (const p of parts) {
    const a = p.life / p.max;
    if (p.k === 1) {
      ctx.globalAlpha = a; ctx.strokeStyle = `rgb(${p.col})`; ctx.lineWidth = p.sz;
      ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x - p.vx * 0.025, p.y - p.vy * 0.025); ctx.stroke();
    } else if (p.k === 3) {
      const r = p.sz * (1 - a) + 4;
      ctx.globalAlpha = a * 0.8; ctx.strokeStyle = `rgb(${p.col})`; ctx.lineWidth = 10 * a + 1;
      ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, TAU); ctx.stroke();
      ctx.globalAlpha = a * a * 0.9; const gs = r * 1.2; ctx.drawImage(SPR.glowWarm.c, p.x - gs / 2, p.y - gs / 2, gs, gs);
    }
  }
  ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
}
function drawPopups() {
  for (const p of popups) {
    const t = 1 - p.life / p.max;
    const sc = t < 0.12 ? 0.5 + (t / 0.12) * 0.75 : 1.25 - Math.min(0.25, (t - 0.12) * 1.5);
    const a = p.life < 0.4 ? p.life / 0.4 : 1;
    ctx.font = font(900, p.size * sc);
    const hw = Math.min(W / 2, ctx.measureText(p.text).width / 2 + 16);
    const x = clamp(p.x, hw, W - hw), y = clamp(p.y, 90, H - 60);
    text(p.text, x, y, p.size * sc, p.col, { weight: 900, alpha: a });
    if (p.sub) text(p.sub, x, y + p.size * 0.75, p.size * 0.36, '#fff4e4', { weight: 800, alpha: a });
  }
}
function drawTrail(t) {
  while (trail.length && t - trail[0].t > TRAIL_LIFE) trail.shift();
  const n = trail.length;
  if (n < 2) return;
  const L = [], R = [], ws = [];
  for (let i = 0; i < n; i++) {
    const a = trail[Math.max(0, i - 1)], b = trail[Math.min(n - 1, i + 1)];
    let dx = b.x - a.x, dy = b.y - a.y; const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l;
    const age = clamp(1 - (t - trail[i].t) / TRAIL_LIFE, 0, 1);
    const pos = i / (n - 1);
    ws.push(Math.pow(pos, 0.8) * (0.35 + 0.65 * age));
    L.push([trail[i].x - dy, trail[i].y + dx]); R.push([trail[i].x + dy, trail[i].y - dx]);
  }
  const head = trail[n - 1];
  ctx.save(); ctx.globalCompositeOperation = 'lighter';
  const passes = [[30 * U + 8, 'rgba(40,140,255,0.22)'], [14 * U + 4, 'rgba(120,210,255,0.5)'], [5 * U + 2, 'rgba(255,255,255,0.95)']];
  for (const [w, col] of passes) {
    ctx.beginPath();
    for (let i = 0; i < n; i++) { const p = trail[i], k = ws[i] * w * 0.5, nx = L[i][0] - p.x, ny = L[i][1] - p.y; i ? ctx.lineTo(p.x + nx * k, p.y + ny * k) : ctx.moveTo(p.x + nx * k, p.y + ny * k); }
    for (let i = n - 1; i >= 0; i--) { const p = trail[i], k = ws[i] * w * 0.5, nx = R[i][0] - p.x, ny = R[i][1] - p.y; ctx.lineTo(p.x + nx * k, p.y + ny * k); }
    ctx.closePath(); ctx.fillStyle = col; ctx.fill();
    ctx.beginPath(); ctx.arc(head.x, head.y, ws[n - 1] * w * 0.5, 0, TAU); ctx.fill();
  }
  ctx.globalAlpha = 0.8; const gs = 60 * U + 30; ctx.drawImage(SPR.glowBlue.c, head.x - gs / 2, head.y - gs / 2, gs, gs);
  ctx.restore();
}
function drawCursor() {
  const r = clamp(10 * U, 7, 13);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.globalAlpha = mouseDown ? 0.9 : 0.5;
  const gs = r * (mouseDown ? 6 : 4); ctx.drawImage(SPR.glowBlue.c, cx - gs / 2, cy - gs / 2, gs, gs);
  ctx.restore();
  ctx.beginPath(); ctx.arc(cx, cy, r + 1.5, 0, TAU); ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(0,0,0,0.5)'; ctx.stroke();
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, TAU); ctx.lineWidth = 2; ctx.strokeStyle = mouseDown ? '#ffffff' : 'rgba(200,235,255,0.9)'; ctx.stroke();
  ctx.beginPath(); ctx.arc(cx, cy, mouseDown ? r * 0.45 : 2.2, 0, TAU); ctx.fillStyle = '#ffffff'; ctx.fill();
}

// ---------------------------------------------------------------- update
function update(dt, t) {
  shake *= Math.exp(-dt * 7); if (shake < 0.2) shake = 0;
  flash = Math.max(0, flash - dt * 2.2);
  scorePulse = Math.max(0, scorePulse - dt * 4);
  heartT = Math.max(0, heartT - dt * 2);
  menuT += dt;
  if (state === 'over') overT += dt;
  if (state === 'paused' || state === 'menu') {
    if (state === 'menu') updateParticles(dt);
    return;
  }
  timeScale = Math.min(1, timeScale + dt * 2.2);
  const w = dt * timeScale;
  if (state === 'playing') {
    elapsed += w;
    nextWave -= w;
    if (nextWave <= 0) scheduleWave();
    for (let i = queue.length - 1; i >= 0; i--) { queue[i].t -= w; if (queue[i].t <= 0) { launch(queue[i].bomb); queue.splice(i, 1); } }
    if (swing.count > 0 && (!mouseDown || t - swing.last > 0.6)) endSwing();
  }
  const g = grav();
  for (let i = objs.length - 1; i >= 0; i--) {
    const o = objs[i];
    o.vy += g * w; o.x += o.vx * w; o.y += o.vy * w; o.rot += o.vr * w;
    if (o.bomb && !o.dead && Math.random() < 0.6) {
      const c = Math.cos(o.rot), s = Math.sin(o.rot), lx = o.r * 0.45, ly = -o.r * 1.45;
      const life = rand(0.15, 0.35);
      addPart({ k: 1, x: o.x + lx * c - ly * s, y: o.y + lx * s + ly * c, vx: rand(-120, 120) * U + o.vx, vy: rand(-160, 40) * U + o.vy, g: g * 0.4, life, max: life, sz: 1.5 + U, col: Math.random() < 0.5 ? '255,230,140' : '255,150,60' });
    }
    if (o.dead || (o.vy > 0 && o.y - o.r * 1.6 > H)) objs.splice(i, 1);
  }
  for (let i = halves.length - 1; i >= 0; i--) {
    const h = halves[i];
    h.vy += g * w; h.x += h.vx * w; h.y += h.vy * w; h.rot += h.vr * w;
    if (h.y - h.r * 1.6 > H && h.vy > 0) halves.splice(i, 1);
  }
  for (let i = popups.length - 1; i >= 0; i--) { const p = popups[i]; p.life -= dt; p.y -= 26 * U * dt; if (p.life <= 0) popups.splice(i, 1); }
  for (let i = stains.length - 1; i >= 0; i--) { stains[i].life -= dt / 4; if (stains[i].life <= 0) stains.splice(i, 1); }
  updateParticles(w);
}
function updateParticles(dt) {
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i];
    p.life -= dt;
    if (p.life <= 0) { parts[i] = parts[parts.length - 1]; parts.pop(); continue; }
    p.vy += p.g * dt; p.x += p.vx * dt; p.y += p.vy * dt;
    if (p.k === 2) { p.sz += 40 * U * dt; p.vx *= 0.97; p.vy *= 0.97; }
    else if (p.k === 1) { p.vx *= 0.985; p.vy *= 0.985; }
  }
}

// ---------------------------------------------------------------- frame
function render(t) {
  ui = [];
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = '#120a05'; ctx.fillRect(0, 0, W, H);
  ctx.save();
  if (shake > 0) ctx.translate(rand(-1, 1) * shake, rand(-1, 1) * shake);
  ctx.drawImage(bg, -4, -4, W + 8, H + 8);
  drawWorld(t);
  drawParticles();
  drawPopups();
  ctx.restore();
  if (flash > 0) {
    ctx.globalAlpha = Math.min(1, flash) * 0.55; ctx.fillStyle = '#ff4a1a'; ctx.fillRect(0, 0, W, H);
    if (flash > 0.8) { ctx.globalAlpha = (flash - 0.8) * 4; ctx.fillStyle = '#fff6e0'; ctx.fillRect(0, 0, W, H); }
    ctx.globalAlpha = 1;
  }
  if (modal()) { dim(0.45); if (state !== 'menu') drawHUD(); }
  else {
    if (state !== 'menu') drawHUD();
    if (state === 'menu') drawMenu(t);
    else if (state === 'paused') drawPause();
    else if (state === 'over') drawOver();
    if (settingsOpen) drawSettings();
    if (state !== 'playing') fsButton();
  }
  if (!modal()) { drawTrail(t); drawCursor(); }
  if (input.drawOverlay) input.drawOverlay(api, t);
}

// ---------------------------------------------------------------- adapter API
const api = {
  get W() { return W; }, get H() { return H; }, get U() { return U; },
  get state() { return state; }, get settingsOpen() { return settingsOpen; }, get overT() { return overT; },
  get cursor() { return { x: cx, y: cy }; },
  get buttonDown() { return mouseDown; },
  get bladeActive() { return blade && mouseDown; },
  get ctx() { return ctx; },
  settings, saveSettings,
  moveTo: moveCursor,
  moveBy: (dx, dy) => moveCursor(cx + dx, cy + dy),
  setCursor, recenter: () => setCursor(W / 2, H / 2),
  press: pressButton, release: releaseButton,
  // Click a canvas button at a point without moving the cursor (mouse fallback).
  clickAt(x, y) { initAudio(); const b = hitUI(x, y); if (b) { b.act(x); if (!b.silent) sfx.click(); } return !!b; },
  dragTo(x) { if (dragging) dragging.set(clamp(x, 0, W)); },
  endDrag,
  confirm: confirmAction, togglePause, pause: pauseGame, resume: resumeGame, startGame, toMenu,
  openSettings() { settingsOpen = true; },
  initAudio, sfx, toggleFullscreen,
  text, button, slider, panel, rr, font, clamp, dim,
};

let lastT = performance.now();
function frame(ms) {
  const rawDt = Math.max(0, (ms - lastT) / 1000);
  const dt = Math.min(1 / 30, rawDt);
  lastT = ms;
  const t = nowS();
  if (input.update) input.update(dt, t, rawDt);
  update(dt, t);
  render(t);
  requestAnimationFrame(frame);
}

resize();
if (input.init) input.init(api);
requestAnimationFrame(frame);

// small hook for automated testing / debugging
window.__ob = { get state() { return state; }, get score() { return score; }, get lives() { return lives; }, get objs() { return objs; }, get halves() { return halves; }, get popups() { return popups; }, launch, startGame, get cursor() { return [cx, cy]; }, get blade() { return blade && mouseDown; } };
return api;
} };
