"use strict";
// Orchard Blade: WebHID gyro controllers (Chrome only).
//
// One shared interface for every controller:
//   const pad = await OrchardHID.connect('dualsense');   // opens Chrome's device chooser
//   pad.onSample = (gyro, accel, dt) => { ... }          // gyro in deg/s, accel in g, dt in s
//   pad.buttons  -> { slice, recenter, confirm, pause }  // current state (booleans)
//   pad.takePress('confirm')                              // true once per press
//   pad.rumble(strength, ms); pad.setLight(r, g, b); await pad.close()
//
// Gyro and accel use one axis convention for all controllers (the same one SDL uses):
//   x = right, y = up (out of the face), z = back toward the player.
//   gyro[0] = pitch (+ = nose up), gyro[1] = yaw (+ = turning left), gyro[2] = roll.
//
// Report formats follow the public reverse-engineering work in dekuNukem's
// Nintendo_Switch_Reverse_Engineering, tomayac/joy-con-webhid, nsfm/dualsense-ts,
// TheBITLINK/WebHID-DS4 and the Linux hid-playstation / hid-sony drivers.
(() => {
const sleep = ms => new Promise(r => setTimeout(r, ms));
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

const KINDS = {
  switchpro: {
    id: 'switchpro', name: 'Switch Pro Controller',
    filters: [{ vendorId: 0x057e, productId: 0x2009 }],
    labels: { slice: 'ZR', recenter: 'Y', confirm: 'A', pause: '+' },
  },
  dualsense: {
    id: 'dualsense', name: 'DualSense',
    filters: [{ vendorId: 0x054c, productId: 0x0ce6 }, { vendorId: 0x054c, productId: 0x0df2 }],
    labels: { slice: 'R2', recenter: '□', confirm: '✕', pause: 'Options' },
  },
  ds4: {
    id: 'ds4', name: 'DualShock 4',
    filters: [{ vendorId: 0x054c, productId: 0x05c4 }, { vendorId: 0x054c, productId: 0x09cc }],
    labels: { slice: 'R2', recenter: '□', confirm: '✕', pause: 'Options' },
  },
};

// CRC-32 (zlib polynomial). PlayStation Bluetooth output reports end with
// crc32(0xA2, reportId, data...).
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
// Fills the last 4 bytes of a Bluetooth output report (data excludes the report id).
function signBtReport(reportId, data) {
  const buf = new Uint8Array(data.length - 2);
  buf[0] = 0xa2; buf[1] = reportId;
  buf.set(data.subarray(0, data.length - 4), 2);
  const crc = crc32(buf);
  data[data.length - 4] = crc & 0xff; data[data.length - 3] = (crc >>> 8) & 0xff;
  data[data.length - 2] = (crc >>> 16) & 0xff; data[data.length - 1] = (crc >>> 24) & 0xff;
}

function outputReportIds(device) {
  const ids = new Set();
  for (const c of device.collections || []) for (const r of c.outputReports || []) ids.add(r.reportId);
  return ids;
}

// ---------------------------------------------------------------- shared base
class Pad {
  constructor(device, kind) {
    this.device = device;
    this.kind = kind;
    this.name = kind.name;
    this.labels = kind.labels;
    this.buttons = { slice: false, recenter: false, confirm: false, pause: false };
    this.presses = { slice: 0, recenter: 0, confirm: 0, pause: 0 };
    this.onSample = null;
    this.onDisconnect = null;
    this.hasMotion = false;
    this.lastT = 0;
    this.writeChain = Promise.resolve();
    this._onReport = e => this.handleReport(e.reportId, e.data);
    this._onGone = e => { if (e.device === this.device) { this.detach(); if (this.onDisconnect) this.onDisconnect(); } };
  }
  async open() {
    if (!this.device.opened) await this.device.open();
    this.device.addEventListener('inputreport', this._onReport);
    navigator.hid.addEventListener('disconnect', this._onGone);
    await this.init();
  }
  detach() {
    this.device.removeEventListener('inputreport', this._onReport);
    navigator.hid.removeEventListener('disconnect', this._onGone);
  }
  async close() {
    clearTimeout(this.rumbleTimer);
    try { await this.stopOutputs(); } catch (e) {}
    this.detach();
    try { await this.device.close(); } catch (e) {}
  }
  setButtons(b) {
    for (const k in this.buttons) {
      if (b[k] && !this.buttons[k]) this.presses[k]++;
      this.buttons[k] = !!b[k];
    }
  }
  takePress(k) { if (this.presses[k] > 0) { this.presses[k] = 0; return true; } return false; }
  // Seconds since the previous report (the time the gyro samples in it cover).
  tick() {
    const now = performance.now();
    const dt = this.lastT ? clamp((now - this.lastT) / 1000, 0, 0.05) : 0;
    this.lastT = now;
    return dt;
  }
  emit(gyro, accel, dt) { this.hasMotion = true; if (this.onSample) this.onSample(gyro, accel, dt); }
  // Serialize writes so reports never overlap.
  write(reportId, data) {
    this.writeChain = this.writeChain.then(() => this.device.sendReport(reportId, data)).catch(() => {});
    return this.writeChain;
  }
  rumble(strength, ms) {
    this.setRumble(clamp(strength, 0, 1));
    clearTimeout(this.rumbleTimer);
    this.rumbleTimer = setTimeout(() => this.setRumble(0), ms);
  }
  setLight() {}
  async stopOutputs() { this.setRumble(0); await this.writeChain; }
  // Wait until motion reports arrive, so we know the controller is in the right mode.
  async waitForMotion(ms) {
    const end = performance.now() + ms;
    while (!this.hasMotion && performance.now() < end) await sleep(40);
    return this.hasMotion;
  }
}

// ---------------------------------------------------------------- Switch Pro Controller
// Subcommands go out in report 0x01: [counter, 8 bytes rumble, subcommand, args...].
// 0x40 0x01 turns the IMU on, 0x03 0x30 switches to the full 0x30 report with
// three IMU samples per report. Over USB the controller first needs the 0x80
// handshake; over Bluetooth those writes are simply refused and ignored.
const SWITCH_GYRO_DPS = 0.07;          // deg/s per LSB at the default +/-2000 deg/s range
const SWITCH_ACCEL_G = 1 / 4096;       // g per LSB at the default +/-8 g range
const RUMBLE_OFF = [0x00, 0x01, 0x40, 0x40, 0x00, 0x01, 0x40, 0x40];

class SwitchPro extends Pad {
  async init() {
    this.counter = 0;
    this.acks = new Map();
    for (const cmd of [0x02, 0x03, 0x02, 0x04]) {          // USB: handshake, 3 Mbit, handshake, HID-only
      try { await this.device.sendReport(0x80, new Uint8Array([cmd])); } catch (e) {}
      await sleep(30);
    }
    await this.subcommand(0x40, [0x01]);                    // enable IMU
    await this.subcommand(0x48, [0x01]);                    // enable vibration
    await this.subcommand(0x03, [0x30]);                    // full input report mode
    await this.subcommand(0x30, [0x01]);                    // player light 1
    if (!(await this.waitForMotion(1500))) {
      await this.subcommand(0x40, [0x01]);
      await this.subcommand(0x03, [0x30]);
      if (!(await this.waitForMotion(1500))) throw new Error('The controller did not send motion data. Unplug it or turn it off, then try again.');
    }
  }
  nextCounter() { this.counter = (this.counter + 1) & 0x0f; return this.counter; }
  async subcommand(id, args) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const data = new Uint8Array(10 + args.length);
      data[0] = this.nextCounter();
      data.set(RUMBLE_OFF, 1);
      data[9] = id;
      data.set(args, 10);
      const acked = new Promise(res => { this.acks.set(id, res); setTimeout(() => res(false), 300); });
      try { await this.device.sendReport(0x01, data); } catch (e) { return false; }
      if (await acked) return true;
    }
    return false;
  }
  handleReport(id, dv) {
    if (id === 0x21 && dv.byteLength > 14) {               // subcommand reply: ack at 12, subcommand id at 13
      const res = this.acks.get(dv.getUint8(13));
      if (res) { this.acks.delete(dv.getUint8(13)); res(true); }
    }
    if ((id !== 0x30 && id !== 0x21) || dv.byteLength < 48) return;
    const r = dv.getUint8(2), sh = dv.getUint8(3);
    this.setButtons({ slice: r & 0x80, recenter: r & 0x01, confirm: r & 0x08, pause: sh & 0x02 });
    if (id !== 0x30) return;
    // Three samples, 5 ms apart: average them over the time since the last report.
    const gyro = [0, 0, 0], acc = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
      const o = 12 + i * 12;
      const ax = dv.getInt16(o, true), ay = dv.getInt16(o + 2, true), az = dv.getInt16(o + 4, true);
      const gx = dv.getInt16(o + 6, true), gy = dv.getInt16(o + 8, true), gz = dv.getInt16(o + 10, true);
      // Switch axes: x = forward, y = left, z = up. Convert to x right, y up, z back.
      gyro[0] += -gy; gyro[1] += gz; gyro[2] += -gx;
      acc[0] += -ay; acc[1] += az; acc[2] += -ax;
    }
    for (let k = 0; k < 3; k++) { gyro[k] *= SWITCH_GYRO_DPS / 3; acc[k] *= SWITCH_ACCEL_G / 3; }
    this.emit(gyro, acc, this.tick());
  }
  // Rumble encoding from the Joy-Con reverse-engineering notes (JoyconLib).
  static encodeRumble(lowHz, highHz, amp) {
    if (amp <= 0) return RUMBLE_OFF.slice(0, 4);
    let hf = (Math.round(32 * Math.log2(clamp(highHz, 82, 1252) * 0.1)) - 0x60) * 4;
    let lf = Math.round(32 * Math.log2(clamp(lowHz, 41, 626) * 0.1)) - 0x40;
    let ampHigh;
    if (amp < 0.117) ampHigh = (Math.log2(amp * 1000) * 32 - 0x60) / (5 - amp * amp) - 1;
    else if (amp < 0.23) ampHigh = Math.log2(amp * 1000) * 32 - 0x60 - 0x5c;
    else ampHigh = (Math.log2(amp * 1000) * 32 - 0x60) * 2 - 0xf6;
    ampHigh = Math.round(ampHigh);
    let ampLow = Math.round(ampHigh * 0.5);
    const odd = ampLow % 2 > 0;
    if (odd) ampLow--;
    ampLow = (ampLow >> 1) + 0x40;
    if (odd) ampLow |= 0x8000;
    return [hf & 0xff, (ampHigh + ((hf >>> 8) & 0xff)) & 0xff, (lf + ((ampLow >>> 8) & 0xff)) & 0xff, ampLow & 0xff];
  }
  setRumble(s) {
    const side = SwitchPro.encodeRumble(160, 320, s * 0.9);
    const data = new Uint8Array(9);
    data[0] = this.nextCounter();
    data.set(side, 1); data.set(side, 5);
    this.write(0x10, data);
  }
}

// ---------------------------------------------------------------- PlayStation shared
// Gyro scale from the factory calibration feature report:
//   deg/s = raw * (speedPlus + speedMinus) / (axisPlus - axisMinus)
// Offsets below count the report id as byte 0. `interleaved` = plus/minus pairs per axis
// (DualSense, DS4 over USB); otherwise all plus values come first (DS4 over Bluetooth).
function psGyroScale(dv, reportId, interleaved) {
  if (!dv || dv.byteLength < 22) return null;
  // Chrome returns the report id as the first byte; fall back if a build doesn't.
  return psGyroScaleAt(dv, dv.getUint8(0) === reportId ? 0 : -1, interleaved) ||
         psGyroScaleAt(dv, dv.getUint8(0) === reportId ? -1 : 0, interleaved);
}
function psGyroScaleAt(dv, base, interleaved) {
  if (dv.byteLength < base + 23) return null;
  const at = o => dv.getInt16(base + o, true);
  const plus = interleaved ? [at(7), at(11), at(15)] : [at(7), at(9), at(11)];
  const minus = interleaved ? [at(9), at(13), at(17)] : [at(13), at(15), at(17)];
  const speed2x = at(19) + at(21);
  const out = [];
  for (let k = 0; k < 3; k++) {
    const den = plus[k] - minus[k];
    const s = den ? speed2x / den : 0;
    if (!(s > 0.03 && s < 0.12)) return null;            // nonsense: wrong layout or bad data
    out.push(s);
  }
  return out;
}
const PS_DEFAULT_GYRO = [1 / 16.384, 1 / 16.384, 1 / 16.384]; // +/-2000 deg/s
const PS_ACCEL_G = 1 / 8192;

class PlayStationPad extends Pad {
  constructor(device, kind) {
    super(device, kind);
    this.light = [255, 110, 20];
    this.rumbleStrong = 0; this.rumbleWeak = 0;
    this.gyroScale = PS_DEFAULT_GYRO;
  }
  readMotion(dv, o) {
    const s = this.gyroScale;
    const gyro = [dv.getInt16(o, true) * s[0], dv.getInt16(o + 2, true) * s[1], dv.getInt16(o + 4, true) * s[2]];
    const acc = [dv.getInt16(o + 6, true) * PS_ACCEL_G, dv.getInt16(o + 8, true) * PS_ACCEL_G, dv.getInt16(o + 10, true) * PS_ACCEL_G];
    this.emit(gyro, acc, this.tick());
  }
  setRumble(s) { this.rumbleStrong = Math.round(s * 255); this.rumbleWeak = Math.round(s * 180); this.sendOutput(); }
  setLight(r, g, b) { this.light = [r, g, b]; this.sendOutput(); }
}

// ---------------------------------------------------------------- DualSense
// Input: USB report 0x01 (state at byte 0), Bluetooth report 0x31 (state at byte 1).
// Reading feature report 0x05 (gyro calibration) switches Bluetooth to 0x31.
class DualSense extends PlayStationPad {
  async init() {
    if (this.device.productId === 0x0df2) this.name = 'DualSense Edge';
    this.bt = outputReportIds(this.device).has(0x31);
    this.seq = 0;
    let cal = null;
    try { cal = await this.device.receiveFeatureReport(0x05); } catch (e) {}
    this.gyroScale = psGyroScale(cal, 0x05, true) || PS_DEFAULT_GYRO;
    this.setupLight = true;                                    // fade out the blue startup light once
    this.sendOutput();
    if (!(await this.waitForMotion(1500))) {
      try { await this.device.receiveFeatureReport(0x05); } catch (e) {}
      if (!(await this.waitForMotion(1500))) throw new Error('The DualSense did not send motion data. Try reconnecting it.');
    }
  }
  handleReport(id, dv) {
    let o;
    if (id === 0x31 && dv.byteLength >= 30) { o = 1; this.bt = true; }
    else if (id === 0x01 && dv.byteLength >= 30) o = 0;
    else return;                                               // short Bluetooth report: no motion yet
    const b0 = dv.getUint8(o + 7), b1 = dv.getUint8(o + 8), r2 = dv.getUint8(o + 5);
    this.setButtons({ slice: (b1 & 0x08) || r2 > 40, recenter: b0 & 0x10, confirm: b0 & 0x20, pause: b1 & 0x20 });
    this.readMotion(dv, o + 15);
  }
  sendOutput() {
    const c = new Uint8Array(47);
    c[0] = 0x01 | 0x02;                  // compatible vibration + haptics select
    c[1] = 0x04 | 0x10;                  // lightbar + player lights
    c[2] = this.rumbleWeak; c[3] = this.rumbleStrong;
    c[38] = 0x04;                        // compatible vibration (newer firmware)
    if (this.setupLight) { c[38] |= 0x02; c[41] = 0x02; this.setupLight = false; }
    c[43] = 0x04;                        // middle player light
    c[44] = this.light[0]; c[45] = this.light[1]; c[46] = this.light[2];
    if (!this.bt) return this.write(0x02, c);
    const d = new Uint8Array(77);
    d[0] = (this.seq << 4) & 0xf0; this.seq = (this.seq + 1) & 0x0f;
    d[1] = 0x10;
    d.set(c, 2);
    signBtReport(0x31, d);
    return this.write(0x31, d);
  }
}

// ---------------------------------------------------------------- DualShock 4
// Input: USB report 0x01 (state at byte 0), Bluetooth report 0x11 (state at byte 2).
// Reading feature report 0x02 switches Bluetooth to 0x11 and holds the USB calibration;
// over Bluetooth the calibration is in feature report 0x05.
class DualShock4 extends PlayStationPad {
  async init() {
    const ids = outputReportIds(this.device);
    this.bt = ids.has(0x11) && !ids.has(0x05);
    let scale = null, cal = null;
    try { cal = await this.device.receiveFeatureReport(0x02); } catch (e) {}
    scale = psGyroScale(cal, 0x02, !this.bt) || psGyroScale(cal, 0x02, this.bt);
    if (!scale && this.bt) { try { scale = psGyroScale(await this.device.receiveFeatureReport(0x05), 0x05, false); } catch (e) {} }
    this.gyroScale = scale || PS_DEFAULT_GYRO;
    this.sendOutput();
    if (!(await this.waitForMotion(1500))) {
      try { await this.device.receiveFeatureReport(0x02); } catch (e) {}
      if (!(await this.waitForMotion(1500))) throw new Error('The DualShock 4 did not send motion data. Try reconnecting it.');
    }
  }
  handleReport(id, dv) {
    let o;
    if (id === 0x11 && dv.byteLength >= 40) { o = 2; this.bt = true; }
    else if (id === 0x01 && dv.byteLength >= 30) o = 0;
    else return;
    const b0 = dv.getUint8(o + 4), b1 = dv.getUint8(o + 5), r2 = dv.getUint8(o + 8);
    this.setButtons({ slice: (b1 & 0x08) || r2 > 40, recenter: b0 & 0x10, confirm: b0 & 0x20, pause: b1 & 0x20 });
    this.readMotion(dv, o + 12);
  }
  sendOutput() {
    if (!this.bt) {
      const d = new Uint8Array(31);
      d[0] = 0x07;                                   // rumble + light + flash
      d[3] = this.rumbleWeak; d[4] = this.rumbleStrong;
      d[5] = this.light[0]; d[6] = this.light[1]; d[7] = this.light[2];
      return this.write(0x05, d);
    }
    const d = new Uint8Array(77);
    d[0] = 0xc0;                                     // HID + CRC
    d[2] = 0x07;
    d[5] = this.rumbleWeak; d[6] = this.rumbleStrong;
    d[7] = this.light[0]; d[8] = this.light[1]; d[9] = this.light[2];
    signBtReport(0x11, d);
    return this.write(0x11, d);
  }
}

const CLASSES = { switchpro: SwitchPro, dualsense: DualSense, ds4: DualShock4 };

window.OrchardHID = {
  KINDS,
  supported: () => typeof navigator !== 'undefined' && 'hid' in navigator && window.isSecureContext,
  // Opens Chrome's device chooser for one controller type. Must run inside a click.
  // Resolves to a ready pad, or null if the chooser was cancelled.
  async connect(kindId) {
    const kind = KINDS[kindId];
    const devices = await navigator.hid.requestDevice({ filters: kind.filters });
    const device = devices && devices[0];
    if (!device) return null;
    const pad = new CLASSES[kindId](device, kind);
    try { await pad.open(); }
    catch (e) { await pad.close(); throw e; }
    return pad;
  },
  _test: { crc32, signBtReport, psGyroScale, SwitchPro, DualSense, DualShock4, KINDS },
};
})();
