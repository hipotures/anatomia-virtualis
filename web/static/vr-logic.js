// Pure framework-free VR & quality logic for Desktop and Meta Quest 3 WebXR:
// - Decoupled Desktop vs VR/MR quality policies (prevents 60 Hz desktop DPR auto-degrade)
// - Vsync-aware 72 Hz / 90 Hz rolling frame-budget hysteresis with anti-oscillation backoff
// - Generational LOD queue coordinator (discards stale async shard loads & restores post-drilldown LOD)
// - On-panel A-Z VR search keyboard state
// - Touch Plus locomotion, snap-turn, 2-hand scale, 2-hand explosion, and shortcut cycling
// - Curved 3-panel spatial cockpit layout math

export const FRAME_BUDGET_72HZ_MS = 1000 / 72; // 13.888... ms

export const DESKTOP_QUALITY_PROFILES = Object.freeze({
  native: { id: "native", label: "Native", lod: null },
  high: { id: "high", label: "High", lod: "lod0" },
  balanced: { id: "balanced", label: "Balanced", lod: "lod1" },
});

export const QUALITY_PROFILES = Object.freeze({
  auto: { id: "auto", label: "Auto XR" },
  high: { id: "high", label: "High", dpr: 1.25, lod: "lod0", foveation: 0.75, shaderQuality: 1 },
  balanced: { id: "balanced", label: "Balanced", dpr: 1.0, lod: "lod1", foveation: 0.9, shaderQuality: 0 },
  perf: { id: "perf", label: "Perf", dpr: 0.78, lod: "lod1", foveation: 1.0, shaderQuality: 0 },
});

const BALANCED_TIER = 1;
const AUTO_TIERS = [
  { name: "perf", dpr: 0.85, lod: "lod1", foveation: 1.0, shaderQuality: 0 },
  { name: "balanced", dpr: 1.0, lod: "lod1", foveation: 0.9, shaderQuality: 0 },
  { name: "high", dpr: 1.15, lod: "lod0", foveation: 0.85, shaderQuality: 0 },
];

function computePercentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return sorted[idx];
}

export class QualityController {
  constructor(initialProfile = "auto", options = {}) {
    this.sessionMode = options.sessionMode || "vr"; // "desktop" | "vr" | "mr"
    this.desktopProfile = options.desktopProfile || "native";
    this.desktopUserLod = options.desktopUserLod || "lod1";
    this.desktopDevicePixelRatio = Math.min(2.0, Math.max(0.5, options.devicePixelRatio || 1.0));

    this.profile = QUALITY_PROFILES[initialProfile] ? initialProfile : "auto";
    this.autoTierIndex = BALANCED_TIER; // Start at balanced (LOD1, foveation 0.9) for steady 72Hz on Quest 3
    this.targetRefreshHz = options.targetRefreshHz || 72;
    this.refreshSource = options.refreshSource || "fallback-72hz";

    this.samples = [];
    this.maxSamples = 60;
    this.overBudgetMs = 0;
    this.underBudgetMs = 0;
    this.probeCooldownMs = 0;
    this.probeActiveMs = 0;
    this.lastProbeTier = -1;
    this.startupSkipFrames = 0;

    this.avgFrameMs = 1000 / this.targetRefreshHz;
    this.p50FrameMs = this.avgFrameMs;
    this.p90FrameMs = this.avgFrameMs;
    this.p95FrameMs = this.avgFrameMs;
    this.p99FrameMs = this.avgFrameMs;
    this.longFrameCount = 0;
    this.lateFrameRatio = 0;
  }

  get targetBudgetMs() {
    return 1000 / Math.max(30, this.targetRefreshHz || 72);
  }

  resetWindow({ skipWarmupFrames = 0 } = {}) {
    this.samples = [];
    this.overBudgetMs = 0;
    this.underBudgetMs = 0;
    this.probeActiveMs = 0;
    this.lateFrameRatio = 0;
    this.startupSkipFrames = Math.max(0, skipWarmupFrames);
  }

  setSessionMode(mode, { refreshHz = null, userLod = null, devicePixelRatio = null } = {}) {
    this.sessionMode = mode === "desktop" || mode === "mr" ? mode : "vr";
    if (userLod === "lod0" || userLod === "lod1") {
      this.desktopUserLod = userLod;
    }
    if (Number.isFinite(devicePixelRatio) && devicePixelRatio > 0) {
      this.desktopDevicePixelRatio = Math.min(2.0, Math.max(0.5, devicePixelRatio));
    }
    if (this.sessionMode === "desktop") {
      this.targetRefreshHz = Number.isFinite(refreshHz) && refreshHz >= 30 ? refreshHz : 60;
      this.refreshSource = Number.isFinite(refreshHz) ? "display" : "desktop-default";
    } else if (Number.isFinite(refreshHz) && refreshHz >= 45 && refreshHz <= 144) {
      this.targetRefreshHz = refreshHz;
      this.refreshSource = "xr-session";
    } else {
      this.targetRefreshHz = 72;
      this.refreshSource = "fallback-72hz";
    }
    if (this.sessionMode !== "desktop" && this.profile === "auto") {
      // XR sessions always enter safely at Balanced (LOD1) before probing upward.
      this.autoTierIndex = BALANCED_TIER;
      this.probeCooldownMs = 0;
    }
    this.resetWindow({ skipWarmupFrames: 8 });
    return this.currentSettings();
  }

  setDesktopProfile(profileId, { userLod = null, devicePixelRatio = null } = {}) {
    if (DESKTOP_QUALITY_PROFILES[profileId]) {
      this.desktopProfile = profileId;
    }
    if (userLod === "lod0" || userLod === "lod1") {
      this.desktopUserLod = userLod;
    }
    if (Number.isFinite(devicePixelRatio) && devicePixelRatio > 0) {
      this.desktopDevicePixelRatio = Math.min(2.0, Math.max(0.5, devicePixelRatio));
    }
    return this.currentSettings();
  }

  setProfile(profileId) {
    if (!QUALITY_PROFILES[profileId]) return this.currentSettings();
    this.profile = profileId;
    this.overBudgetMs = 0;
    this.underBudgetMs = 0;
    this.probeCooldownMs = 0;
    this.probeActiveMs = 0;
    if (profileId === "auto") {
      this.autoTierIndex = BALANCED_TIER;
    }
    return this.currentSettings();
  }

  currentSettings() {
    if (this.sessionMode === "desktop") {
      const dp = DESKTOP_QUALITY_PROFILES[this.desktopProfile] || DESKTOP_QUALITY_PROFILES.native;
      return {
        sessionMode: "desktop",
        profile: dp.id,
        tier: dp.id,
        dpr: this.desktopDevicePixelRatio,
        lod: dp.lod || this.desktopUserLod,
        foveation: 0,
        shaderQuality: 1,
        targetRefreshHz: this.targetRefreshHz,
        refreshSource: this.refreshSource,
      };
    }

    if (this.profile === "auto") {
      const tier = AUTO_TIERS[this.autoTierIndex];
      return {
        sessionMode: this.sessionMode,
        profile: "auto",
        tier: tier.name,
        dpr: tier.dpr,
        lod: tier.lod,
        foveation: tier.foveation,
        shaderQuality: tier.shaderQuality,
        targetRefreshHz: this.targetRefreshHz,
        refreshSource: this.refreshSource,
      };
    }

    const p = QUALITY_PROFILES[this.profile];
    return {
      sessionMode: this.sessionMode,
      profile: p.id,
      tier: p.id,
      dpr: p.dpr,
      lod: p.lod,
      foveation: p.foveation,
      shaderQuality: p.shaderQuality,
      targetRefreshHz: this.targetRefreshHz,
      refreshSource: this.refreshSource,
    };
  }

  /**
   * Push one raw frame interval in ms.
   * - Always updates percentile telemetry (p50/p90/p95/p99) after optional warmup skip.
   * - Never auto-downgrades quality in desktop mode (fixes 60 Hz monitor DPR degradation).
   * - In XR `auto` mode, uses late-frame rate + vsync-safe upward probing with anti-oscillation backoff.
   */
  recordFrame(dtMs, { inVr = null } = {}) {
    if (!Number.isFinite(dtMs) || dtMs <= 0 || dtMs > 500) {
      return { changed: false, settings: this.currentSettings() };
    }

    if (inVr === false && this.sessionMode !== "desktop") {
      this.sessionMode = "desktop";
    } else if (inVr === true && this.sessionMode === "desktop") {
      this.sessionMode = "vr";
    }

    if (this.startupSkipFrames > 0) {
      this.startupSkipFrames -= 1;
      return { changed: false, settings: this.currentSettings() };
    }

    const budget = this.targetBudgetMs;
    const lateThreshold = budget * 1.08;
    if (dtMs > budget * 1.35) {
      this.longFrameCount += 1;
    }

    this.samples.push(dtMs);
    if (this.samples.length > this.maxSamples) {
      this.samples.shift();
    }

    let sum = 0;
    let lateCount = 0;
    for (const v of this.samples) {
      sum += v;
      if (v > lateThreshold) lateCount += 1;
    }
    this.avgFrameMs = sum / this.samples.length;
    this.lateFrameRatio = lateCount / this.samples.length;

    const sorted = [...this.samples].sort((a, b) => a - b);
    this.p50FrameMs = computePercentile(sorted, 0.5);
    this.p90FrameMs = computePercentile(sorted, 0.9);
    this.p95FrameMs = computePercentile(sorted, 0.95);
    this.p99FrameMs = computePercentile(sorted, 0.99);

    // Desktop never auto-downgrades DPR or LOD based on 60 Hz display cadence.
    if (this.sessionMode === "desktop") {
      return { changed: false, settings: this.currentSettings() };
    }

    if (this.profile !== "auto" || this.samples.length < 15) {
      return { changed: false, settings: this.currentSettings() };
    }

    if (this.probeCooldownMs > 0) {
      this.probeCooldownMs = Math.max(0, this.probeCooldownMs - dtMs);
    }
    if (this.probeActiveMs > 0) {
      this.probeActiveMs = Math.max(0, this.probeActiveMs - dtMs);
    }

    const isOverBudget =
      this.avgFrameMs > budget * 1.045 ||
      this.p90FrameMs > budget * 1.18 ||
      this.lateFrameRatio > 0.25;

    // Healthy steady-state at XR vsync (e.g., 13.89 ms at 72 Hz or 11.11 ms at 90 Hz)
    // has ~0% late frames even though avgFrameMs ≈ budget; allow conservative upward probe.
    const isCleanHeadroom =
      this.lateFrameRatio <= 0.02 &&
      this.avgFrameMs <= budget * 1.02 &&
      this.p95FrameMs <= budget * 1.07;

    if (isOverBudget) {
      this.overBudgetMs += dtMs;
      this.underBudgetMs = 0;
      const neededMs = this.probeActiveMs > 0 ? 550 : 1200;
      if (this.overBudgetMs >= neededMs && this.autoTierIndex > 0) {
        if (this.probeActiveMs > 0 && this.autoTierIndex === this.lastProbeTier) {
          // Probing upward caused frame drops -> back off with anti-oscillation cooldown.
          this.probeCooldownMs = 15000;
          this.probeActiveMs = 0;
        }
        this.autoTierIndex -= 1;
        this.overBudgetMs = 0;
        this.samples = [];
        return { changed: true, settings: this.currentSettings() };
      }
    } else if (isCleanHeadroom && this.probeCooldownMs <= 0) {
      this.underBudgetMs += dtMs;
      this.overBudgetMs = 0;
      const neededMs = this.avgFrameMs < budget * 0.78 ? 3500 : 4500;
      if (this.underBudgetMs >= neededMs && this.autoTierIndex < AUTO_TIERS.length - 1) {
        this.autoTierIndex += 1;
        this.lastProbeTier = this.autoTierIndex;
        this.probeActiveMs = 2500;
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

// The window frame loop can stop while an immersive session owns the display.
// Release the wait on session end too, so the caller can recheck its generation.
export function waitForLodFrame(session) {
  if (!session) return new Promise((resolve) => window.requestAnimationFrame(resolve));
  return new Promise((resolve, reject) => {
    function done() {
      session.removeEventListener("end", done);
      resolve();
    }
    session.addEventListener("end", done);
    try {
      session.requestAnimationFrame(done);
    } catch (error) {
      session.removeEventListener("end", done);
      if (error.name === "InvalidStateError") resolve();
      else reject(error);
    }
  });
}

/**
 * Single generational LOD coordinator across desktop prefs, XR quality profiles,
 * and temporary Focus Drill-down LOD0 boosts. Prevents race conditions where an
 * older async shard decode overwrites a newer requested LOD.
 */
export class LodQueueCoordinator {
  constructor(systemIds = []) {
    this.systems = new Map();
    this.baseLod = "lod1";
    this.drilldownSystems = new Set();
    this.inspection = new Map();
    this.immersive = false;
    this.focusSystem = this.focusCandidate = null;
    this.generation = 0;
    this.setSystems(systemIds);
  }

  setSystems(systemIds) {
    const next = new Map();
    for (const id of systemIds) {
      const prev = this.systems.get(id);
      next.set(id, prev || { desiredLod: this.baseLod, loadedLod: null, gen: 0, loading: false });
    }
    this.systems = next;
  }

  setBaseLod(lod, inspection = this.inspection, immersive = this.immersive) {
    if (lod !== "lod0" && lod !== "lod1") return [];
    this.baseLod = lod;
    this.inspection = inspection;
    this.immersive = immersive;
    if (immersive || inspection.size || lod !== "lod1") this.focusSystem = this.focusCandidate = null;
    return this._recomputeAllDesired();
  }

  // Only a stable, nearby mobile selection should initiate a high-detail
  // download. Keep a wider exit threshold so a slow pinch cannot oscillate.
  updateFocus(systemId, distance, now) {
    if (this.immersive || this.inspection.size || this.baseLod !== "lod1" || this.drilldownSystems.size) return;
    const near = distance < (this.focusSystem === systemId ? 1.05 : .78);
    const candidate = near && this.systems.has(systemId) ? systemId : null;
    if (candidate !== this.focusCandidate) {
      this.focusCandidate = candidate;
      this.focusSince = now;
    }
    if (candidate === this.focusSystem || now - this.focusSince < 500) return;
    // Avoid stacking a burst of upgrades on top of initial loads or swaps.
    for (const rec of this.systems.values()) if (rec.loading || !rec.loadedLod) return;
    this.focusSystem = candidate;
    return this._recomputeAllDesired();
  }

  enterDrilldown(systemIds, detail = "lod0") {
    this.focusSystem = this.focusCandidate = null;
    this.detail = detail;
    this.drilldownSystems = new Set(systemIds);
    return this._recomputeAllDesired();
  }

  exitDrilldown() {
    this.drilldownSystems.clear();
    return this._recomputeAllDesired();
  }

  _desiredFor(systemId) {
    const inspection = this.inspection.get(systemId);
    if (inspection && (!this.immersive || this.drilldownSystems.has(systemId))) return inspection;
    if (this.drilldownSystems.has(systemId)) return this.detail;
    return systemId === this.focusSystem ? "lod0" : this.baseLod;
  }

  _recomputeAllDesired() {
    const work = [];
    for (const [id, rec] of this.systems.entries()) {
      const target = this._desiredFor(id);
      if (rec.desiredLod === target && (rec.loading || rec.loadedLod === target)) continue;
      rec.desiredLod = target;
      rec.gen = ++this.generation;
      rec.loading = rec.loadedLod !== target;
      if (rec.loading) work.push({ systemId: id, lod: target, gen: rec.gen });
    }
    return work;
  }

  /**
   * Commit an async shard load only if its generation matches the latest request for `systemId`.
   * Returns `true` if accepted, `false` if stale and must be discarded.
   */
  commitLoaded(systemId, lod, gen) {
    const rec = this.systems.get(systemId);
    if (!rec) return false;
    if (rec.gen !== gen || rec.desiredLod !== lod) {
      return false;
    }
    rec.loadedLod = lod;
    rec.loading = false;
    return true;
  }

  markFailed(systemId, gen) {
    const rec = this.systems.get(systemId);
    if (rec && rec.gen === gen) {
      rec.loading = false;
    }
  }

  snapshot() {
    const out = {};
    for (const [id, rec] of this.systems.entries()) {
      out[id] = { desiredLod: rec.desiredLod, loadedLod: rec.loadedLod, loading: rec.loading };
    }
    return out;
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
 * Compute smooth horizontal orbit angle delta (radians around +Y) from Right Stick X
 * to orbit the viewer around the human anatomy model's vertical center axis.
 * Positive stick X (right) -> positive angle (+Y CCW -> moves viewer right around model).
 */
export function computeOrbitYawDelta(rx, dtSec, deadzone = 0.22, speedRadPerSec = 1.25) {
  if (Math.abs(rx) < deadzone || dtSec <= 0) return 0;
  const mag = (Math.abs(rx) - deadzone) / (1 - deadzone);
  return Math.sign(rx) * mag * speedRadPerSec * dtSec;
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

export const HEIGHT_PRESETS = Object.freeze({
  "1.65": 1.65,
  "1.75": 1.75,
  "1.85": 1.85,
  raw: null,
});

export const HEIGHT_PRESET_ORDER = Object.freeze(["1.65", "1.75", "1.85", "raw"]);

export function cycleHeightPreset(current) {
  const idx = HEIGHT_PRESET_ORDER.indexOf(String(current));
  return HEIGHT_PRESET_ORDER[(idx + 1) % HEIGHT_PRESET_ORDER.length];
}

/**
 * Compute the canonical anatomical pivot strictly from the skeletal system bounding box
 * (falling back to full-body symmetric bounds if skeleton is absent) and the full-body
 * lowest foot vertex (`minY`) so yaw rotation always pivots through the body's central
 * vertical axis (head -> spine -> pelvis -> midpoint between feet) with soles at `y = 0`.
 */
export function computeCanonicalAnatomyPivot(structures) {
  let fullMinX = Infinity, fullMinY = Infinity, fullMinZ = Infinity;
  let fullMaxX = -Infinity, fullMaxY = -Infinity, fullMaxZ = -Infinity;
  let skelMinX = Infinity, skelMinZ = Infinity;
  let skelMaxX = -Infinity, skelMaxZ = -Infinity;
  let hasSkeletal = false;

  for (const s of structures || []) {
    if (!s?.bbox_min || !s?.bbox_max) continue;
    const mn = s.bbox_min;
    const mx = s.bbox_max;
    if (mn[0] < fullMinX) fullMinX = mn[0];
    if (mn[1] < fullMinY) fullMinY = mn[1];
    if (mn[2] < fullMinZ) fullMinZ = mn[2];
    if (mx[0] > fullMaxX) fullMaxX = mx[0];
    if (mx[1] > fullMaxY) fullMaxY = mx[1];
    if (mx[2] > fullMaxZ) fullMaxZ = mx[2];

    if (s.system_id === "skeletal") {
      hasSkeletal = true;
      if (mn[0] < skelMinX) skelMinX = mn[0];
      if (mn[2] < skelMinZ) skelMinZ = mn[2];
      if (mx[0] > skelMaxX) skelMaxX = mx[0];
      if (mx[2] > skelMaxZ) skelMaxZ = mx[2];
    }
  }

  if (!Number.isFinite(fullMinY)) {
    return { pivotX: 0, pivotY: 0, pivotZ: 0, rawHeight: 1.7041, fullMinY: 0, fullMaxY: 1.7041 };
  }

  const pivotX = hasSkeletal ? 0.5 * (skelMinX + skelMaxX) : 0.5 * (fullMinX + fullMaxX);
  const pivotZ = hasSkeletal ? 0.5 * (skelMinZ + skelMaxZ) : 0.5 * (fullMinZ + fullMaxZ);
  const pivotY = fullMinY;
  const rawHeight = Math.max(0.2, fullMaxY - fullMinY);
  return { pivotX, pivotY, pivotZ, rawHeight, fullMinY, fullMaxY };
}

/**
 * Compute uniform height normalization factor so default `1:1` standing height equals
 * `1.75 m` (or user-selected `1.65 m` / `1.85 m` / `raw`).
 */
export function computeHeightNormalizationScale(rawHeight, heightPreset = "1.75") {
  const safeRaw = Number.isFinite(rawHeight) && rawHeight > 0.2 ? rawHeight : 1.7041;
  const target = HEIGHT_PRESETS[String(heightPreset)] ?? null;
  if (!target) {
    return { scale: 1.0, heightMeters: safeRaw };
  }
  return { scale: target / safeRaw, heightMeters: target };
}

/**
 * Compute an upright 1:1 floor-grounded pose `distanceM` directly in front of the viewer's
 * horizontal gaze, facing the viewer (+Z front rotated to look toward viewer), with the
 * model's lowest foot vertex (`minFootLocalY`) resting exactly on calibrated physical floor `floorYOffset`.
 */
export function computeFloorStandingPose(
  headPos,
  headYawRad,
  distanceM = 1.5,
  minFootLocalY = 0,
  scale = 1.0,
  floorYOffset = 0
) {
  const s = Math.max(0.25, Number(scale) || 1.0);
  const d = Math.max(0.6, Number(distanceM) || 1.5);
  const fwdX = -Math.sin(headYawRad || 0);
  const fwdZ = -Math.cos(headYawRad || 0);
  const hx = Number(headPos?.[0]) || 0;
  const hz = Number(headPos?.[2]) || 0;
  const floorY = (Number(floorYOffset) || 0) - (Number(minFootLocalY) || 0) * s;
  return {
    pos: [hx + fwdX * d, floorY, hz + fwdZ * d],
    yaw: headYawRad || 0,
    scale: s,
  };
}

/**
 * Clamp a world-space standing model position so its lowest foot vertex never sinks below
 * calibrated physical floor `y = floorYOffset`, while allowing lifting freely above the floor.
 * When `snapOnRelease` is true and feet are within `snapThresholdM` (default 12 cm) of the floor,
 * magnetically snaps the model cleanly onto the floor.
 */
export function clampModelPoseToFloor(
  pos,
  scale = 1.0,
  { minFootLocalY = 0, floorYOffset = 0, snapOnRelease = false, snapThresholdM = 0.12 } = {}
) {
  const s = Math.max(0.1, Number(scale) || 1.0);
  const floorY = (Number(floorYOffset) || 0) - (Number(minFootLocalY) || 0) * s;
  let y = Number(pos?.[1]) || 0;
  let clamped = false;
  let snapped = false;
  if (y < floorY) {
    y = floorY;
    clamped = true;
  } else if (snapOnRelease && y - floorY <= snapThresholdM) {
    y = floorY;
    snapped = true;
  }
  return {
    pos: [Number(pos?.[0]) || 0, y, Number(pos?.[2]) || 0],
    clamped,
    snapped,
  };
}

/**
 * Compute a world-space cutting plane from a right-hand sword-swipe gesture across the body.
 * Returns `{ normal: [nx, ny, nz], point: [px, py, pz], swipeLength }` or `null` if the stroke
 * is too short, degenerate, or misses the body volume.
 */
export function computeSwipeCutPlane(startPt, endPt, rayDir, bodyCenter, bodyScale = 1.0) {
  const s = Math.max(0.35, Number(bodyScale) || 1.0);
  const sx = endPt[0] - startPt[0];
  const sy = endPt[1] - startPt[1];
  const sz = endPt[2] - startPt[2];
  const swipeLen = Math.hypot(sx, sy, sz);
  if (swipeLen < 0.14 * Math.max(0.5, s)) return null;

  const rLen = Math.hypot(rayDir[0], rayDir[1], rayDir[2]);
  if (rLen < 1e-5) return null;
  const rx = rayDir[0] / rLen;
  const ry = rayDir[1] / rLen;
  const rz = rayDir[2] / rLen;

  // Plane normal = normalize(swipe x rayDir)
  let nx = sy * rz - sz * ry;
  let ny = sz * rx - sx * rz;
  let nz = sx * ry - sy * rx;
  const nLen = Math.hypot(nx, ny, nz);
  if (nLen < 1e-4) return null;
  nx /= nLen;
  ny /= nLen;
  nz /= nLen;

  const mx = 0.5 * (startPt[0] + endPt[0]);
  const my = 0.5 * (startPt[1] + endPt[1]);
  const mz = 0.5 * (startPt[2] + endPt[2]);

  // Verify the plane actually passes through the body envelope around bodyCenter
  const bx = bodyCenter[0];
  const by = bodyCenter[1];
  const bz = bodyCenter[2];
  const planeDist = Math.abs((bx - mx) * nx + (by - my) * ny + (bz - mz) * nz);
  if (planeDist > 0.92 * s) return null;

  // Verify the finite swipe segment itself sweeps near the body (prevents accidental cuts in corner)
  const swipeLenSq = swipeLen * swipeLen;
  const tRaw = ((bx - startPt[0]) * sx + (by - startPt[1]) * sy + (bz - startPt[2]) * sz) / swipeLenSq;
  const t = Math.max(0, Math.min(1, tRaw));
  const cx = startPt[0] + sx * t;
  const cy = startPt[1] + sy * t;
  const cz = startPt[2] + sz * t;
  const horizDist = Math.hypot(cx - bx, cz - bz);
  const vertDist = Math.abs(cy - by);
  if (horizDist > 0.72 * s || vertDist > 0.98 * s) return null;

  return {
    normal: [nx, ny, nz],
    point: [mx, my, mz],
    swipeLength: swipeLen,
  };
}

/**
 * Compute observer-relative default positions & yaw angles for the 3-panel curved cockpit:
 * - `nav`: left wing (-40°, eye height)
 * - `ctrl`: lower angled console (0°, lowered below abdomen/pelvis sightline)
 * - `info`: right wing (+40°, eye height)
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
    nav: place(-40, 1.36, -0.04, 0),
    ctrl: place(0, 1.06, -0.58, -0.52),
    info: place(40, 1.36, -0.04, 0),
  };
}

/**
 * Choose a wall-free MR placement for the standing body. `clearanceFn(yawRad)` returns the
 * horizontal distance (meters) from the viewer to the nearest real obstacle (wall/furniture
 * from WebXR room mesh/planes) along that yaw, or `Infinity` if nothing was detected.
 * Prefers the current gaze yaw at `preferredM`; pulls the body closer if a wall is near;
 * if the gaze direction is too cramped, tries alternate yaws and picks the most open one.
 * Returns `{ yaw, distanceM, adjusted }`.
 */
export function chooseClearMrPlacement(
  headYawRad,
  clearanceFn,
  { preferredM = 1.5, minM = 0.8, bodyRadiusM = 0.35, marginM = 0.1 } = {}
) {
  const baseYaw = Number(headYawRad) || 0;
  const need = bodyRadiusM + marginM;
  const fitDistance = (clear) => {
    if (!Number.isFinite(clear)) return preferredM;
    return Math.min(preferredM, clear - need);
  };
  const offsets = [0, Math.PI / 6, -Math.PI / 6, Math.PI / 3, -Math.PI / 3, Math.PI / 2, -Math.PI / 2, Math.PI];
  let best = null;
  for (const off of offsets) {
    const yaw = baseYaw + off;
    const clear = Number(clearanceFn?.(yaw));
    const d = fitDistance(Number.isNaN(clear) ? Infinity : clear);
    if (d >= minM) {
      // The gaze direction (or the closest-to-gaze alternative) that fits wins immediately.
      return { yaw, distanceM: d, adjusted: off !== 0 || d < preferredM };
    }
    if (!best || d > best.distanceM) best = { yaw, distanceM: d };
  }
  // Nothing fits at minM: use the most open direction, never closer than 0.6 m.
  return { yaw: best.yaw, distanceM: Math.max(0.6, best.distanceM), adjusted: true };
}
