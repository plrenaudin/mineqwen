// Tiny synthesized sound effects via WebAudio. No assets, fails silently
// if audio is unavailable.

let ctx = null;
let noiseBuffer = null;
let enabled = true;

export function initAudio() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    ctx = new AC();
    const len = Math.floor(ctx.sampleRate * 0.25);
    noiseBuffer = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  } catch (e) {
    ctx = null;
  }
}

export function setAudioEnabled(v) {
  enabled = v;
}

export function resumeAudio() {
  try {
    if (ctx && ctx.state === 'suspended') ctx.resume();
  } catch (e) { /* ignore */ }
}

// material: 'stone' | 'wood' | 'soft' | 'glass'
function play(type, material, volume = 0.25, rate = 1) {
  if (!ctx || !noiseBuffer || !enabled) return;
  try {
    if (ctx.state === 'suspended') ctx.resume();
    const t = ctx.currentTime;

    const freqMap = { stone: 1300, wood: 750, soft: 480, glass: 2400 };
    let freq = (freqMap[material] || 800) * rate * (0.9 + Math.random() * 0.2);
    const durMap = { break: 0.16, place: 0.1, step: 0.06, call: 0.34 };
    const dur = (durMap[type] || 0.1) * (0.85 + Math.random() * 0.3);
    if (type === 'call') freq = 150 * rate * (0.9 + Math.random() * 0.2); // distant lowing

    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer;
    src.playbackRate.value = rate * (0.9 + Math.random() * 0.2);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = freq;
    filter.Q.value = type === 'step' || type === 'call' ? 0.5 : 1.2;

    const gain = ctx.createGain();
    const vol = (type === 'step' ? volume * 0.4 : volume) * (0.8 + Math.random() * 0.4);
    gain.gain.setValueAtTime(vol, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + dur);

    src.connect(filter).connect(gain).connect(ctx.destination);
    src.start(t, Math.random() * 0.1, dur + 0.05);
    src.stop(t + dur + 0.05);

    // glass gets a little ping
    if (type === 'break' && material === 'glass') {
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.value = 1800 + Math.random() * 600;
      const g2 = ctx.createGain();
      g2.gain.setValueAtTime(0.06, t);
      g2.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
      osc.connect(g2).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.25);
    }
  } catch (e) { /* never break the game for audio */ }
}

// A short pitch sweep: a bubble blubs upwards, a dolphin whistles. Used for
// the aquatic calls, where the noise-only `play` sounds like wet gravel.
function sweep(f0, f1, dur, vol, type = 'sine') {
  if (!ctx || !enabled) return;
  try {
    if (ctx.state === 'suspended') ctx.resume();
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(f0 * (0.9 + Math.random() * 0.2), t);
    osc.frequency.exponentialRampToValueAtTime(f1, t + dur);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(vol, t + dur * 0.3);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  } catch (e) { /* never break the game for audio */ }
}

// A chirp: two quick sweeps up, then a short trill down. Sparrows chatter,
// gulls squawk once, ravens croak low.
function chirp(f0, f1, dur, vol, count = 2, type = 'sine') {
  if (!ctx || !enabled) return;
  try {
    if (ctx.state === 'suspended') ctx.resume();
    const t0 = ctx.currentTime;
    for (let i = 0; i < count; i++) {
      const t = t0 + i * (dur * 1.6);
      const osc = ctx.createOscillator();
      osc.type = type;
      osc.frequency.setValueAtTime(f0 * (0.94 + Math.random() * 0.12), t);
      osc.frequency.exponentialRampToValueAtTime(f1, t + dur * 0.5);
      osc.frequency.exponentialRampToValueAtTime(f0 * 0.8, t + dur);
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(vol, t + dur * 0.25);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + dur + 0.02);
    }
  } catch (e) { /* never break the game for audio */ }
}

// A roar: filtered noise falling away under a low descending saw.
function roar(vol = 0.16) {
  if (!ctx || !enabled || !noiseBuffer) return;
  try {
    if (ctx.state === 'suspended') ctx.resume();
    const t = ctx.currentTime;
    const dur = 1.5;
    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer;
    src.loop = true;
    src.playbackRate.value = 0.6;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(900, t);
    filter.frequency.exponentialRampToValueAtTime(160, t + dur);
    filter.Q.value = 3;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(vol, t + 0.25);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(filter).connect(gain).connect(ctx.destination);
    src.start(t);
    src.stop(t + dur + 0.05);

    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(120, t);
    osc.frequency.exponentialRampToValueAtTime(52, t + dur * 0.8);
    const g2 = ctx.createGain();
    g2.gain.setValueAtTime(0.0001, t);
    g2.gain.exponentialRampToValueAtTime(vol * 0.5, t + 0.3);
    g2.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g2).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + dur + 0.05);
  } catch (e) { /* never break the game for audio */ }
}

// A gunshot: a sharp noise crack with a low thump underneath. Higher tier
// weapons get a longer, lower report.
function gunshot(tier = 1) {
  if (!ctx || !enabled || !noiseBuffer) return;
  try {
    if (ctx.state === 'suspended') ctx.resume();
    const t = ctx.currentTime;
    const dur = 0.06 + tier * 0.015;

    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer;
    src.playbackRate.value = 0.9 + Math.random() * 0.2;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 3200 - tier * 220;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.3, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(filter).connect(gain).connect(ctx.destination);
    src.start(t, Math.random() * 0.1, dur + 0.05);
    src.stop(t + dur + 0.05);

    // the thump: a quick sine falling away
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(150 + tier * 10, t);
    osc.frequency.exponentialRampToValueAtTime(45, t + 0.12);
    const g2 = ctx.createGain();
    g2.gain.setValueAtTime(0.16 + tier * 0.02, t);
    g2.gain.exponentialRampToValueAtTime(0.001, t + 0.14);
    osc.connect(g2).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.16);
  } catch (e) { /* never break the game for audio */ }
}

// An explosion: filtered noise falling away under a sub-bass drop. `size`
// scales the length and the weight — a grenade pops, a mini nuke thumps.
function boom(size = 1) {
  if (!ctx || !enabled || !noiseBuffer) return;
  try {
    if (ctx.state === 'suspended') ctx.resume();
    const t = ctx.currentTime;
    const dur = 0.5 + size * 0.2;

    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer;
    src.loop = true;
    src.playbackRate.value = 0.5;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1400, t);
    filter.frequency.exponentialRampToValueAtTime(70, t + dur);
    filter.Q.value = 0.8;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.42, t + 0.04);
    gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(filter).connect(gain).connect(ctx.destination);
    src.start(t);
    src.stop(t + dur + 0.05);

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(95 + size * 6, t);
    osc.frequency.exponentialRampToValueAtTime(26, t + dur * 0.8);
    const g2 = ctx.createGain();
    g2.gain.setValueAtTime(0.0001, t);
    g2.gain.exponentialRampToValueAtTime(0.3, t + 0.06);
    g2.gain.exponentialRampToValueAtTime(0.001, t + dur);
    osc.connect(g2).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + dur + 0.05);
  } catch (e) { /* never break the game for audio */ }
}

// A launch: the whoosh of a shell leaving the tube.
function whoosh() {
  if (!ctx || !enabled || !noiseBuffer) return;
  try {
    if (ctx.state === 'suspended') ctx.resume();
    const t = ctx.currentTime;
    const dur = 0.3;
    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 1.4;
    filter.frequency.setValueAtTime(320, t);
    filter.frequency.exponentialRampToValueAtTime(1500, t + dur);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.16, t + 0.05);
    gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(filter).connect(gain).connect(ctx.destination);
    src.start(t);
    src.stop(t + dur + 0.05);
  } catch (e) { /* never break the game for audio */ }
}

export const sfx = {
  breakBlock: (material) => play('break', material, 0.3),
  placeBlock: (material) => play('place', material, 0.28),
  step: (material) => play('step', material, 0.22),
  splash: () => play('step', 'soft', 0.3, 0.6),
  hurt: () => play('break', 'soft', 0.2, 0.55),
  poof: () => play('break', 'soft', 0.18, 0.4),
  call: (rate = 1) => play('call', 'soft', 0.09, rate),
  // villager mumbling: shorter and wooden rather than a distant lowing
  villager: () => play('call', 'wood', 0.08, 1.7),
  // sea life: fish blub, dolphins whistle
  seaCall: (species) => (species.key === 'dolphin'
    ? sweep(880, 2100, 0.2, 0.05, 'triangle')
    : sweep(300 * (species.callRate || 1), 760 * (species.callRate || 1), 0.16, 0.05)),
  // birds: a sparrow chatters, a gull squawks once, a raven croaks
  bird: (key) => (key === 'gull'
    ? chirp(1400, 2400, 0.13, 0.05, 1, 'sawtooth')
    : key === 'raven'
      ? chirp(520, 900, 0.2, 0.05, 2, 'triangle')
      : chirp(2600, 4200, 0.07, 0.035, 3)),
  dragon: () => roar(0.14),
  // weapons: a crack per shot, a boom scaled by the warhead, a whoosh on
  // launch and a happy chirp when a weapon is picked up
  shot: (tier = 1) => gunshot(tier),
  explosion: (tier = 1) => boom(tier),
  launch: () => whoosh(),
  pickup: () => chirp(660, 1320, 0.09, 0.06, 2, 'triangle'),
};