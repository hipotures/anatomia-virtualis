// Room boundary constraints for enclosed environments ("theatrum" and "lab").
// Open environments ("studio" and MR passthrough) return null bounds so the camera
// remains completely unconstrained (including looking upward from below y = 0).

const PITCH_EPS = 0.001;
const HALF_PI_CLAMP = Math.PI / 2 - PITCH_EPS;

/**
 * Return architectural camera bounds for enclosed environments ("theatrum" and "lab"),
 * or `null` for open/unbounded modes ("studio", MR passthrough).
 *
 * Dimensions match the procedural room geometry in `theatrum.js` and `lighting.js`,
 * inset by a safety clearance (>= camera near plane 0.05 m) so the camera never goes
 * below the floor, above the ceiling, or behind the room walls.
 */
export function getEnvironmentCameraBounds(
  env,
  { passthroughActive = false, center = [0, 0, 0] } = {}
) {
  if (passthroughActive) return null;
  const cx = center[0] || 0;
  const cy = center[1] || 0;
  const cz = center[2] || 0;

  if (env === "theatrum") {
    // TheatrumAnatomicum: stone pit floor at y = -0.008 (dais top -0.001),
    // cylindrical rotunda wall at R = 8.35 (windows at 8.16, cornice at 8.05),
    // ceiling at y = 7.10.
    return {
      shape: "cylinder",
      center: [cx, cy, cz],
      maxRadius: 7.95,
      targetMaxRadius: 7.7,
      minY: cy + 0.08,
      maxY: cy + 6.85,
      minTargetY: cy + 0.08,
      maxTargetY: cy + 6.6,
    };
  }

  if (env === "lab") {
    // buildLab: floor top at y = -0.001 (grid at 0.001), ceiling at y = 3.95 (lights 3.895),
    // side walls at x = ±4.45 (wall panels ±4.395), back wall at z = -3.95 (monitor -3.835),
    // open front floor/ceiling/side-wall boundary at z = +5.0.
    return {
      shape: "box",
      center: [cx, cy, cz],
      minX: cx - 4.18,
      maxX: cx + 4.18,
      minY: cy + 0.08,
      maxY: cy + 3.75,
      minZ: cz - 3.65,
      maxZ: cz + 4.78,
      targetMinX: cx - 3.93,
      targetMaxX: cx + 3.93,
      minTargetY: cy + 0.08,
      maxTargetY: cy + 3.55,
      targetMinZ: cz - 3.4,
      targetMaxZ: cz + 4.53,
    };
  }

  return null;
}

/**
 * Clamp a 3D point `[x, y, z]` into `bounds`.
 * When `forTarget` is true, uses the inner target margin so orbit rays starting at
 * the target always have at least 0.25 m of clearance to any wall.
 */
export function clampPointToBounds(point, bounds, { forTarget = false } = {}) {
  let x = point[0];
  let y = point[1];
  let z = point[2];
  if (!bounds) return [x, y, z];

  const minY = forTarget ? bounds.minTargetY : bounds.minY;
  const maxY = forTarget ? bounds.maxTargetY : bounds.maxY;
  y = Math.max(minY, Math.min(maxY, y));

  if (bounds.shape === "box") {
    const minX = forTarget ? bounds.targetMinX : bounds.minX;
    const maxX = forTarget ? bounds.targetMaxX : bounds.maxX;
    const minZ = forTarget ? bounds.targetMinZ : bounds.minZ;
    const maxZ = forTarget ? bounds.targetMaxZ : bounds.maxZ;
    x = Math.max(minX, Math.min(maxX, x));
    z = Math.max(minZ, Math.min(maxZ, z));
    return [x, y, z];
  }

  if (bounds.shape === "cylinder") {
    const maxR = forTarget ? bounds.targetMaxRadius : bounds.maxRadius;
    const dx = x - bounds.center[0];
    const dz = z - bounds.center[2];
    const r = Math.hypot(dx, dz);
    if (r > maxR && r > 1e-9) {
      const s = maxR / r;
      x = bounds.center[0] + dx * s;
      z = bounds.center[2] + dz * s;
    }
    return [x, y, z];
  }

  return [x, y, z];
}

/**
 * Clamp orbit pitch so `targetY + distance * sin(pitch)` stays inside `[bounds.minY, bounds.maxY]`.
 */
export function clampPitchToVerticalBounds(targetY, pitch, distance, bounds) {
  if (!bounds || distance <= 1e-6) return pitch;
  const sinMin = Math.max(-1, Math.min(1, (bounds.minY - targetY) / distance));
  const sinMax = Math.max(-1, Math.min(1, (bounds.maxY - targetY) / distance));
  const minPitch = Math.max(-HALF_PI_CLAMP, Math.asin(sinMin));
  const maxPitch = Math.min(HALF_PI_CLAMP, Math.asin(sinMax));
  if (minPitch >= maxPitch) return minPitch;
  return Math.max(minPitch, Math.min(maxPitch, pitch));
}

/**
 * Compute the maximum ray distance from `target` along spherical direction `(yaw, pitch)`
 * before intersecting the horizontal room walls of `bounds`.
 */
export function maxOrbitDistanceToWalls(target, yaw, pitch, bounds) {
  if (!bounds) return Infinity;
  const cp = Math.cos(pitch);
  const dx = cp * Math.sin(yaw);
  const dz = cp * Math.cos(yaw);

  if (bounds.shape === "box") {
    let tMax = Infinity;
    if (dx > 1e-7) tMax = Math.min(tMax, (bounds.maxX - target[0]) / dx);
    else if (dx < -1e-7) tMax = Math.min(tMax, (bounds.minX - target[0]) / dx);
    if (dz > 1e-7) tMax = Math.min(tMax, (bounds.maxZ - target[2]) / dz);
    else if (dz < -1e-7) tMax = Math.min(tMax, (bounds.minZ - target[2]) / dz);
    return Math.max(0, tMax);
  }

  if (bounds.shape === "cylinder") {
    const a = dx * dx + dz * dz;
    if (a < 1e-9) return Infinity;
    const ox = target[0] - bounds.center[0];
    const oz = target[2] - bounds.center[2];
    const r = bounds.maxRadius;
    const c = ox * ox + oz * oz - r * r;
    if (c >= 0) return 0;
    const b = ox * dx + oz * dz;
    const disc = Math.max(0, b * b - a * c);
    return Math.max(0, (-b + Math.sqrt(disc)) / a);
  }

  return Infinity;
}

/**
 * Constrain a desktop orbit pose `(target, yaw, pitch, distance)` to stay strictly inside `bounds`.
 * - Target is clamped inside the room with wall clearance.
 * - Pitch is clamped against floor & ceiling so vertical drags stop cleanly without dead zones.
 * - Effective boom distance is shortened along the view ray if it would pass behind a wall.
 */
export function constrainOrbitPose(target, yaw, pitch, distance, bounds) {
  if (!bounds) {
    const cp = Math.cos(pitch);
    return {
      target: [target[0], target[1], target[2]],
      yaw,
      pitch,
      distance,
      maxWallDistance: Infinity,
      eye: [
        target[0] + distance * cp * Math.sin(yaw),
        target[1] + distance * Math.sin(pitch),
        target[2] + distance * cp * Math.cos(yaw),
      ],
    };
  }

  const clampedTarget = clampPointToBounds(target, bounds, { forTarget: true });
  const initialWallMax = maxOrbitDistanceToWalls(clampedTarget, yaw, pitch, bounds);
  const d0 = Math.max(0.05, Math.min(distance, initialWallMax));
  const clampedPitch = clampPitchToVerticalBounds(clampedTarget[1], pitch, d0, bounds);
  const maxWallDistance = maxOrbitDistanceToWalls(clampedTarget, yaw, clampedPitch, bounds);
  const effectiveDistance = Math.min(distance, maxWallDistance);

  const cp = Math.cos(clampedPitch);
  const rawEye = [
    clampedTarget[0] + effectiveDistance * cp * Math.sin(yaw),
    clampedTarget[1] + effectiveDistance * Math.sin(clampedPitch),
    clampedTarget[2] + effectiveDistance * cp * Math.cos(yaw),
  ];
  const eye = clampPointToBounds(rawEye, bounds);

  return {
    target: clampedTarget,
    yaw,
    pitch: clampedPitch,
    distance: effectiveDistance,
    maxWallDistance,
    eye,
  };
}
