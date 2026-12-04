/* =========================================================
   audio.js — sons synthétisés en WebAudio (libres de droits)
   ========================================================= */
"use strict";

class SoundFX {
  constructor() {
    this.ctx = null;
    this.enabled = true;
    this.ambient = null;
  }

  ensure() {
    if (!this.enabled) return false;
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      this.ctx = new AC();
    }
    if (this.ctx.state === "suspended") this.ctx.resume();
    return true;
  }

  tone(freq, dur, type = "sine", vol = 0.15, slideTo = null, delay = 0) {
    if (!this.ensure()) return;
    const t0 = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t0 + dur);
    g.gain.setValueAtTime(vol, t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g).connect(this.ctx.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.05);
  }

  noise(dur = 0.3, vol = 0.25, cutoff = 900, delay = 0) {
    if (!this.ensure()) return;
    const t0 = this.ctx.currentTime + delay;
    const len = Math.floor(this.ctx.sampleRate * dur);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const flt = this.ctx.createBiquadFilter();
    flt.type = "lowpass";
    flt.frequency.value = cutoff;
    const g = this.ctx.createGain();
    g.gain.value = vol;
    src.connect(flt).connect(g).connect(this.ctx.destination);
    src.start(t0);
  }

  laser(deep)  { this.tone(deep ? 260 : 880, 0.12, "sawtooth", 0.10, deep ? 90 : 180); }
  door()       { this.tone(660, 0.09, "sine", 0.14); this.tone(990, 0.14, "sine", 0.12, null, 0.07); }
  boom()       { this.noise(0.35, 0.30, 700); this.tone(90, 0.3, "sine", 0.25, 40); }
  bounce()     { this.tone(190, 0.08, "square", 0.10, 120); }
  hurt()       { this.tone(150, 0.22, "square", 0.16, 65); }
  block()      { this.tone(1250, 0.07, "sine", 0.12, 900); }
  tick()       { this.tone(1100, 0.045, "square", 0.06); }
  teleport()   { this.tone(300, 0.25, "sine", 0.14, 1400); this.tone(1400, 0.2, "sine", 0.10, 300, 0.05); }

  combo() {
    [523, 659, 784, 1046].forEach((f, i) => this.tone(f, 0.14, "triangle", 0.14, null, i * 0.07));
  }
  win() {
    [392, 523, 659, 784, 1046].forEach((f, i) => this.tone(f, 0.25, "triangle", 0.15, null, i * 0.12));
  }
  lose() {
    [420, 340, 260, 180].forEach((f, i) => this.tone(f, 0.3, "sawtooth", 0.12, null, i * 0.16));
  }

  startAmbient() {
    if (!this.ensure() || this.ambient) return;
    const g = this.ctx.createGain();
    g.gain.value = 0.035;
    const o1 = this.ctx.createOscillator();
    const o2 = this.ctx.createOscillator();
    o1.type = "sine"; o2.type = "sine";
    o1.frequency.value = 55; o2.frequency.value = 55.6;
    const lfo = this.ctx.createOscillator();
    const lfoGain = this.ctx.createGain();
    lfo.frequency.value = 0.12;
    lfoGain.gain.value = 0.02;
    lfo.connect(lfoGain).connect(g.gain);
    o1.connect(g); o2.connect(g);
    g.connect(this.ctx.destination);
    o1.start(); o2.start(); lfo.start();
    this.ambient = { nodes: [o1, o2, lfo], gain: g };
  }

  stopAmbient() {
    if (!this.ambient) return;
    try {
      this.ambient.gain.gain.value = 0;
      this.ambient.nodes.forEach(n => n.stop());
    } catch (e) { /* déjà arrêté */ }
    this.ambient = null;
  }
}
