//! Deterministic two-stage anatomical explosion vector computation.
//!
//! Combines:
//! 1. An axial/regional directional bias so anterior structures (sternum, ribs, viscera)
//!    separate forward/outward instead of colliding through the vertebral column.
//! 2. A local radial offset from the region centroid scaled by layer depth.
//! 3. A local-frame vector for Focus Drill-down inspection.

use crate::schema::RegionId;

/// Inputs needed to compute global and local explosion vectors for one structure.
#[derive(Debug, Clone, Copy)]
pub struct ExplosionInput<'a> {
    pub system_id: &'a str,
    pub region_id: RegionId,
    pub centroid: [f32; 3],
    pub region_centroid: [f32; 3],
    pub layer_depth: u8,
}

/// Precomputed explosion displacements at `t = 1.0` (meters).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ExplosionVectors {
    pub global: [f32; 3],
    pub local: [f32; 3],
}

/// Compute deterministic `explode_global` and `explode_local` vectors in meters.
///
/// Coordinate convention (glTF / Three.js right-handed Y-up, meters, feet at `y = 0`):
/// - `+X`: anatomical left (viewer's right when facing anterior)
/// - `+Y`: superior (up)
/// - `+Z`: anterior (forward)
pub fn compute_explosion_vectors(input: ExplosionInput<'_>) -> ExplosionVectors {
    let delta = [
        input.centroid[0] - input.region_centroid[0],
        input.centroid[1] - input.region_centroid[1],
        input.centroid[2] - input.region_centroid[2],
    ];
    let radial = normalize_or_default(delta, [0.0, 0.0, 1.0]);

    let regional_bias = match input.region_id {
        RegionId::Head => [0.0, 0.25, 0.15],
        RegionId::Neck => [0.0, 0.10, 0.15],
        RegionId::Thorax => [0.0, 0.04, 0.25],
        RegionId::Abdomen => [0.0, -0.02, 0.28],
        RegionId::Pelvis => [0.0, -0.10, 0.18],
        RegionId::UpperLimb => [radial[0].signum() * 0.30, 0.0, 0.08],
        RegionId::LowerLimb => [radial[0].signum() * 0.22, -0.08, 0.08],
        RegionId::Unspecified => [0.0, 0.0, 0.12],
    };

    let system_bias = match input.system_id {
        "skeletal" => [0.0, 0.0, -0.05],
        "visceral" => [0.0, 0.0, 0.22],
        "vascular" => [0.0, 0.03, 0.14],
        "nervous" => [0.0, 0.06, -0.08],
        "muscular" => [0.0, 0.0, 0.16],
        "connective" => [0.0, 0.0, 0.10],
        _ => [0.0, 0.0, 0.08],
    };

    // Deeper layers move less than superficial layers (`layer_depth` 0 = deepest).
    let layer_scale = 0.18 + f32::from(input.layer_depth) * 0.12;

    let global = [
        regional_bias[0] + system_bias[0] + radial[0] * layer_scale,
        regional_bias[1] + system_bias[1] + radial[1] * layer_scale,
        regional_bias[2] + system_bias[2] + radial[2] * layer_scale,
    ];

    let local_scale = 0.14 + f32::from(input.layer_depth) * 0.06;
    let local = [
        radial[0] * local_scale,
        radial[1] * local_scale,
        radial[2] * local_scale,
    ];

    ExplosionVectors { global, local }
}

fn normalize_or_default(v: [f32; 3], fallback: [f32; 3]) -> [f32; 3] {
    let len_sq = v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
    if len_sq < 1e-8 {
        return fallback;
    }
    let inv = len_sq.sqrt().recip();
    [v[0] * inv, v[1] * inv, v[2] * inv]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn anterior_sternum_moves_forward_while_deep_spine_stays_posterior() {
        let thorax_center = [0.0, 1.25, 0.0];
        let sternum = compute_explosion_vectors(ExplosionInput {
            system_id: "skeletal",
            region_id: RegionId::Thorax,
            centroid: [0.0, 1.26, 0.10],
            region_centroid: thorax_center,
            layer_depth: 2,
        });
        let vertebra = compute_explosion_vectors(ExplosionInput {
            system_id: "skeletal",
            region_id: RegionId::Thorax,
            centroid: [0.0, 1.25, -0.09],
            region_centroid: thorax_center,
            layer_depth: 0,
        });

        assert!(
            sternum.global[2] > 0.4,
            "sternum should move anteriorly (+Z), got {:?}",
            sternum.global
        );
        assert!(
            vertebra.global[2] < sternum.global[2] - 0.3,
            "vertebra should separate behind sternum, got {:?}",
            vertebra.global
        );
    }
}
