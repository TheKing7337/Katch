import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import {
  playSound,
  playSoundAt,
  resumeAudioFromUserGesture,
  setMasterVolume,
  syncAudioListenerFromThreeCamera,
  syncFootstepsLoop,
  SND_ENEMY_HIT,
  SND_GUNSHOT,
  SND_JUMP,
  SND_WORLD_IMPACT,
} from "./audio.js";
import { loadSettings, saveSettings, sliderToLookSensitivity } from "./settings.js";

const SKY = 0x87ceeb;

/** Local copy; mutated from the settings overlay and persisted. */
let currentSettings = loadSettings();
let lookSensitivity = sliderToLookSensitivity(currentSettings.mouseSensitivity);
/** User-selected standing FOV; sprint blends toward {@link sprintFovCeiling}. */
let userBaseFov = currentSettings.fov;
const SPRINT_FOV_BOOST = 14;

function sprintFovCeiling() {
  return Math.min(120, userBaseFov + SPRINT_FOV_BOOST);
}

setMasterVolume(currentSettings.volume / 100);

const scene = new THREE.Scene();
scene.background = new THREE.Color(SKY);
scene.fog = new THREE.Fog(SKY, 30, 130);

const camera = new THREE.PerspectiveCamera(
  userBaseFov,
  window.innerWidth / window.innerHeight,
  0.1,
  200
);
camera.rotation.order = "YXZ";
camera.position.set(0, 1.7, 32);

const pitchLimit = Math.PI / 2 - 0.02;
let yaw = 0;
let pitch = 0;
/** Extra pitch from shooting (positive = kick up); decays after shots stop. */
let pitchKick = 0;
const CAMERA_RECOIL_PITCH_PER_SHOT = 0.008;
/** ~95% decay after 200ms of no new kick: exp(-0.2 / tau) ≈ 0.05 */
const CAMERA_RECOIL_RECOVERY_TAU = 0.067;

/** Standing / crouch eye offset (feet → camera). */
const STAND_EYE = 1.7;
const CROUCH_EYE = 1.05;
const STAND_RADIUS = 0.35;
const CROUCH_RADIUS = 0.28;

const MAX_SPEED = 11;
const SPRINT_SPEED = 17;
const GROUND_ACCEL = 70;
const AIR_ACCEL = 12;
const GROUND_FRICTION_STOP = 14;
const GROUND_FRICTION_MOVE = 6;
const AIR_FRICTION = 0.04;

const gravity = -32;
const jumpVelocity = 9.5;

const FOV_LERP = 10;
const SHOOT_COOLDOWN = 0.1;

const MAG_SIZE = 30;
const AMMO_RESERVE_MAX = 90;
let ammoMag = MAG_SIZE;
let ammoReserve = AMMO_RESERVE_MAX;
let kills = 0;

const raycaster = new THREE.Raycaster();
const ndcCenter = new THREE.Vector2(0, 0);
const _spreadRight = new THREE.Vector3();
const _spreadUp = new THREE.Vector3();
let lastShotTime = -1e9;

/** @type {{ points: THREE.Points; vels: THREE.Vector3[]; positions: Float32Array; life: number; t: number }[]} */
const impactParticles = [];

let velY = 0;
let velX = 0;
let velZ = 0;

let currentEyeHeight = STAND_EYE;
let currentRadius = STAND_RADIUS;

let prevEyeY = camera.position.y;
let jumpQueued = false;

let isGrounded = false;

const PLAYER_MAX_HP = 100;
const F_TEST_DAMAGE = 25;
let playerHp = PLAYER_MAX_HP;

const RESPAWN_DELAY = 3;
/** Eye position (y = STAND_EYE) on flat ground; yaw in radians. */
const SPAWN_POINTS = [
  { x: 0, z: 32, yaw: 0 },
  { x: -28, z: 12, yaw: Math.PI / 3 },
  { x: 22, z: -18, yaw: -Math.PI / 4 },
  { x: -15, z: -25, yaw: Math.PI * 0.75 },
  { x: 30, z: 8, yaw: Math.PI },
  { x: -35, z: -8, yaw: 0.5 },
  { x: 18, z: 28, yaw: -1.2 },
];

let awaitingRespawn = false;
let respawnTimer = 0;

let prevFootstepLoop = false;

/** False until Play is chosen on the main menu. */
let gameStarted = false;

/** In-game pause overlay (Escape); only when `gameStarted && !awaitingRespawn`. */
let paused = false;

let settingsOverlayOpen = false;

const clock = new THREE.Clock();

const crosshairEl = document.getElementById("crosshair");
const gameHudEl = document.getElementById("game-hud");
const hudHealthPanelEl = document.getElementById("hud-health-panel");
const hudHealthBarEl = document.querySelector("#hud-health-panel .hud-bar");
const hudHealthFillEl = document.getElementById("hud-health-fill");
const hudHealthValueEl = document.getElementById("hud-health-value");
const hudAmmoPanelEl = document.getElementById("hud-ammo-panel");
const hudAmmoMagEl = document.getElementById("hud-ammo-mag");
const hudAmmoReserveEl = document.getElementById("hud-ammo-reserve");
const hudKillsValueEl = document.getElementById("hud-kills-value");
const killFeedEl = document.getElementById("kill-feed");
const deathOverlayEl = document.getElementById("death-overlay");
const deathCountdownEl = document.getElementById("death-countdown");
const mainMenuEl = document.getElementById("main-menu");
const mainMenuPlayBtn = document.getElementById("main-menu-play");
const mainMenuEditorBtn = document.getElementById("main-menu-editor");
const pauseMenuEl = document.getElementById("pause-menu");
const pauseMenuResumeBtn = document.getElementById("pause-menu-resume");
const pauseMenuQuitBtn = document.getElementById("pause-menu-quit");
const mainMenuSettingsBtn = document.getElementById("main-menu-settings");
const pauseMenuSettingsBtn = document.getElementById("pause-menu-settings");
const settingsOverlayEl = document.getElementById("settings-overlay");
const settingsCloseBtn = document.getElementById("settings-close");
const settingsSensInput = document.getElementById("settings-sensitivity");
const settingsSensValueEl = document.getElementById("settings-sensitivity-value");
const settingsFovInput = document.getElementById("settings-fov");
const settingsFovValueEl = document.getElementById("settings-fov-value");
const settingsVolInput = document.getElementById("settings-volume");
const settingsVolValueEl = document.getElementById("settings-volume-value");

function bindSettingsInputsToDom() {
  if (settingsSensInput) settingsSensInput.valueAsNumber = currentSettings.mouseSensitivity;
  if (settingsSensValueEl) settingsSensValueEl.textContent = String(currentSettings.mouseSensitivity);
  if (settingsFovInput) settingsFovInput.valueAsNumber = currentSettings.fov;
  if (settingsFovValueEl) settingsFovValueEl.textContent = `${currentSettings.fov}°`;
  if (settingsVolInput) settingsVolInput.valueAsNumber = currentSettings.volume;
  if (settingsVolValueEl) settingsVolValueEl.textContent = `${currentSettings.volume}%`;
}

function openSettingsOverlay() {
  bindSettingsInputsToDom();
  if (settingsOverlayEl) settingsOverlayEl.hidden = false;
  settingsOverlayOpen = true;
}

function closeSettingsOverlay() {
  if (settingsOverlayEl) settingsOverlayEl.hidden = true;
  settingsOverlayOpen = false;
}

function persistSettingsPartial() {
  saveSettings(currentSettings);
}

settingsSensInput?.addEventListener("input", () => {
  if (!settingsSensInput) return;
  currentSettings.mouseSensitivity = Math.round(settingsSensInput.valueAsNumber);
  lookSensitivity = sliderToLookSensitivity(currentSettings.mouseSensitivity);
  if (settingsSensValueEl) settingsSensValueEl.textContent = String(currentSettings.mouseSensitivity);
  persistSettingsPartial();
});

settingsFovInput?.addEventListener("input", () => {
  if (!settingsFovInput) return;
  currentSettings.fov = Math.round(settingsFovInput.valueAsNumber);
  userBaseFov = currentSettings.fov;
  if (settingsFovValueEl) settingsFovValueEl.textContent = `${currentSettings.fov}°`;
  camera.fov = userBaseFov;
  camera.updateProjectionMatrix();
  weaponCamera.fov = camera.fov;
  weaponCamera.updateProjectionMatrix();
  persistSettingsPartial();
});

settingsVolInput?.addEventListener("input", () => {
  if (!settingsVolInput) return;
  currentSettings.volume = Math.round(settingsVolInput.valueAsNumber);
  if (settingsVolValueEl) settingsVolValueEl.textContent = `${currentSettings.volume}%`;
  setMasterVolume(currentSettings.volume / 100);
  persistSettingsPartial();
});

settingsCloseBtn?.addEventListener("click", () => {
  closeSettingsOverlay();
});

mainMenuSettingsBtn?.addEventListener("click", () => {
  openSettingsOverlay();
});

pauseMenuSettingsBtn?.addEventListener("click", () => {
  openSettingsOverlay();
});

bindSettingsInputsToDom();

function updateAmmoHud() {
  if (hudAmmoMagEl) hudAmmoMagEl.textContent = String(ammoMag);
  if (hudAmmoReserveEl) hudAmmoReserveEl.textContent = String(ammoReserve);
  if (hudAmmoPanelEl) {
    hudAmmoPanelEl.classList.toggle("hud-panel--empty", ammoMag <= 0);
    const lowThresh = Math.max(1, Math.ceil(MAG_SIZE * 0.2));
    hudAmmoPanelEl.classList.toggle("hud-panel--low", ammoMag > 0 && ammoMag <= lowThresh);
  }
}

function clearMovementKeys() {
  keys.KeyW = false;
  keys.KeyA = false;
  keys.KeyS = false;
  keys.KeyD = false;
  keys.ShiftLeft = false;
  keys.ShiftRight = false;
}

function beginPlayFromMenu() {
  if (gameStarted) return;
  closeSettingsOverlay();
  gameStarted = true;
  paused = false;
  jumpQueued = false;
  clearMovementKeys();
  if (pauseMenuEl) pauseMenuEl.hidden = true;
  if (mainMenuEl) mainMenuEl.hidden = true;
  document.body.classList.remove("game-screen--menu-active");
  void resumeAudioFromUserGesture();
  if (document.pointerLockElement !== canvas) {
    canvas.requestPointerLock();
  }
}

function openPauseMenu() {
  if (!gameStarted || awaitingRespawn || paused) return;
  paused = true;
  clearMovementKeys();
  jumpQueued = false;
  prevFootstepLoop = false;
  void syncFootstepsLoop(false);
  if (pauseMenuEl) pauseMenuEl.hidden = false;
  if (crosshairEl) crosshairEl.style.visibility = "hidden";
  if (gameHudEl) gameHudEl.classList.add("game-hud--dimmed");
  if (document.pointerLockElement) {
    document.exitPointerLock();
  }
}

function closePauseMenuResume() {
  if (!paused) return;
  paused = false;
  if (pauseMenuEl) pauseMenuEl.hidden = true;
  if (crosshairEl) crosshairEl.style.visibility = "";
  if (gameHudEl) gameHudEl.classList.remove("game-hud--dimmed");
  void resumeAudioFromUserGesture();
  if (gameStarted && document.pointerLockElement !== canvas) {
    canvas.requestPointerLock();
  }
}

function quitToMainMenuFromPause() {
  if (!paused) return;
  paused = false;
  closeSettingsOverlay();
  if (pauseMenuEl) pauseMenuEl.hidden = true;
  prevFootstepLoop = false;
  void syncFootstepsLoop(false);
  clearMovementKeys();
  jumpQueued = false;
  gameStarted = false;
  if (document.pointerLockElement) {
    document.exitPointerLock();
  }
  if (mainMenuEl) mainMenuEl.hidden = false;
  document.body.classList.add("game-screen--menu-active");
  if (crosshairEl) crosshairEl.style.visibility = "";
  if (gameHudEl) gameHudEl.classList.remove("game-hud--dimmed");
}

function tryReload() {
  if (!gameStarted || awaitingRespawn || paused) return;
  const need = MAG_SIZE - ammoMag;
  if (need <= 0 || ammoReserve <= 0) return;
  const take = Math.min(need, ammoReserve);
  ammoMag += take;
  ammoReserve -= take;
  updateAmmoHud();
}

function updateKillsHud() {
  if (hudKillsValueEl) hudKillsValueEl.textContent = String(kills);
}

const KILL_FEED_DURATION = 3;
const KILL_FEED_MAX_LINES = 8;
/** @type {{ el: HTMLDivElement; t: number }[]} */
const killFeedLines = [];

/**
 * Shows one kill feed line `[player] eliminated [enemy]` at the top-right; removes after {@link KILL_FEED_DURATION}s.
 * @param {string} playerName
 * @param {string} enemyName
 */
function pushKillFeedLine(playerName, enemyName) {
  if (!killFeedEl) return;
  const el = document.createElement("div");
  el.className = "kill-feed__entry";
  el.textContent = `[${playerName}] eliminated [${enemyName}]`;
  killFeedEl.prepend(el);
  killFeedLines.unshift({ el, t: 0 });
  while (killFeedLines.length > KILL_FEED_MAX_LINES) {
    const dropped = killFeedLines.pop();
    dropped?.el.remove();
  }
}

function updateKillFeed(dt) {
  for (let i = killFeedLines.length - 1; i >= 0; i--) {
    const row = killFeedLines[i];
    row.t += dt;
    if (row.t >= KILL_FEED_DURATION) {
      row.el.remove();
      killFeedLines.splice(i, 1);
      continue;
    }
    row.el.style.opacity = String(1 - row.t / KILL_FEED_DURATION);
  }
}

function updatePlayerHealthUI() {
  if (!hudHealthFillEl || !hudHealthValueEl) return;
  const ratio = PLAYER_MAX_HP > 0 ? THREE.MathUtils.clamp(playerHp / PLAYER_MAX_HP, 0, 1) : 0;
  hudHealthFillEl.style.setProperty("--hp-fill", String(ratio));
  const cur = Math.max(0, Math.ceil(playerHp));
  hudHealthValueEl.textContent = `${cur} / ${PLAYER_MAX_HP}`;
  if (hudHealthPanelEl) {
    hudHealthPanelEl.classList.toggle("hud-panel--critical", ratio > 0 && ratio <= 0.3);
  }
  if (hudHealthBarEl) {
    hudHealthBarEl.setAttribute("aria-valuenow", String(cur));
    hudHealthBarEl.setAttribute("aria-valuemax", String(PLAYER_MAX_HP));
  }
  if (playerHp <= 0 && !awaitingRespawn) {
    beginRespawnSequence();
  }
}

function beginRespawnSequence() {
  if (!gameStarted || awaitingRespawn) return;
  awaitingRespawn = true;
  respawnTimer = 0;
  prevFootstepLoop = false;
  void syncFootstepsLoop(false);
  if (deathOverlayEl) deathOverlayEl.hidden = false;
  if (deathCountdownEl) deathCountdownEl.textContent = "3";
  if (crosshairEl) crosshairEl.style.visibility = "hidden";
  if (gameHudEl) gameHudEl.classList.add("game-hud--dimmed");
  if (document.pointerLockElement) {
    document.exitPointerLock();
  }
}

function respawnPlayer() {
  const sp = SPAWN_POINTS[Math.floor(Math.random() * SPAWN_POINTS.length)];
  camera.position.set(sp.x, STAND_EYE, sp.z);
  yaw = sp.yaw ?? 0;
  pitch = 0;
  pitchKick = 0;
  velX = 0;
  velY = 0;
  velZ = 0;
  playerHp = PLAYER_MAX_HP;
  jumpQueued = false;
  prevEyeY = camera.position.y;
  currentEyeHeight = STAND_EYE;
  currentRadius = STAND_RADIUS;
  awaitingRespawn = false;
  respawnTimer = 0;
  camera.rotation.y = yaw;
  syncCameraPitchWithRecoil();
  if (deathOverlayEl) deathOverlayEl.hidden = true;
  if (crosshairEl) crosshairEl.style.visibility = "";
  if (gameHudEl) gameHudEl.classList.remove("game-hud--dimmed");
  ammoMag = MAG_SIZE;
  ammoReserve = AMMO_RESERVE_MAX;
  updateAmmoHud();
  updatePlayerHealthUI();
}

updatePlayerHealthUI();
updateAmmoHud();
updateKillsHud();
let crosshairExpand = 0;
const keys = {
  KeyW: false,
  KeyA: false,
  KeyS: false,
  KeyD: false,
  ShiftLeft: false,
  ShiftRight: false,
};

function shiftHeld() {
  return keys.ShiftLeft || keys.ShiftRight;
}

const playerBox = new THREE.Box3();

/** World collision boxes; filled by {@link spawnRandomObstacles} or {@link loadMapFromJSON}. */
const obstacles = [];
const obstacleBoxes = [];

function setPlayerAabb(ex, ey, ez) {
  const feetY = ey - currentEyeHeight;
  playerBox.min.set(ex - currentRadius, feetY, ez - currentRadius);
  playerBox.max.set(ex + currentRadius, ey + 0.12, ez + currentRadius);
}

function verticalSolidOverlap(pb, ob) {
  return pb.min.y < ob.max.y - 0.04 && pb.max.y > ob.min.y + 0.02;
}

function horizontalBlockedAt(ex, ey, ez) {
  setPlayerAabb(ex, ey, ez);
  if (playerBox.min.y < 0) return true;
  for (let i = 0; i < obstacleBoxes.length; i++) {
    const ob = obstacleBoxes[i];
    if (!playerBox.intersectsBox(ob)) continue;
    if (verticalSolidOverlap(playerBox, ob)) return true;
  }
  return false;
}

function isGroundedAt(ey, ex, ez) {
  const feet = ey - currentEyeHeight;
  if (feet <= 0.02 && velY <= 0.2) return true;
  setPlayerAabb(ex, ey, ez);
  for (const ob of obstacleBoxes) {
    if (!xzOverlaps(playerBox, ob)) continue;
    if (velY > 0.2) continue;
    if (Math.abs(feet - ob.max.y) < 0.08) return true;
  }
  return false;
}

function xzOverlaps(a, b) {
  return a.min.x < b.max.x && a.max.x > b.min.x && a.min.z < b.max.z && a.max.z > b.min.z;
}

function tryMoveHorizontal(ex, ey, ez, dx, dz) {
  let x = ex;
  let z = ez;
  x += dx;
  if (horizontalBlockedAt(x, ey, z)) x = ex;
  z += dz;
  if (horizontalBlockedAt(x, ey, z)) z = ez;
  return [x, z];
}

function resolveGroundAndLandings(ex, ey, ez, prevY) {
  let y = ey;
  const prevFeet = prevY - currentEyeHeight;

  let bestFeet = -Infinity;
  setPlayerAabb(ex, y, ez);
  for (const ob of obstacleBoxes) {
    if (!playerBox.intersectsBox(ob)) continue;
    if (!xzOverlaps(playerBox, ob)) continue;
    const feet = y - currentEyeHeight;
    if (velY <= 0 && prevFeet >= ob.max.y - 0.1 && feet <= ob.max.y + 0.35) {
      bestFeet = Math.max(bestFeet, ob.max.y);
    }
  }

  const feetAfterIntegrate = y - currentEyeHeight;
  if (feetAfterIntegrate < 0) {
    bestFeet = Math.max(bestFeet, 0);
  }

  if (bestFeet > -Infinity) {
    y = bestFeet + currentEyeHeight;
    velY = 0;
  }

  return y;
}

function applyFriction(dt, strength) {
  const k = Math.min(1, strength * dt);
  const scale = Math.max(0, 1 - k);
  velX *= scale;
  velZ *= scale;
}

function applyAirFriction(dt) {
  const scale = Math.exp(-AIR_FRICTION * dt);
  velX *= scale;
  velZ *= scale;
}

function accelerate(wishX, wishZ, wishSpeed, accel, dt) {
  const wLen = Math.hypot(wishX, wishZ);
  if (wLen < 1e-8) return;
  const wx = wishX / wLen;
  const wz = wishZ / wLen;
  const currentSpeed = velX * wx + velZ * wz;
  const addSpeed = wishSpeed - currentSpeed;
  if (addSpeed <= 0) return;
  const accelSpeed = Math.min(accel * wishSpeed * dt, addSpeed);
  velX += wx * accelSpeed;
  velZ += wz * accelSpeed;
}

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(window.devicePixelRatio);
renderer.setSize(window.innerWidth, window.innerHeight);
document.body.appendChild(renderer.domElement);

/** Viewmodel: separate pass so the weapon draws on top of the world. */
const weaponScene = new THREE.Scene();
const weaponCamera = new THREE.PerspectiveCamera(
  camera.fov,
  camera.aspect,
  camera.near,
  camera.far
);
weaponCamera.rotation.order = "YXZ";
weaponScene.add(weaponCamera);

const gunRest = new THREE.Vector3(0.18, -0.18, -0.3);
const gunMount = new THREE.Group();
gunMount.position.copy(gunRest);
weaponCamera.add(gunMount);

let weaponBobPhase = 0;
const gunBobSmoothed = new THREE.Vector3();

/** Holds the AK mesh + muzzle; recoil applied here (bob stays on gunMount). */
const weaponModelHolder = new THREE.Group();
gunMount.add(weaponModelHolder);

const RECOIL_DURATION = 0.15;
const MUZZLE_FLASH_DURATION = 0.06;
const RECOIL_KICK_Z = 0.04;
const RECOIL_KICK_PITCH = 0.03;

let recoilTimer = 0;
let muzzleFlashTimer = 0;
/** @type {THREE.Sprite | null} */
let muzzleFlashSprite = null;
/** @type {THREE.SpriteMaterial | null} */
let muzzleFlashMat = null;
/** @type {THREE.PointLight | null} */
let muzzlePointLight = null;

function buildMuzzleFlashSprite() {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const grd = ctx.createRadialGradient(32, 32, 0, 32, 32, 28);
  grd.addColorStop(0, "rgba(255,255,255,1)");
  grd.addColorStop(0.35, "rgba(255,252,240,0.75)");
  grd.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = grd;
  ctx.fillRect(0, 0, 64, 64);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({
    map,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    depthTest: false,
    blending: THREE.AdditiveBlending,
  });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(0.11, 0.11, 1);
  sprite.visible = false;
  sprite.renderOrder = 999;
  return { sprite, mat };
}

function syncCameraPitchWithRecoil() {
  camera.rotation.x = THREE.MathUtils.clamp(pitch + pitchKick, -pitchLimit, pitchLimit);
}

function applyBulletSpreadToDirection(dir, maxConeRad) {
  if (maxConeRad < 1e-8) return;
  const worldUp = new THREE.Vector3(0, 1, 0);
  _spreadRight.crossVectors(dir, worldUp);
  if (_spreadRight.lengthSq() < 1e-10) _spreadRight.set(1, 0, 0).cross(dir);
  _spreadRight.normalize();
  _spreadUp.crossVectors(_spreadRight, dir).normalize();
  const ang = Math.random() * Math.PI * 2;
  const rad = Math.sqrt(Math.random()) * Math.tan(maxConeRad);
  dir.addScaledVector(_spreadRight, rad * Math.cos(ang));
  dir.addScaledVector(_spreadUp, rad * Math.sin(ang)).normalize();
}

function triggerShootFeedback() {
  pitchKick += CAMERA_RECOIL_PITCH_PER_SHOT;
  recoilTimer = RECOIL_DURATION;
  muzzleFlashTimer = MUZZLE_FLASH_DURATION;
  if (muzzleFlashSprite && muzzleFlashMat) {
    muzzleFlashSprite.visible = true;
    muzzleFlashMat.opacity = 1;
  }
  if (muzzlePointLight) {
    muzzlePointLight.intensity = 14;
  }
}

function updateWeaponFx(dt) {
  recoilTimer = Math.max(0, recoilTimer - dt);
  const recoilK = RECOIL_DURATION > 0 ? recoilTimer / RECOIL_DURATION : 0;
  weaponModelHolder.position.z = RECOIL_KICK_Z * recoilK;
  weaponModelHolder.rotation.x = RECOIL_KICK_PITCH * recoilK;

  muzzleFlashTimer = Math.max(0, muzzleFlashTimer - dt);
  const flashK = MUZZLE_FLASH_DURATION > 0 ? muzzleFlashTimer / MUZZLE_FLASH_DURATION : 0;
  if (muzzleFlashMat && muzzleFlashSprite) {
    if (muzzleFlashTimer <= 0) {
      muzzleFlashSprite.visible = false;
      muzzleFlashMat.opacity = 0;
    } else {
      muzzleFlashMat.opacity = flashK;
    }
  }
  if (muzzlePointLight) {
    muzzlePointLight.intensity = muzzleFlashTimer > 0 ? 14 * flashK : 0;
  }
}

weaponScene.add(new THREE.AmbientLight(0xffffff, 0.55));
const weaponKey = new THREE.DirectionalLight(0xffffff, 0.9);
weaponKey.position.set(0.2, 0.5, 0.35);
weaponCamera.add(weaponKey);

const gltfLoader = new GLTFLoader();
gltfLoader.load(
  "/assets/models/ak47.glb",
  (gltf) => {
    const root = gltf.scene;
    root.traverse((obj) => {
      if (obj.isMesh) {
        obj.frustumCulled = false;
      }
    });
    const box = new THREE.Box3().setFromObject(root);
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 1e-6);
    const target = 0.35;
    root.scale.multiplyScalar(target / maxDim);
    box.setFromObject(root);
    const c = box.getCenter(new THREE.Vector3());
    root.position.sub(c);
    weaponModelHolder.add(root);

    box.setFromObject(root);
    const muzzle = new THREE.Object3D();
    const cx = (box.min.x + box.max.x) * 0.5;
    const cy = (box.min.y + box.max.y) * 0.5;
    muzzle.position.set(cx, cy, box.min.z - 0.018);
    weaponModelHolder.add(muzzle);

    const built = buildMuzzleFlashSprite();
    if (built) {
      muzzleFlashSprite = built.sprite;
      muzzleFlashMat = built.mat;
      muzzle.add(muzzleFlashSprite);
    }

    muzzlePointLight = new THREE.PointLight(0xffffff, 0, 0.55);
    muzzlePointLight.decay = 2;
    muzzle.add(muzzlePointLight);
  },
  undefined,
  (err) => {
    console.error("Failed to load AK47 model:", err);
  }
);

const sun = new THREE.DirectionalLight(0xffffff, 1.1);
sun.position.set(40, 60, 25);
scene.add(sun);
scene.add(new THREE.AmbientLight(0xffffff, 0.45));

const ground = new THREE.Mesh(
  new THREE.PlaneGeometry(100, 100),
  new THREE.MeshStandardMaterial({ color: 0x4a7c59, roughness: 0.92, metalness: 0 })
);
ground.rotation.x = -Math.PI / 2;
scene.add(ground);

const boxGeo = new THREE.BoxGeometry(1, 1, 1);
const obstacleMat = new THREE.MeshStandardMaterial({
  color: 0x8b7355,
  roughness: 0.85,
  metalness: 0.05,
});

const randomObstacleCount = 28;
const randomObstacleSpread = 42;
const MAP_JSON_URL = "/assets/maps/map.json";
const OBSTACLE_DIM_MIN = 0.25;
const OBSTACLE_DIM_MAX = 16;

function rebuildObstacleBoxesFromMeshes() {
  obstacleBoxes.length = 0;
  scene.updateMatrixWorld(true);
  for (let i = 0; i < obstacles.length; i++) {
    obstacleBoxes.push(new THREE.Box3().setFromObject(obstacles[i]));
  }
}

function clearObstacles() {
  for (let i = obstacles.length - 1; i >= 0; i--) {
    const mesh = obstacles[i];
    scene.remove(mesh);
    mesh.material.dispose();
    if (mesh.geometry && mesh.geometry !== boxGeo) {
      mesh.geometry.dispose();
    }
  }
  obstacles.length = 0;
  obstacleBoxes.length = 0;
}

function spawnRandomObstacles() {
  clearObstacles();
  for (let i = 0; i < randomObstacleCount; i++) {
    const w = 1 + Math.random() * 4;
    const h = 1 + Math.random() * 5;
    const d = 1 + Math.random() * 4;
    const mesh = new THREE.Mesh(boxGeo, obstacleMat.clone());
    mesh.material.color.setHSL(0.08 + Math.random() * 0.06, 0.25 + Math.random() * 0.2, 0.35 + Math.random() * 0.15);
    mesh.scale.set(w, h, d);
    const x = (Math.random() - 0.5) * 2 * randomObstacleSpread;
    const z = (Math.random() - 0.5) * 2 * randomObstacleSpread;
    mesh.position.set(x, h / 2, z);
    scene.add(mesh);
    obstacles.push(mesh);
  }
  rebuildObstacleBoxesFromMeshes();
}

function parseMapBlockColor(raw) {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const h = Math.floor(raw) & 0xffffff;
    return `#${h.toString(16).padStart(6, "0")}`;
  }
  if (typeof raw === "string") {
    const s = raw.trim();
    const m = s.match(/^#?([0-9a-fA-F]{6})$/);
    if (m) return `#${m[1].toLowerCase()}`;
  }
  return "#8b7355";
}

function parseFinite(raw) {
  const n = Number(raw);
  return Number.isFinite(n) ? n : NaN;
}

/**
 * Loads map geometry from JSON; replaces all obstacles/collision boxes.
 * On fetch/parse failure or missing `blocks`, falls back to procedural boxes.
 */
async function loadMapFromJSON(url) {
  clearObstacles();
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!data || typeof data !== "object") throw new Error("Invalid JSON root");

    const blocks = Array.isArray(data.blocks) ? data.blocks : null;
    if (!blocks) throw new Error("Missing blocks array");

    for (let bi = 0; bi < blocks.length; bi++) {
      const raw = blocks[bi];
      if (!raw || typeof raw !== "object") continue;

      const w = THREE.MathUtils.clamp(
        parseFinite(raw.w),
        OBSTACLE_DIM_MIN,
        OBSTACLE_DIM_MAX
      );
      const h = THREE.MathUtils.clamp(
        parseFinite(raw.h),
        OBSTACLE_DIM_MIN,
        OBSTACLE_DIM_MAX
      );
      const d = THREE.MathUtils.clamp(
        parseFinite(raw.d),
        OBSTACLE_DIM_MIN,
        OBSTACLE_DIM_MAX
      );
      const x = parseFinite(raw.x);
      const y = parseFinite(raw.y);
      const z = parseFinite(raw.z);

      if (![w, h, d, x, y, z].every(Number.isFinite)) continue;

      const geo = new THREE.BoxGeometry(w, h, d);
      const mat = new THREE.MeshStandardMaterial({
        color: parseMapBlockColor(raw.color),
        roughness: 0.85,
        metalness: 0.05,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(x, y, z);
      scene.add(mesh);
      obstacles.push(mesh);
    }
    rebuildObstacleBoxesFromMeshes();
  } catch (err) {
    console.warn("[Katch] loadMapFromJSON failed, using random obstacles:", err);
    spawnRandomObstacles();
  }
}

const ENEMY_MAX_HP = 100;
const DAMAGE_PER_SHOT = 25;
const ENEMY_FLASH_DURATION = 0.12;
const capRadius = 0.45;
const capCylinderLen = 1.1;
const dummyCapsuleGeo = new THREE.CapsuleGeometry(capRadius, capCylinderLen, 6, 12);
const dummyEnemyMat = new THREE.MeshStandardMaterial({
  color: 0xc91818,
  roughness: 0.42,
  metalness: 0.12,
  emissive: new THREE.Color(0x000000),
  emissiveIntensity: 0,
});
let dummyEnemyMesh = new THREE.Mesh(dummyCapsuleGeo, dummyEnemyMat);
dummyEnemyMesh.userData.isDummyEnemy = true;
dummyEnemyMesh.position.set(12, capCylinderLen / 2 + capRadius, 8);
dummyEnemyMesh.castShadow = false;
dummyEnemyMesh.receiveShadow = false;
scene.add(dummyEnemyMesh);

let dummyEnemyHp = ENEMY_MAX_HP;
let dummyEnemyFlashT = 0;

const _dmgProj = new THREE.Vector3();
/** @type {{ el: HTMLDivElement; pos: THREE.Vector3; t: number; life: number }[]} */
const damageNumbers = [];

function spawnDamageNumber(worldPos, amount) {
  const el = document.createElement("div");
  el.className = "damage-number";
  el.textContent = String(amount);
  document.body.appendChild(el);
  damageNumbers.push({ el, pos: worldPos.clone(), t: 0, life: 0.85 });
}

function updateDamageNumbers(dt) {
  for (let i = damageNumbers.length - 1; i >= 0; i--) {
    const d = damageNumbers[i];
    d.t += dt;
    d.pos.y += 1.0 * dt;
    if (d.t >= d.life) {
      d.el.remove();
      damageNumbers.splice(i, 1);
      continue;
    }
    _dmgProj.copy(d.pos).project(camera);
    const x = (_dmgProj.x * 0.5 + 0.5) * window.innerWidth;
    const y = (-_dmgProj.y * 0.5 + 0.5) * window.innerHeight;
    d.el.style.left = `${x}px`;
    d.el.style.top = `${y}px`;
    d.el.style.opacity = String(1 - d.t / d.life);
  }
}

function updateDummyEnemyFlash(dt) {
  if (!dummyEnemyMesh) return;
  const mat = dummyEnemyMesh.material;
  if (dummyEnemyFlashT > 0) {
    dummyEnemyFlashT -= dt;
    const k = Math.max(0, dummyEnemyFlashT / ENEMY_FLASH_DURATION);
    mat.emissive.setRGB(1, 1, 1);
    mat.emissiveIntensity = 2.4 * k;
    if (k < 0.01) {
      mat.emissive.setHex(0x000000);
      mat.emissiveIntensity = 0;
    }
  }
}

function applyDummyEnemyHit(damage, hitPoint) {
  if (!dummyEnemyMesh || dummyEnemyHp <= 0) return;
  void playSoundAt(SND_ENEMY_HIT, hitPoint, {
    refDistance: 5,
    maxDistance: 80,
    gain: 1.05,
  }).catch(() => {});
  dummyEnemyHp -= damage;
  spawnDamageNumber(
    hitPoint.clone().add(new THREE.Vector3(0, 0.55 + Math.random() * 0.15, 0)),
    damage
  );

  if (dummyEnemyHp <= 0) {
    kills += 1;
    updateKillsHud();
    pushKillFeedLine("Player", "Enemy");
    dummyEnemyFlashT = 0;
    dummyEnemyMat.emissive.setHex(0x000000);
    dummyEnemyMat.emissiveIntensity = 0;
    scene.remove(dummyEnemyMesh);
    dummyEnemyMesh.geometry.dispose();
    dummyEnemyMesh.material.dispose();
    dummyEnemyMesh = null;
    return;
  }

  dummyEnemyFlashT = ENEMY_FLASH_DURATION;
  dummyEnemyMat.emissive.setRGB(1, 1, 1);
  dummyEnemyMat.emissiveIntensity = 2.4;
}

function removeObstacleAt(index) {
  const mesh = obstacles[index];
  scene.remove(mesh);
  mesh.material.dispose();
  if (mesh.geometry && mesh.geometry !== boxGeo) {
    mesh.geometry.dispose();
  }
  obstacles.splice(index, 1);
  obstacleBoxes.splice(index, 1);
}

function spawnImpactParticles(point, normal) {
  const count = 16;
  const positions = new Float32Array(count * 3);
  const vels = [];
  const n = normal.clone();
  if (n.lengthSq() < 1e-8) n.set(0, 1, 0);
  n.normalize();

  for (let i = 0; i < count; i++) {
    const jitter = new THREE.Vector3(
      Math.random() - 0.5,
      Math.random() - 0.5,
      Math.random() - 0.5
    ).normalize();
    const dir = n.clone().multiplyScalar(0.65).add(jitter.multiplyScalar(0.55)).normalize();
    dir.multiplyScalar(1.2 + Math.random() * 2.2);
    vels.push(dir);
    positions[i * 3] = point.x;
    positions[i * 3 + 1] = point.y;
    positions[i * 3 + 2] = point.z;
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  const mat = new THREE.PointsMaterial({
    color: 0xffd4a8,
    size: 0.07,
    transparent: true,
    opacity: 1,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const points = new THREE.Points(geom, mat);
  scene.add(points);
  impactParticles.push({ points, vels, positions, life: 0.22, t: 0 });
}

function updateImpactParticles(dt) {
  for (let i = impactParticles.length - 1; i >= 0; i--) {
    const p = impactParticles[i];
    p.t += dt;
    if (p.t >= p.life) {
      scene.remove(p.points);
      p.points.geometry.dispose();
      p.points.material.dispose();
      impactParticles.splice(i, 1);
      continue;
    }
    p.points.material.opacity = 1 - p.t / p.life;
    const pos = p.positions;
    const nVel = p.vels.length;
    for (let j = 0; j < nVel; j++) {
      const v = p.vels[j];
      v.y -= 6 * dt;
      pos[j * 3] += v.x * dt;
      pos[j * 3 + 1] += v.y * dt;
      pos[j * 3 + 2] += v.z * dt;
    }
    p.points.geometry.attributes.position.needsUpdate = true;
  }
}

function tryShoot() {
  if (!gameStarted || awaitingRespawn || paused) return;
  if (ammoMag <= 0) return;
  const t = clock.getElapsedTime();
  if (t - lastShotTime < SHOOT_COOLDOWN) return;
  lastShotTime = t;
  ammoMag -= 1;
  updateAmmoHud();
  triggerShootFeedback();
  void playSound(SND_GUNSHOT).catch(() => {});

  raycaster.setFromCamera(ndcCenter, camera);
  const horizSpd = Math.hypot(velX, velZ);
  const moveT =
    horizSpd <= 1e-6 ? 0 : THREE.MathUtils.smootherstep(horizSpd, 0.02, Math.max(SPRINT_SPEED, MAX_SPEED));
  const maxSpreadRad = THREE.MathUtils.degToRad(2) * moveT;
  raycaster.ray.origin.copy(camera.position);
  camera.getWorldDirection(raycaster.ray.direction);
  if (maxSpreadRad > 1e-8) {
    applyBulletSpreadToDirection(raycaster.ray.direction, maxSpreadRad);
  } else {
    raycaster.ray.direction.normalize();
  }

  const shootables = dummyEnemyMesh ? [...obstacles, dummyEnemyMesh] : [...obstacles];
  const hits = raycaster.intersectObjects(shootables, false);
  if (hits.length === 0) return;

  const hit = hits[0];
  const mesh = hit.object;
  if (mesh.userData.isDummyEnemy) {
    applyDummyEnemyHit(DAMAGE_PER_SHOT, hit.point);
    return;
  }

  const idx = obstacles.indexOf(mesh);
  if (idx === -1) return;

  let normal = new THREE.Vector3(0, 1, 0);
  if (hit.face) {
    normal.copy(hit.face.normal).transformDirection(mesh.matrixWorld).normalize();
  } else {
    normal.copy(raycaster.ray.direction).multiplyScalar(-1).normalize();
  }

  void playSoundAt(SND_WORLD_IMPACT, hit.point, {
    refDistance: 4,
    maxDistance: 90,
    rolloffFactor: 1,
    gain: 1,
  }).catch(() => {});
  spawnImpactParticles(hit.point, normal);
  removeObstacleAt(idx);
}

const canvas = renderer.domElement;

canvas.addEventListener("click", () => {
  if (!gameStarted || paused) return;
  void resumeAudioFromUserGesture();
  if (document.pointerLockElement !== canvas) {
    canvas.requestPointerLock();
  }
});

mainMenuPlayBtn?.addEventListener("click", async () => {
  if (gameStarted || mainMenuPlayBtn.disabled) return;
  mainMenuPlayBtn.disabled = true;
  try {
    await loadMapFromJSON(MAP_JSON_URL);
  } finally {
    mainMenuPlayBtn.disabled = false;
  }
  beginPlayFromMenu();
});

mainMenuEditorBtn?.addEventListener("click", () => {
  window.open("./editor.html", "_blank", "noopener,noreferrer");
});

pauseMenuResumeBtn?.addEventListener("click", () => {
  closePauseMenuResume();
});

pauseMenuQuitBtn?.addEventListener("click", () => {
  quitToMainMenuFromPause();
});

document.addEventListener("mousedown", (e) => {
  if (e.button !== 0) return;
  if (document.pointerLockElement !== canvas) return;
  tryShoot();
});

document.addEventListener("pointerlockchange", () => {
  if (document.pointerLockElement === canvas) {
    camera.rotation.order = "YXZ";
    camera.rotation.y = yaw;
    syncCameraPitchWithRecoil();
    camera.rotation.z = 0;
  }
});

document.addEventListener("mousemove", (e) => {
  if (document.pointerLockElement !== canvas) return;

  yaw -= e.movementX * lookSensitivity;
  pitch -= e.movementY * lookSensitivity;
  pitch = THREE.MathUtils.clamp(pitch, -pitchLimit, pitchLimit);

  camera.rotation.y = yaw;
  syncCameraPitchWithRecoil();
  camera.rotation.z = 0;
});

window.addEventListener("keydown", (e) => {
  if (e.code === "Escape") {
    if (settingsOverlayOpen) {
      e.preventDefault();
      closeSettingsOverlay();
      return;
    }
    if (!gameStarted || awaitingRespawn) return;
    e.preventDefault();
    if (paused) {
      closePauseMenuResume();
    } else {
      openPauseMenu();
    }
    return;
  }

  if (!gameStarted || paused) return;

  if (e.code in keys) keys[e.code] = true;
  if (e.code === "Space" && !e.repeat) {
    jumpQueued = true;
  }
  if (e.code === "KeyR" && !e.repeat) {
    tryReload();
  }
  if (e.code === "KeyF" && !e.repeat && !awaitingRespawn) {
    playerHp = Math.max(0, playerHp - F_TEST_DAMAGE);
    updatePlayerHealthUI();
  }
});

window.addEventListener("keyup", (e) => {
  if (!gameStarted || paused) return;
  if (e.code in keys) keys[e.code] = false;
});

window.addEventListener("resize", () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  weaponCamera.aspect = camera.aspect;
  weaponCamera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

function animate() {
  requestAnimationFrame(animate);

  const dt = Math.min(clock.getDelta(), 0.08);
  const frozenAtMainMenu = !gameStarted && !awaitingRespawn;
  const frozenPaused = gameStarted && paused && !awaitingRespawn;

  if (frozenAtMainMenu) {
    syncAudioListenerFromThreeCamera(camera);
    renderer.render(scene, camera);
    renderer.autoClear = false;
    renderer.clearDepth();
    renderer.render(weaponScene, weaponCamera);
    renderer.autoClear = true;
    return;
  }

  if (frozenPaused) {
    syncAudioListenerFromThreeCamera(camera);
    updateImpactParticles(dt);
    updateWeaponFx(dt);
    updateDummyEnemyFlash(dt);
    updateDamageNumbers(dt);
    updateKillFeed(dt);
    pitchKick *= Math.exp(-dt / CAMERA_RECOIL_RECOVERY_TAU);
    renderer.render(scene, camera);
    renderer.autoClear = false;
    renderer.clearDepth();
    renderer.render(weaponScene, weaponCamera);
    renderer.autoClear = true;
    return;
  }

  syncAudioListenerFromThreeCamera(camera);
  updateImpactParticles(dt);
  updateWeaponFx(dt);
  updateDummyEnemyFlash(dt);
  updateDamageNumbers(dt);
  updateKillFeed(dt);
  pitchKick *= Math.exp(-dt / CAMERA_RECOIL_RECOVERY_TAU);

  if (awaitingRespawn) {
    respawnTimer += dt;
    const secsLeft = RESPAWN_DELAY - respawnTimer;
    if (deathCountdownEl) {
      deathCountdownEl.textContent = String(Math.max(1, Math.ceil(secsLeft)));
    }
    if (respawnTimer >= RESPAWN_DELAY) {
      respawnPlayer();
    }
    renderer.render(scene, camera);
    renderer.autoClear = false;
    renderer.clearDepth();
    renderer.render(weaponScene, weaponCamera);
    renderer.autoClear = true;
    return;
  }

  const ex = camera.position.x;
  const ey = camera.position.y;
  const ez = camera.position.z;

  const isGroundedStart = isGroundedAt(ey, ex, ez);

  let wishX = 0;
  let wishZ = 0;
  let hasWish = false;

  const forward = new THREE.Vector3(0, 0, -1).applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
  forward.y = 0;
  if (forward.lengthSq() > 1e-8) forward.normalize();

  const right = new THREE.Vector3().crossVectors(forward, new THREE.Vector3(0, 1, 0)).normalize();

  if (keys.KeyW) {
    wishX += forward.x;
    wishZ += forward.z;
  }
  if (keys.KeyS) {
    wishX -= forward.x;
    wishZ -= forward.z;
  }
  if (keys.KeyD) {
    wishX += right.x;
    wishZ += right.z;
  }
  if (keys.KeyA) {
    wishX -= right.x;
    wishZ -= right.z;
  }

  const wishLen = Math.hypot(wishX, wishZ);
  hasWish = wishLen > 1e-6;

  const isSprinting = shiftHeld() && isGroundedStart && hasWish;
  const wishCap = isSprinting ? SPRINT_SPEED : MAX_SPEED;

  if (isGroundedStart) {
    if (hasWish) {
      applyFriction(dt, GROUND_FRICTION_MOVE);
    } else {
      applyFriction(dt, GROUND_FRICTION_STOP);
    }
    accelerate(wishX, wishZ, wishCap, GROUND_ACCEL, dt);
    const s = Math.hypot(velX, velZ);
    if (s > wishCap) {
      velX *= wishCap / s;
      velZ *= wishCap / s;
    }
  } else {
    applyAirFriction(dt);
    accelerate(wishX, wishZ, MAX_SPEED, AIR_ACCEL, dt);
  }

  const dx = velX * dt;
  const dz = velZ * dt;
  const [nx, nz] = tryMoveHorizontal(ex, ey, ez, dx, dz);
  camera.position.x = nx;
  camera.position.z = nz;

  velY += gravity * dt;
  let newEy = ey + velY * dt;
  newEy = resolveGroundAndLandings(nx, newEy, nz, prevEyeY);

  camera.position.y = newEy;
  prevEyeY = newEy;

  isGrounded = isGroundedAt(camera.position.y, nx, nz);

  if (jumpQueued && isGrounded) {
    velY = jumpVelocity;
    jumpQueued = false;
    void playSound(SND_JUMP).catch(() => {});
  }

  const prevEyeForFeet = currentEyeHeight;
  if (shiftHeld() && isGrounded) {
    currentEyeHeight = CROUCH_EYE;
    currentRadius = CROUCH_RADIUS;
  } else {
    currentEyeHeight = STAND_EYE;
    currentRadius = STAND_RADIUS;
  }

  const dEye = currentEyeHeight - prevEyeForFeet;
  if (Math.abs(dEye) > 1e-5) {
    camera.position.y += dEye;
  }

  const horizSpd = Math.hypot(velX, velZ);

  const chTarget = horizSpd > 0.08 ? 1 : 0;
  crosshairExpand += (chTarget - crosshairExpand) * (1 - Math.exp(-11 * dt));
  if (crosshairEl) {
    crosshairEl.style.setProperty("--expand", String(crosshairExpand));
  }

  const isWalkingBob = isGroundedStart && horizSpd > 0.08;
  if (isWalkingBob !== prevFootstepLoop) {
    prevFootstepLoop = isWalkingBob;
    void syncFootstepsLoop(isWalkingBob);
  }
  const sprintBob = isWalkingBob && isSprinting;
  const bobFreq = sprintBob ? 11.5 : isWalkingBob ? 7.8 : 0;
  if (isWalkingBob) {
    weaponBobPhase += dt * bobFreq;
  }
  const ampX = sprintBob ? 0.016 : isWalkingBob ? 0.009 : 0;
  const ampY = sprintBob ? 0.02 : isWalkingBob ? 0.012 : 0;
  const ampZ = sprintBob ? 0.0065 : isWalkingBob ? 0.004 : 0;
  const targetBobX = Math.sin(weaponBobPhase * 1.02 + 0.35) * ampX;
  const targetBobY = Math.sin(weaponBobPhase * 2.04) * ampY;
  const targetBobZ = Math.sin(weaponBobPhase * 1.45 + 0.9) * ampZ;
  const settleK = 18;
  const tBob = 1 - Math.exp(-settleK * dt);
  gunBobSmoothed.x += (targetBobX - gunBobSmoothed.x) * tBob;
  gunBobSmoothed.y += (targetBobY - gunBobSmoothed.y) * tBob;
  gunBobSmoothed.z += (targetBobZ - gunBobSmoothed.z) * tBob;
  gunMount.position.set(
    gunRest.x + gunBobSmoothed.x,
    gunRest.y + gunBobSmoothed.y,
    gunRest.z + gunBobSmoothed.z
  );

  const isSprintingFov = shiftHeld() && isGrounded && hasWish;
  const wishCapFov = isSprintingFov ? SPRINT_SPEED : MAX_SPEED;
  const fovT = THREE.MathUtils.smootherstep(horizSpd, wishCapFov * 0.2, wishCapFov);
  const targetFov = THREE.MathUtils.lerp(userBaseFov, sprintFovCeiling(), fovT);
  camera.fov = THREE.MathUtils.lerp(camera.fov, targetFov, 1 - Math.exp(-FOV_LERP * dt));
  camera.updateProjectionMatrix();

  syncCameraPitchWithRecoil();

  weaponCamera.position.copy(camera.position);
  weaponCamera.quaternion.copy(camera.quaternion);
  weaponCamera.fov = camera.fov;
  weaponCamera.aspect = camera.aspect;
  weaponCamera.near = camera.near;
  weaponCamera.far = camera.far;
  weaponCamera.updateProjectionMatrix();

  renderer.render(scene, camera);
  renderer.autoClear = false;
  renderer.clearDepth();
  renderer.render(weaponScene, weaponCamera);
  renderer.autoClear = true;
}

animate();
