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
};