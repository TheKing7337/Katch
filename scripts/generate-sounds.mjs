import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function writeMono16Wav(outPath, samples, sampleRate) {
  const bytesPerSample = 2;
  const dataSize = samples.length * bytesPerSample;
  const buf = Buffer.alloc(44 + dataSize);
  let o = 0;
  buf.write("RIFF", o);
  o += 4;
  buf.writeUInt32LE(36 + dataSize, o);
  o += 4;
  buf.write("WAVE", o);
  o += 4;
  buf.write("fmt ", o);
  o += 4;
  buf.writeUInt32LE(16, o);
  o += 4;
  buf.writeUInt16LE(1, o);
  o += 2;
  buf.writeUInt16LE(1, o);
  o += 2;
  buf.writeUInt32LE(sampleRate, o);
  o += 4;
  buf.writeUInt32LE(sampleRate * bytesPerSample, o);
  o += 4;
  buf.writeUInt16LE(bytesPerSample, o);
  o += 2;
  buf.writeUInt16LE(16, o);
  o += 2;
  buf.write("data", o);
  o += 4;
  buf.writeUInt32LE(dataSize, o);
  o += 4;
  const dv = new DataView(buf.buffer, buf.byteOffset + o, dataSize);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32767)));
    dv.setInt16(i * 2, s, true);
  }
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, buf);
}

function normalizePeak(samples, peak = 0.92) {
  let m = 0;
  for (let i = 0; i < samples.length; i++) m = Math.max(m, Math.abs(samples[i]));
  if (m < 1e-6) return samples;
  const s = peak / m;
  for (let i = 0; i < samples.length; i++) samples[i] *= s;
  return samples;
}

const SR = 44100;

function gunshot(lenS) {
  const n = Math.floor(SR * lenS);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const env = Math.exp(-t / 0.03);
    out[i] = (Math.random() * 2 - 1) * env;
  }
  return normalizePeak(out, 0.95);
}

function jump(lenS) {
  const n = Math.floor(SR * lenS);
  const out = new Float32Array(n);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const u = i / Math.max(1, n - 1);
    const f = 180 + 420 * u;
    phase += (2 * Math.PI * f) / SR;
    const env = Math.sin(Math.PI * u) ** 1.4;
    out[i] = Math.sin(phase) * env;
  }
  return normalizePeak(out, 0.75);
}

function cyclicDist(i, c, n) {
  const d0 = Math.abs(i - c);
  return Math.min(d0, n - d0);
}

/** Short percussive hit for spatial obstacle impacts. */
function worldImpact(lenS) {
  const n = Math.floor(SR * lenS);
  const out = new Float32Array(n);
  const fBase = 95;
  for (let i = 0; i < n; i++) {
    const u = i / Math.max(1, n - 1);
    const t = i / SR;
    const env = Math.exp(-t / 0.038) * (1 + 2.2 * u * (1 - u));
    const sine = Math.sin(2 * Math.PI * fBase * t) * Math.exp(-t * 18);
    const nk = (Math.random() * 2 - 1) * Math.exp(-t / 0.022);
    out[i] = sine * 0.55 + nk * 0.35;
  }
  return normalizePeak(out, 0.72);
}

/** Sharper mid hit for enemy damage events. */
function enemyHit(lenS) {
  const n = Math.floor(SR * lenS);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const u = i / Math.max(1, n - 1);
    const env = Math.exp(-t / 0.028) * Math.sin(Math.PI * u) ** 0.8;
    const mix =
      Math.sin(2 * Math.PI * 220 * t) * 0.45 +
      Math.sin(2 * Math.PI * 520 * t) * 0.25 * Math.exp(-t * 40);
    out[i] = mix * env + (Math.random() * 2 - 1) * Math.exp(-t / 0.015) * 0.2;
  }
  return normalizePeak(out, 0.78);
}

/** Looping ground texture: soft impacts on a ring; Hann window for seamless wrap. */
function footstepsLoop(lenS) {
  const n = Math.floor(SR * lenS);
  const out = new Float32Array(n);
  const steps = 10;
  const sigma = SR * 0.022;
  function hash(i, k) {
    const x = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453;
    return x - Math.floor(x);
  }
  for (let k = 0; k < steps; k++) {
    const c = Math.floor(((k + 0.52) / steps) * n);
    const amp = 0.08 + hash(c, k) * 0.06;
    for (let i = 0; i < n; i++) {
      const d = cyclicDist(i, c, n);
      const g = Math.exp(-(d * d) / (2 * sigma * sigma));
      out[i] += g * (hash(i, k + 31) * 2 - 1) * amp;
    }
  }
  for (let i = 0; i < n; i++) {
    const w = Math.sin((Math.PI * i) / n) ** 2;
    out[i] *= w;
  }
  return normalizePeak(out, 0.55);
}

const assetsSound = path.resolve(__dirname, "..", "assets", "sounds");

writeMono16Wav(path.join(assetsSound, "gunshot.wav"), gunshot(0.1), SR);
writeMono16Wav(path.join(assetsSound, "jump.wav"), jump(0.1), SR);
writeMono16Wav(path.join(assetsSound, "footsteps.wav"), footstepsLoop(0.625), SR);
writeMono16Wav(path.join(assetsSound, "world_impact.wav"), worldImpact(0.07), SR);
writeMono16Wav(path.join(assetsSound, "enemy_hit.wav"), enemyHit(0.055), SR);

console.log("Wrote WAV files under", assetsSound);
