export const SETTINGS_STORAGE_KEY = "katch-settings-v1";

export const DEFAULT_SETTINGS = {
  /** 1–100; 50 = default feel (2^0 × base). */
  mouseSensitivity: 50,
  /** Horizontal field of view in degrees. */
  fov: 75,
  /** 0–100 master volume. */
  volume: 80,
};

function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}

/**
 * @returns {{ mouseSensitivity: number; fov: number; volume: number }}
 */
export function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const o = JSON.parse(raw);
    return {
      mouseSensitivity: clamp(
        Number(o.mouseSensitivity) || DEFAULT_SETTINGS.mouseSensitivity,
        1,
        100
      ),
      fov: clamp(Number(o.fov) || DEFAULT_SETTINGS.fov, 60, 120),
      volume: clamp(
        o.volume === undefined || o.volume === null
          ? DEFAULT_SETTINGS.volume
          : Number(o.volume),
        0,
        100
      ),
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

/** @param {{ mouseSensitivity: number; fov: number; volume: number }} s */
export function saveSettings(s) {
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(s));
  } catch {
    /* quota / private mode */
  }
}

const LOOK_BASE = 0.0022;

/**
 * Slider 1–100 → look delta per mouse unit (~exponential center 50).
 * @param {number} slider
 */
export function sliderToLookSensitivity(slider) {
  const s = clamp(slider, 1, 100);
  const octaves = ((s - 50) / 25) * 1.35;
  const clampedOct = clamp(octaves, -2.25, 2.25);
  return LOOK_BASE * Math.pow(2, clampedOct);
}
