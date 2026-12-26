// Pure framework-free VR logic for Meta Quest 3:
// - Auto 72Hz (13.9 ms) rolling frame-budget quality controller
// - On-panel A-Z VR search keyboard state
// - Touch Plus locomotion, snap-turn, 2-hand scale, 2-hand explosion, and shortcut cycling
// - Curved 3-panel spatial cockpit layout math

export const FRAME_BUDGET_72HZ_MS = 1000 / 72; // 13.888... ms

export const QUALITY_PROFILES = Object.freeze({
  auto: { id: "auto", label: "Auto 72Hz" },
  high: { id: "high", label: "High", dpr: 1.25, lod: "lod0" },
  balanced: { id: "balanced", label: "Balanced", dpr: 1.0, lod: "lod1" },
  perf: { id: "perf", label: "Perf", dpr: 0.78, lod: "lod1" },
});

const AUTO_TIERS = [
  { name: "perf-min", dpr: 0.72, lod: "lod1" },
  { name: "perf", dpr: 0.85, lod: "lod1" },
  { name: "balanced", dpr: 1.0, lod: "lod1" },
  { name: "high", dpr: 1.15, lod: "lod0" },
];

export class QualityController {
  constructor(initialProfile = "auto") {
    this.profile = initialProfile;
    this.autoTierIndex = 2; // Start at balanced (DPR 1.0, LOD1) for steady 72Hz on Quest 3
    this.samples = [];
    this.maxSamples = 45;
    this.overBudgetMs = 0;
    this.underBudgetMs = 0;
    this.avgFrameMs = FRAME_BUDGET_72HZ_MS;
    this.p90FrameMs = FRAME_BUDGET_72HZ_MS;
  }

  setProfile(profileId) {
    if (!QUALITY_PROFILES[profileId]) return this.currentSettings();
    this.profile = profileId;
    this.overBudgetMs = 0;
    this.underBudgetMs = 0;
    if (profileId === "auto") {
      this.autoTierIndex = 2;
    }
    return this.currentSettings();
  }

  currentSettings() {
    if (this.profile === "auto") {
      const tier = AUTO_TIERS[this.autoTierIndex];
      return { profile: "auto", tier: tier.name, dpr: tier.dpr, lod: tier.lod };
    }
    const p = QUALITY_PROFILES[this.profile];
    return { profile: p.id, tier: p.id, dpr: p.dpr, lod: p.lod };
  }

  /**
   * Push one frame delta in ms. Returns `{ changed, settings }` when an Auto 72Hz step occurs.
   */
  recordFrame(dtMs) {
    if (!Number.isFinite(dtMs) || dtMs <= 0 || dtMs > 250) {
      return { changed: false, settings: this.currentSettings() };
    }
    this.samples.push(dtMs);
    if (this.samples.length > this.maxSamples) {
      this.samples.shift();
    }

    let sum = 0;
    for (const v of this.samples) sum += v;
    this.avgFrameMs = sum / this.samples.length;

    const sorted = [...this.samples].sort((a, b) => a - b);
    this.p90FrameMs = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.9))];

    if (this.profile !== "auto" || this.samples.length < 15) {
      return { changed: false, settings: this.currentSettings() };
    }

    // Step down promptly if rolling frame time exceeds 14.5 ms for > 1.2 s
    if (this.avgFrameMs > 14.5 || this.p90FrameMs > 16.5) {
      this.overBudgetMs += dtMs;
      this.underBudgetMs = 0;
      if (this.overBudgetMs >= 1200 && this.autoTierIndex > 0) {
        this.autoTierIndex -= 1;
        this.overBudgetMs = 0;
        this.samples = [];
        return { changed: true, settings: this.currentSettings() };
      }
    } else if (this.avgFrameMs < 10.5 && this.p90FrameMs < 12.0) {
      // Step up conservatively with hysteresis (> 3.5 s comfortably under budget)
      this.underBudgetMs += dtMs;
      this.overBudgetMs = 0;
      if (this.underBudgetMs >= 3500 && this.autoTierIndex < AUTO_TIERS.length - 1) {
        this.autoTierIndex += 1;
        this.underBudgetMs = 0;
        this.samples = [];
        return { changed: true, settings: this.currentSettings() };
      }
    } else {
      this.overBudgetMs = Math.max(0, this.overBudgetMs - dtMs * 0.5);
      this.underBudgetMs = 0;
    }

    return { changed: false, settings: this.currentSettings() };
  }
}

export const VR_KEYBOARD_ROWS = Object.freeze([
  ["Q", "W", "E", "R", "T", "Y", "U", "I", "O", "P"],
  ["A", "S", "D", "F", "G", "H", "J", "K", "L"],
  ["Z", "X", "C", "V", "B", "N", "M", "⌫"],
  ["SPACE", "CLEAR"],
]);

export class VrKeyboardState {
  constructor() {
    this.query = "";
  }

  press(key) {
    if (key === "CLEAR") {
      this.query = "";
    } else if (key === "⌫" || key === "BKSP") {
      this.query = this.query.slice(0, -1);
    } else if (key === "SPACE") {
      if (this.query.length > 0 && !this.query.endsWith(" ")) {
        this.query += " ";
      }
    } else if (typeof key === "string" && key.length === 1 && this.query.length < 36) {
      this.query += key.toLowerCase();
    }
    return this.query;
  }
}

export const UI_VISIBILITY_MODES = Object.freeze(["panels", "beams", "clean"]);
export const VISUAL_MODES = Object.freeze(["normal", "ghost_skeleton", "xray"]);

export function cycleUiVisibility(current) {
  const idx = UI_VISIBILITY_MODES.indexOf(current);
  return UI_VISIBILITY_MODES[(idx + 1) % UI_VISIBILITY_MODES.length];
}

export function cycleVisualMode(current) {
  const idx = VISUAL_MODES.indexOf(current);
  return VISUAL_MODES[(idx + 1) % VISUAL_MODES.length];
}

/**
 * Compute smooth locomotion displacement [dx, dz] from Left Stick (sx, sy) relative to head yaw.
 */
export function computeLocomotionDelta(sx, sy, headYawRad, dtSec, deadzone = 0.2, speedMps = 1.6) {
  const mag = Math.hypot(sx, sy);
  if (mag < deadzone || dtSec <= 0) {
    return [0, 0];
  }
  const norm = Math.min(1, (mag - deadzone) / (1 - deadzone));
  const ux = (sx / mag) * norm;
  const uy = (sy / mag) * norm;

  // In WebXR gamepad axes: sy < 0 is forward, sx > 0 is right.
  const fwdX = -Math.sin(headYawRad);
  const fwdZ = -Math.cos(headYawRad);
  const rightX = Math.cos(headYawRad);
  const rightZ = -Math.sin(headYawRad);

  const forward = -uy;
  const dx = (fwdX * forward + rightX * ux) * speedMps * dtSec;
  const dz = (fwdZ * forward + rightZ * ux) * speedMps * dtSec;
  return [dx, dz];
}

/**
 * Compute discrete ±30° snap-turn angle in radians from Right Stick X with hysteresis latch.
 */
export function computeSnapTurn(rx, wasLatched, stepDeg = 30) {
  if (!wasLatched && Math.abs(rx) >= 0.68) {
    const dir = rx > 0 ? -1 : 1; // Right stick right rotates yaw clockwise (-Y)
    return { deltaRad: (dir * stepDeg * Math.PI) / 180, latched: true };
  }
  if (wasLatched && Math.abs(rx) <= 0.28) {
    return { deltaRad: 0, latched: false };
  }
  return { deltaRad: 0, latched: wasLatched };
}

/**
 * Compute vertical elevator delta from Right Stick Y with deadzone.
 */
export function computeElevatorDelta(ry, dtSec, deadzone = 0.25, speedMps = 1.1) {
  if (Math.abs(ry) < deadzone || dtSec <= 0) return 0;
  const mag = (Math.abs(ry) - deadzone) / (1 - deadzone);
  // Up on stick is negative Y in WebXR axes -> raise rig (+Y).
  return -Math.sign(ry) * mag * speedMps * dtSec;
}

/**
 * Compute continuous 2-hand scaling factor from initial & current controller separation.
 */
export function computeTwoHandScale(initialScale, startDist, currentDist, minScale = 0.35, maxScale = 5.0) {
  if (startDist < 0.04 || currentDist < 0.02) return initialScale;
  const ratio = currentDist / startDist;
  return Math.max(minScale, Math.min(maxScale, initialScale * ratio));
}

/**
 * Compute continuous 2-hand explosion sculpting (`0.0–1.0`) from controller hand separation delta.
 * Spreading hands apart by +0.55 m increases explosion by +100%.
 */
export function computeTwoHandExplode(startFactor, startDist, currentDist, spanMeters = 0.55) {
  const delta = (currentDist - startDist) / spanMeters;
  return Math.max(0, Math.min(1, startFactor + delta));
}

/**
 * Compute observer-relative default positions & yaw angles for the 3-panel curved cockpit:
 * - `nav`: left wing (-38°, eye height)
 * - `ctrl`: lower center console (0°, angled gently up so central 1:1 anatomy stays unobstructed)
 * - `info`: right wing (+38°, eye height)
 */
export function computePanelArcLayout(headPos, headYawRad) {
  const fwdX = -Math.sin(headYawRad);
  const fwdZ = -Math.cos(headYawRad);
  const rightX = Math.cos(headYawRad);
  const rightZ = -Math.sin(headYawRad);

  const place = (angleDeg, radius, dy, pitchRad = 0) => {
    const a = (angleDeg * Math.PI) / 180;
    const localF = Math.cos(a) * radius;
    const localR = Math.sin(a) * radius;
    return {
      pos: [
        headPos[0] + fwdX * localF + rightX * localR,
        headPos[1] + dy,
        headPos[2] + fwdZ * localF + rightZ * localR,
      ],
      yaw: headYawRad - a,
      pitch: pitchRad,
    };
  };

  return {
    nav: place(-38, 1.32, -0.04, 0),
    ctrl: place(0, 1.05, -0.48, -0.42),
    info: place(38, 1.32, -0.04, 0),
  };
}
