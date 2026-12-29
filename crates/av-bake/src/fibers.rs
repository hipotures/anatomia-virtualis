//! Illustrative fiber flow on the unsplit surface. Each end uses its whole
//! attachment footprint so a broad origin can converge on a narrow insertion.
use crate::{ExtractedGlbMesh, attachments, shard::IndexedMesh};
use av_core::schema::SurfaceInput;
use glam::Vec3;
use std::collections::{BTreeMap, HashMap};

#[derive(Default)]
pub struct Ends([Vec<Vec3>; 2]);

pub fn footprints(
    inputs: &BTreeMap<String, SurfaceInput>,
    geometry: &HashMap<String, ExtractedGlbMesh>,
) -> anyhow::Result<HashMap<String, Ends>> {
    let mut ends = HashMap::<String, Ends>::new();
    for (name, input) in inputs {
        if input.collection != attachments::PATCHES {
            continue;
        }
        let source = geometry
            .get(name)
            .ok_or_else(|| anyhow::anyhow!("Missing patch geometry: {name}"))?;
        let Some((_, origin)) = attachments::patch(name) else {
            continue;
        };
        for muscle in &input.muscles {
            ends.entry(muscle.clone()).or_default().0[usize::from(!origin)]
                .extend(source.mesh.positions.iter().copied().map(Vec3::from));
        }
    }
    Ok(ends)
}

fn tangent(v: Vec3, n: Vec3) -> Vec3 {
    (v - n * n.dot(v)).normalize_or_zero()
}

/// Relax the relative distance field with fixed terminal bands. Unmatched
/// muscles start from the PCA coordinate. Isolated vertices stay finite.
pub fn calculate(mesh: &mut IndexedMesh, axis: [f32; 3], ends: Option<&Ends>) {
    if !mesh.tri_tissue_ids.iter().any(|id| matches!(id, 1 | 2)) {
        return;
    }
    let points: Vec<_> = mesh.positions.iter().copied().map(Vec3::from).collect();
    let mut adjacent = vec![Vec::new(); points.len()];
    let mut tendon = vec![0f32; points.len()];
    let mut counts = vec![0u32; points.len()];
    for (face, &id) in mesh
        .indices
        .as_chunks::<3>()
        .0
        .iter()
        .zip(&mesh.tri_tissue_ids)
    {
        for j in 0..3 {
            let i = face[j] as usize;
            adjacent[i].extend([face[(j + 1) % 3] as usize, face[(j + 2) % 3] as usize]);
            tendon[i] += f32::from(id == 2);
            counts[i] += 1;
        }
    }
    for (i, ring) in adjacent.iter_mut().enumerate() {
        ring.sort_unstable();
        ring.dedup();
        tendon[i] /= counts[i].max(1) as f32;
    }
    let paired = ends.filter(|e| e.0.iter().all(|pts| !pts.is_empty()));
    let mut field: Vec<_> = points
        .iter()
        .enumerate()
        .map(|(i, &p)| {
            if let Some(e) = paired {
                let [a, b] = e.0.each_ref().map(|set| {
                    set.iter()
                        .map(|&q| q.distance_squared(p))
                        .fold(f32::INFINITY, f32::min)
                        .sqrt()
                });
                a / (a + b).max(1e-8)
            } else {
                mesh.vertex_tissue[i][3] as f32 / 255.
            }
        })
        .collect();
    let lo = field.iter().copied().fold(1., f32::min);
    let hi = field.iter().copied().fold(0., f32::max);
    let mut next = field.clone();
    for _ in 0..48 {
        for (i, ring) in adjacent.iter().enumerate() {
            if ring.is_empty()
                || field[i] <= lo + 0.035 * (hi - lo)
                || field[i] >= hi - 0.035 * (hi - lo)
            {
                continue;
            }
            let mean = ring.iter().map(|&j| field[j]).sum::<f32>() / ring.len() as f32;
            next[i] = field[i] * 0.25 + mean * 0.75;
        }
        std::mem::swap(&mut field, &mut next);
    }
    let mut gradients = vec![Vec3::ZERO; points.len()];
    for face in mesh.indices.as_chunks::<3>().0 {
        let [a, b, c] = face.map(|v| v as usize);
        let x = points[b] - points[a];
        let y = points[c] - points[a];
        let n = x.cross(y).normalize_or_zero();
        // Twice the area times the piecewise-linear surface gradient.
        let g = y.cross(n) * (field[b] - field[a]) + n.cross(x) * (field[c] - field[a]);
        for i in [a, b, c] {
            gradients[i] += g;
        }
    }
    mesh.flow = adjacent
        .iter()
        .enumerate()
        .map(|(i, ring)| {
            let n = Vec3::from(mesh.normals[i]).normalize_or_zero();
            let sum = ring.iter().fold(gradients[i], |v, &j| v + gradients[j]);
            let mut dir = tangent(sum, n);
            if dir == Vec3::ZERO {
                dir = tangent(axis.into(), n)
            }
            if dir == Vec3::ZERO {
                dir = tangent(if n.x.abs() < 0.8 { Vec3::X } else { Vec3::Y }, n)
            }
            let blend = (tendon[i] * 2. + ring.iter().map(|&j| tendon[j]).sum::<f32>())
                / (ring.len() + 2) as f32;
            dir.extend(blend)
                .to_array()
                .map(|v| (v * 127.).round() as i8)
        })
        .collect();
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn patches_override_pca_and_survive_reordering() {
        let mut mesh = IndexedMesh::from_pos_nrm_idx(
            vec![[0., 0., 0.], [1., 0., 0.], [0., 1., 0.], [1., 1., 0.]],
            vec![[0., 0., 1.]; 4],
            vec![0, 1, 2, 1, 3, 2],
        );
        mesh.tri_tissue_ids = vec![1, 2];
        crate::shard::analyze_and_populate_surface_attributes(&mut mesh);
        let ends = Ends([
            vec![Vec3::ZERO, Vec3::X],
            vec![Vec3::Y, Vec3::ONE - Vec3::Z],
        ]);
        calculate(&mut mesh, Vec3::X.into(), Some(&ends));
        let out = crate::shard::simplify_for_lod(&mesh, av_core::schema::LodLevel::Lod1);
        assert_eq!(out.flow.len(), 6);
        for f in out.flow {
            assert_eq!(f[..3], [0, 127, 0]);
            assert!(f[3] > 0 && f[3] < 127);
        }
    }
}
