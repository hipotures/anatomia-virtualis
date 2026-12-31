//! Reduce Blender bevel curves along their length. Collapsing arbitrary edges
//! of these thin walls can leave just two coincident, opposite-facing sheets.
use super::{IndexedMesh, LodLevel, TissueKind, compact_and_optimize_mesh, quantize_pos};
use glam::Vec3;
use std::collections::BinaryHeap;

const SIDES: usize = 8;
const STRIP: usize = SIDES * 6;
const CAP: usize = (SIDES - 2) * 3;

// A strip in the dump connects two consecutive rings. Verify every quad,
// allowing either diagonal, mirrored winding and swapped triangle order.
fn strip(faces: &[u32]) -> Option<(usize, bool)> {
    let a = *faces.first()?;
    if !a.is_multiple_of(SIDES as u32) || a > u32::MAX - (2 * SIDES) as u32 {
        return None;
    }
    let flip = faces[2] == a + SIDES as u32 || faces[5] == a + SIDES as u32;
    for (i, quad) in faces.as_chunks::<6>().0.iter().enumerate() {
        let mut quad = *quad;
        let x = a + i as u32;
        let y = a + ((i + SIDES - 1) % SIDES) as u32;
        let u = x + SIDES as u32;
        let v = y + SIDES as u32;
        if flip {
            quad.swap(1, 2);
            quad.swap(4, 5);
        }
        if quad[1] != u {
            quad.rotate_left(3);
        }
        if quad != [x, u, v, x, v, y] && quad != [x, u, y, u, v, y] {
            return None;
        }
    }
    Some((a as usize / SIDES, flip))
}

struct Run {
    start: usize,
    end: usize,
    flip: bool,
}

fn layout(walls: &[u32], start: usize, vertex_count: usize) -> Option<Vec<Run>> {
    let mut runs: Vec<Run> = Vec::new();
    let mut next = start;
    for faces in walls.as_chunks::<STRIP>().0 {
        let (ring, flip) = strip(faces)?;
        if let Some(run) = runs.last_mut()
            && ring == run.end
            && flip == run.flip
        {
            run.end += 1;
        } else if ring == next {
            runs.push(Run {
                start: ring,
                end: ring + 1,
                flip,
            });
        } else {
            return None;
        }
        next = ring + 2;
    }
    (walls.len().is_multiple_of(STRIP) && next * SIDES == vertex_count).then_some(runs)
}

struct Ring {
    center: Vec3,
    points: [Vec3; SIDES],
    radius: f32,
}

impl Ring {
    fn collapses(&self, phase: usize) -> bool {
        let packed = |k: usize| self.points[k].to_array().map(quantize_pos);
        let first = packed(phase);
        (phase + 2..SIDES).step_by(2).all(|k| packed(k) == first)
    }

    fn new(coords: &[[f32; 3]; SIDES]) -> Self {
        let points = coords.map(Vec3::from);
        let center = points.iter().sum::<Vec3>() / SIDES as f32;
        let radius = points.iter().map(|p| p.distance(center)).sum::<f32>() / SIDES as f32;
        Self {
            center,
            points,
            radius,
        }
    }

    // Score the entire circumference, including taper and twist, at the
    // centreline projection. Give fine branches a share of the part budget.
    fn error(&self, a: &Self, b: &Self) -> f32 {
        let chord = b.center - a.center;
        let t =
            ((self.center - a.center).dot(chord) / chord.length_squared().max(1e-14)).clamp(0., 1.);
        let deviation = (0..SIDES)
            .map(|k| self.points[k].distance_squared(a.points[k].lerp(b.points[k], t)))
            .fold(0., f32::max);
        deviation / self.radius.clamp(0.0004, 0.001).powi(2)
    }
}

// Budgeted Douglas-Peucker across *all* splines in one structure. Even a
// very short branch keeps both end rings. No endpoints are joined or capped.
fn select(rings: &[Ring], runs: &[Run], target: usize) -> Vec<bool> {
    let mut keep = vec![false; rings.len()];
    let mut candidates = BinaryHeap::new();
    let candidate = |a: usize, b: usize| {
        (a + 1..b)
            .map(|i| {
                let error = rings[i].error(&rings[a], &rings[b]);
                // Positive finite float bits preserve ordering. Tie-break by index.
                (error.to_bits(), i, a, b)
            })
            .max()
    };
    for &Run { start, end, .. } in runs {
        keep[start] = true;
        keep[end] = true;
        candidates.extend(candidate(start, end));
    }
    let mut strips = runs.len();
    while let Some((score, split, start, end)) = candidates.pop() {
        // Allow extra rings on tight bends. Bound longitudinal sampling
        // error at the source vertices to 1–2.5 mm depending on calibre.
        if strips >= target && f32::from_bits(score) <= 2.5 * 2.5 {
            break;
        }
        keep[split] = true;
        strips += 1;
        candidates.extend(candidate(start, split));
        candidates.extend(candidate(split, end));
    }
    keep
}

pub(super) fn reduce(mesh: &IndexedMesh, lod: LodLevel, target_tris: usize) -> Option<IndexedMesh> {
    if mesh.indices.len() < STRIP || !mesh.tri_tissue_ids.windows(2).all(|t| t[0] == t[1]) {
        return None;
    }
    // Blender emits cap polygons first, with their own flat-shaded vertices.
    // Keep those triangles intact and never infer connectivity from proximity.
    let cap_count = mesh
        .indices
        .as_chunks::<CAP>()
        .0
        .iter()
        .enumerate()
        .take_while(|(i, cap)| cap.iter().all(|&v| v as usize / SIDES == *i))
        .count();
    let (caps, walls) = mesh.indices.split_at(cap_count * CAP);
    strip(walls.get(..STRIP)?)?;
    let tid = mesh
        .tri_tissue_ids
        .first()
        .copied()
        .or_else(|| mesh.vertex_tissue.first().map(|v| v[0]))
        .unwrap_or(0);
    let Some(runs) = layout(walls, cap_count, mesh.positions.len()) else {
        // Protect irregular neurovascular junctions. Other meshes (e.g.
        // multi-wall digestive ducts) keep the ordinary simplifier.
        return matches!(
            TissueKind::from_id(tid),
            TissueKind::Nerve
                | TissueKind::Artery
                | TissueKind::Vein
                | TissueKind::PulmonaryArtery
                | TissueKind::PulmonaryVein
        )
        .then(|| mesh.clone());
    };
    let rings: Vec<_> = mesh
        .positions
        .as_chunks::<SIDES>()
        .0
        .iter()
        .map(Ring::new)
        .collect();
    // Sample every other original vertex on fine open curves at LOD1.
    // Keep eight sides at LOD0, around wide lumens and along cap seams.
    let step = if lod == LodLevel::Lod1 && caps.is_empty() && rings.iter().all(|r| r.radius < 0.002)
    {
        2
    } else {
        1
    };
    let strip_tris = 2 * SIDES / step;
    let keep = select(&rings, &runs, (target_tris + strip_tris / 2) / strip_tris);
    let mut indices = caps.to_vec();
    for Run { start, end, flip } in runs {
        // A retinal branch can be narrower than the packing grid. Rotate
        // the four samples together if this saves a collapsed end ring.
        let phase = usize::from(
            step == 2
                && (rings[start].collapses(0) || rings[end].collapses(0))
                && !rings[start].collapses(1)
                && !rings[end].collapses(1),
        );
        let mut a = start * SIDES;
        for ring in (start + 1..=end).filter(|&j| keep[j]) {
            let b = ring * SIDES;
            for k in (phase..SIDES).step_by(step) {
                let j = (k + SIDES - step) % SIDES;
                let [x, y, u, v] = [a + k, a + j, b + k, b + j].map(|i| i as u32);
                if flip {
                    indices.extend([x, v, u, x, y, v]);
                } else {
                    indices.extend([x, u, v, x, v, y]);
                }
            }
            a = b;
        }
    }
    let tissue = if mesh.vertex_tissue.is_empty() {
        vec![[tid, 255, 128, 128]; mesh.positions.len()]
    } else {
        mesh.vertex_tissue.clone()
    };
    let tri_tissue_ids = vec![tid; indices.len() / 3];
    Some(compact_and_optimize_mesh(
        mesh.positions.clone(),
        mesh.normals.clone(),
        tissue,
        mesh.flow.clone(),
        indices,
        tri_tissue_ids,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shard::{filter_single_mesh_degenerates, simplify_for_lod};
    use std::collections::{HashMap, HashSet};

    // A sub-millimetre tube, with independent vertex ranges for each spline.
    fn append(mesh: &mut IndexedMesh, count: usize, center_mm: impl Fn(usize) -> [f32; 2]) {
        for ring in 0..count {
            let [x, y] = center_mm(ring);
            let base = mesh.positions.len() as u32;
            for k in 0..8 {
                let (s, c) = (k as f32 * std::f32::consts::FRAC_PI_4).sin_cos();
                mesh.positions
                    .push([(x + c * 0.4) * 0.001, y * 0.001, s * 0.0004]);
                mesh.normals.push([c, 0., s]);
                mesh.vertex_tissue.push([16, 200, 125, 80]);
                if ring > 0 {
                    let a = base + k - 8;
                    let b = base + (k + 7) % 8 - 8;
                    mesh.indices.extend([a, a + 8, b + 8, a, b + 8, b]);
                    mesh.tri_tissue_ids.extend([16, 16]);
                }
            }
        }
    }

    fn assert_walls(mesh: &IndexedMesh, rims: usize) {
        let mut edges = HashMap::new();
        let mut faces = HashSet::new();
        for &[a, b, c] in mesh.indices.as_chunks::<3>().0 {
            let mut key = [a, b, c];
            key.sort();
            assert!(faces.insert(key));
            for (u, v) in [(a, b), (b, c), (c, a)] {
                let edge = edges.entry((u.min(v), u.max(v))).or_insert(0_u8);
                let bit = if u < v { 1 } else { 2 };
                assert_eq!(*edge & bit, 0);
                *edge |= bit;
            }
        }
        assert_eq!(edges.values().filter(|&&e| e != 3).count(), rims);
        assert_eq!(mesh.tri_tissue_ids, vec![16; faces.len()]);
        assert!(mesh.vertex_tissue.iter().all(|v| *v == [16, 200, 125, 80]));
        assert_eq!(filter_single_mesh_degenerates(mesh).1, 0);
    }

    #[test]
    fn bent_thin_nerve_keeps_its_bend_and_mirrored_winding() {
        let mut source = IndexedMesh::from_pos_nrm_idx(vec![], vec![], vec![]);
        append(&mut source, 21, |i| {
            [10. - (10. - i as f32).abs(), i as f32 * 4.]
        });
        for tri in source.indices.as_chunks_mut::<3>().0 {
            tri.swap(1, 2);
        }
        for (lod, sides) in [(LodLevel::Lod1, 4), (LodLevel::Lod0, 8)] {
            let result = simplify_for_lod(&source, lod);
            assert!(result.indices.len() < source.indices.len());
            assert!(result.positions.iter().any(|p| p[0] > 0.010));
            assert_walls(&result, 2 * sides);
            for &[a, b, c] in result.indices.as_chunks::<3>().0 {
                let [x, y, z] = [a, b, c].map(|i| Vec3::from(result.positions[i as usize]));
                let normal = Vec3::from(result.normals[a as usize]);
                assert!((y - x).cross(z - x).dot(normal) > 0.);
            }
        }
    }

    #[test]
    fn a_sub_grid_rim_uses_the_surviving_samples() {
        let mut source = IndexedMesh::from_pos_nrm_idx(vec![], vec![], vec![]);
        append(&mut source, 6, |i| [0., i as f32]);
        for [x, _, z] in &mut source.positions {
            // Rotated 60 µm radius. Even vertices round to the centre.
            let scale = 0.15 * std::f32::consts::FRAC_1_SQRT_2;
            (*x, *z) = ((*x - *z) * scale, (*x + *z) * scale);
        }
        let result = simplify_for_lod(&source, LodLevel::Lod1);
        assert_walls(&result, 8);
    }

    #[test]
    fn a_tight_turn_can_exceed_the_ratio_target() {
        let mut source = IndexedMesh::from_pos_nrm_idx(vec![], vec![], vec![]);
        append(&mut source, 9, |i| {
            [if i % 2 == 0 { 0. } else { 4. }, i as f32 * 6.]
        });
        let result = simplify_for_lod(&source, LodLevel::Lod1);
        assert_eq!(result.indices.len() / 3, 8 * 8);
        assert_walls(&result, 8);
    }

    #[test]
    fn branches_and_touching_open_ends_stay_separate_even_below_the_floor() {
        let mut source = IndexedMesh::from_pos_nrm_idx(vec![], vec![], vec![]);
        append(&mut source, 4, |i| [0., i as f32]);
        for slope in [-1., 0., 1.] {
            append(&mut source, 4, |i| [slope * i as f32, 3. + i as f32]);
        }
        let result = simplify_for_lod(&source, LodLevel::Lod1);
        assert_walls(&result, 4 * 2 * 4);
        assert_eq!(result.positions.len(), 32);
        assert_eq!(
            result
                .positions
                .iter()
                .filter(|p| (p[1] - 0.003).abs() < 1e-6)
                .count(),
            16
        );
    }

    #[test]
    fn an_irregular_junction_preserves_the_original_surface() {
        let mut source = IndexedMesh::from_pos_nrm_idx(vec![], vec![], vec![]);
        append(&mut source, 10, |i| [0., i as f32]);
        source.indices.extend([0, 2, 4]);
        source.tri_tissue_ids.push(16);
        assert_eq!(simplify_for_lod(&source, LodLevel::Lod1), source);
    }
}
