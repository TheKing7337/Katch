import * as THREE from "three";

/** Bundled sfx (served via Vite middleware from `./assets`). */
export const SND_GUNSHOT = "/assets/sounds/gunshot.wav";
export const SND_JUMP = "/assets/sounds/jump.wav";
export const SND_FOOTSTEPS_LOOP = "/assets/sounds/footsteps.wav";
export const SND_WORLD_IMPACT = "/assets/sounds/world_impact.wav";
export const SND_ENEMY_HIT = "/assets/sounds/enemy_hit.wav";

let audioCtx = null;

/** Final gain before `destination`; all routes should connect here when present. */
let masterGainNode = null;

/** Cached decoded buffers per absolute URL key. */
const bufferCache = new Map();

let footstepSrc = null;
let footGain = null;

let footDesired = false;
let footToggleSeq = 0;

const _listenerFwd = new THREE.Vector3();
const _listenerUp = new THREE.Vector3();

function getCtx() {
  if (!audioCtx) {
    audioCtx = new AudioContext();
  }
  return audioCtx;
}

function getMasterGain() {
  const ctx = getCtx();
  if (!masterGainNode) {
    masterGainNode = ctx.createGain();
    masterGainNode.gain.value = 1;
    masterGainNode.connect(ctx.destination);
  }
  return masterGainNode;
}

/** @param {number} linearGain 0–1 */
export function setMasterVolume(linearGain) {
  const ctx = getCtx();
  const mg = getMasterGain();
  const v = Math.min(1, Math.max(0, linearGain));
  mg.gain.setValueAtTime(v, ctx.currentTime);
}

export async function resumeAudioFromUserGesture() {
  const ctx = getCtx();
  if (ctx.state === "suspended") {
    try {
      await ctx.resume();
    } catch {
      /* ignore */
    }
  }
}

/**
 * @param {string} url
 * @returns {Promise<AudioBuffer>}
 */
async function decodeBuffer(url, ctx = getCtx()) {
  let buf = bufferCache.get(url);
  if (buf) return buf;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`audio fetch failed ${res.status} ${url}`);
  const raw = await res.arrayBuffer();
  buf = await new Promise((resolve, reject) => {
    ctx.decodeAudioData(raw.slice(0), resolve, reject);
  });
  bufferCache.set(url, buf);
  return buf;
}

/**
 * @param {THREE.Camera} camera
 */
function setAudioListener(camera) {
  const ctx = getCtx();
  const l = ctx.listener;
  const t = ctx.currentTime;

  camera.getWorldDirection(_listenerFwd);
  _listenerUp.set(0, 1, 0).applyQuaternion(camera.quaternion);
  const px = camera.position.x;
  const py = camera.position.y;
  const pz = camera.position.z;
  const fx = _listenerFwd.x;
  const fy = _listenerFwd.y;
  const fz = _listenerFwd.z;
  const ux = _listenerUp.x;
  const uy = _listenerUp.y;
  const uz = _listenerUp.z;

  if (
    typeof l.forwardX?.setValueAtTime === "function" &&
    typeof l.positionX?.setValueAtTime === "function"
  ) {
    l.forwardX.cancelScheduledValues(t);
    l.forwardY.cancelScheduledValues(t);
    l.forwardZ.cancelScheduledValues(t);
    l.upX.cancelScheduledValues(t);
    l.upY.cancelScheduledValues(t);
    l.upZ.cancelScheduledValues(t);
    l.positionX.cancelScheduledValues(t);
    l.positionY.cancelScheduledValues(t);
    l.positionZ.cancelScheduledValues(t);

    l.positionX.setValueAtTime(px, t);
    l.positionY.setValueAtTime(py, t);
    l.positionZ.setValueAtTime(pz, t);
    l.forwardX.setValueAtTime(fx, t);
    l.forwardY.setValueAtTime(fy, t);
    l.forwardZ.setValueAtTime(fz, t);
    l.upX.setValueAtTime(ux, t);
    l.upY.setValueAtTime(uy, t);
    l.upZ.setValueAtTime(uz, t);
  } else if (typeof l.setPosition === "function" && typeof l.setOrientation === "function") {
    l.setPosition(px, py, pz);
    l.setOrientation(fx, fy, fz, ux, uy, uz);
  }
}

/**
 * Updates the Web Audio listener to match `camera` (position + orientation).
 * Call once per frame from the render loop so spatial cues stay accurate.
 * @param {THREE.Camera | null | undefined} camera
 */
export function syncAudioListenerFromThreeCamera(camera) {
  if (!camera) return;
  setAudioListener(camera);
}

/**
 * @param {number} x
 * @param {number} y
 * @param {number} z
 * @param {AudioContext} ctx
 */
function setPannerWorldPosition(panner, x, y, z, ctx) {
  const t = ctx.currentTime;
  if (typeof panner.positionX?.setValueAtTime === "function") {
    panner.positionX.setValueAtTime(x, t);
    panner.positionY.setValueAtTime(y, t);
    panner.positionZ.setValueAtTime(z, t);
  } else if (typeof panner.setPosition === "function") {
    panner.setPosition(x, y, z);
  }
}

function isVec3Like(v) {
  return (
    !!v &&
    typeof v === "object" &&
    typeof v.x === "number" &&
    typeof v.y === "number" &&
    typeof v.z === "number"
  );
}

/** @param {unknown} o */
function isPlaySoundAtOpts(o) {
  if (!o || typeof o !== "object") return false;
  return (
    "refDistance" in o ||
    "maxDistance" in o ||
    "rolloffFactor" in o ||
    "gain" in o ||
    "coneInnerDeg" in o ||
    "coneOuterDeg" in o ||
    "coneOuterGain" in o
  );
}

/**
 * Loads (with cache), decodes, and plays `url` in world space relative to `syncAudioListenerFromThreeCamera(camera)`.
 * Uses distance attenuation and stereo positioning via {@link https://developer.mozilla.org/en-US/docs/Web/API/PannerNode PannerNode}.
 *
 * Forms: `playSoundAt(url, x, y, z, opts?)` or `playSoundAt(url, vector3Like, opts?)`.
 *
 * @param {string} url
 * @param {number | { x: number; y: number; z: number }} a
 * @param {number | object | undefined} [b]
 * @param {number | undefined} [c]
 * @param {{
 *   refDistance?: number;
 *   maxDistance?: number;
 *   rolloffFactor?: number;
 *   gain?: number;
 *   coneInnerDeg?: number;
 *   coneOuterDeg?: number;
 *   coneOuterGain?: number;
 * } | undefined} [d]
 */
export async function playSoundAt(url, a, b, c, d) {
  await resumeAudioFromUserGesture();

  let vx;
  let vy;
  let vz;
  /** @type {typeof d | undefined} */
  let opts;
  if (isVec3Like(a)) {
    vx = a.x;
    vy = a.y;
    vz = a.z;
    opts = isPlaySoundAtOpts(b) ? /** @type {typeof d} */ (b) : undefined;
  } else {
    vx = a;
    vy = /** @type {number} */ (b);
    vz = /** @type {number} */ (c);
    opts = d;
  }

  const ctx = getCtx();
  const buf = await decodeBuffer(url, ctx);

  const src = ctx.createBufferSource();
  src.buffer = buf;

  const panner = ctx.createPanner();
  try {
    panner.panningModel = "HRTF";
  } catch {
    panner.panningModel = "equalpower";
  }
  panner.distanceModel = "inverse";
  panner.refDistance = opts?.refDistance ?? 3.5;
  panner.maxDistance = opts?.maxDistance ?? 100;
  panner.rolloffFactor = opts?.rolloffFactor ?? 1.15;
  panner.coneInnerAngle = opts?.coneInnerDeg ?? 360;
  panner.coneOuterAngle = opts?.coneOuterDeg ?? 360;
  panner.coneOuterGain = opts?.coneOuterGain ?? 0;

  setPannerWorldPosition(panner, vx, vy, vz, ctx);

  const outGain = ctx.createGain();
  outGain.gain.setValueAtTime(opts?.gain ?? 1.12, ctx.currentTime);

  src.connect(panner);
  panner.connect(outGain);
  outGain.connect(getMasterGain());
  src.start(ctx.currentTime);
}

/**
 * Loads (with cache), decodes, and plays `url` through the Web Audio API (non-spatial).
 * @param {string} url
 */
export async function playSound(url) {
  await resumeAudioFromUserGesture();
  const ctx = getCtx();
  const buf = await decodeBuffer(url, ctx);

  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(getMasterGain());
  src.start(ctx.currentTime);
}

async function ensureFootstepBuffer(ctx) {
  return decodeBuffer(SND_FOOTSTEPS_LOOP, ctx);
}

/**
 * Starts/stops a looping footsteps buffer when `active` toggles (grounded horizontal motion).
 */
export async function syncFootstepsLoop(active) {
  if (active === footDesired) return;
  footDesired = active;
  const seq = ++footToggleSeq;

  await resumeAudioFromUserGesture();
  if (seq !== footToggleSeq || active !== footDesired) return;

  const ctx = getCtx();
  const t = ctx.currentTime;

  if (active) {
    const buf = await ensureFootstepBuffer(ctx);
    if (seq !== footToggleSeq || !footDesired || !buf) return;

    footstepSrc = ctx.createBufferSource();
    footstepSrc.buffer = buf;
    footstepSrc.loop = true;
    footGain = ctx.createGain();
    footGain.gain.setValueAtTime(0.001, t);
    footstepSrc.connect(footGain);
    footGain.connect(getMasterGain());
    footstepSrc.start(t);
    footGain.gain.linearRampToValueAtTime(0.22, t + 0.06);

    footstepSrc.onended = () => {
      footstepSrc = null;
      footGain = null;
    };
  } else if (footstepSrc && footGain) {
    footGain.gain.cancelScheduledValues(t);
    footGain.gain.setValueAtTime(Math.max(0.001, footGain.gain.value), t);
    const stopAt = t + 0.05;
    footGain.gain.linearRampToValueAtTime(0.0001, stopAt);

    try {
      footstepSrc.stop(stopAt + 0.025);
    } catch {
      /* already stopped */
    }

    footstepSrc.disconnect();
    footGain.disconnect();

    footstepSrc = null;
    footGain = null;
  }
}
