//! One conforming refinement pass on coarse curved edges before reduction.
//! Preserve the original vertices, boundaries, source counts and tissue seams.
use crate::shard::IndexedMesh;
use av_core::schema::LodLevel;
use glam::Vec3;
use std::collections::HashMap;

#[derive(Default)]
struct Edge {
    sides: usize,
    limit: f32,
    midpoint: Option<u32>,
}

fn key(a: u32, b: u32) -> (u32, u32) {
    (a.min(b), a.max(b))
}

pub fn refine(src: &IndexedMesh, lod: LodLevel) -> Option<IndexedMesh> {
    let min_length: f32 = match lod {
        LodLevel::Lod0 => 0.006,
        LodLevel::Lod1 => 0.012,
        _ => return None,
    };
    if src.normals.len() != src.positions.len()
        || src.tri_tissue_ids.len() != src.indices.len() / 3
        || !src
            .tri_tissue_ids
            .iter()
            .any(|id| matches!(id, 1 | 2 | 7 | 8 | 20..=22))
    {
        return None;
    }
    let pos = |a: u32| Vec3::from(src.positions[a as usize]);
    let n = |a: u32| Vec3::from(src.normals[a as usize]);
    let mut edges = HashMap::<_, Edge>::new();
    for &[a, b, c] in src.indices.as_chunks::<3>().0 {
        for (i, j, k) in [(a, b, c), (b, c, a), (c, a, b)] {
            let v = pos(j) - pos(i);
            if v.length_squared() < min_length * min_length
                || !(0.25..0.975).contains(&n(i).dot(n(j)))
            {
                continue;
            }
            let edge = edges.entry(key(i, j)).or_insert(Edge {
                limit: 0.0012,
                ..Default::default()
            });
            edge.sides += 1;
            // Keep the displacement small relative to both incident altitudes.
            edge.limit = edge
                .limit
                .min(v.normalize().cross(pos(k) - pos(i)).length() * 0.10);
        }
    }
    edges.retain(|_, e| e.sides == 2 && e.limit >= 0.0001);
    if edges.is_empty() {
        return None;
    }
    let mut out = src.clone();
    out.indices.clear();
    out.tri_tissue_ids.clear();
    for (&tri, &tid) in src
        .indices
        .as_chunks::<3>()
        .0
        .iter()
        .zip(&src.tri_tissue_ids)
    {
        let [a, b, c] = tri;
        let mut faces = [tri; 4];
        let mut len = 1;
        for (u, v) in [(a, b), (b, c), (c, a)] {
            let Some(edge) = edges.get_mut(&key(u, v)) else {
                continue;
            };
            let m = *edge.midpoint.get_or_insert_with(|| {
                let id = out.positions.len() as u32;
                let d = pos(v) - pos(u);
                // Cubic point-normal edge evaluated at t=1/2.
                let offset = (n(v) * d.dot(n(v)) - n(u) * d.dot(n(u))) * 0.125;
                out.positions
                    .push(((pos(u) + pos(v)) * 0.5 + offset.clamp_length_max(edge.limit)).into());
                out.normals.push((n(u) + n(v)).normalize_or_zero().into());
                let (i, j) = (u as usize, v as usize);
                if !src.vertex_tissue.is_empty() {
                    let mut data = std::array::from_fn(|k| {
                        src.vertex_tissue[i][k].midpoint(src.vertex_tissue[j][k])
                    });
                    data[0] = tid;
                    out.vertex_tissue.push(data);
                }
                if !src.flow.is_empty() {
                    let (l, r) = (src.flow[i], src.flow[j]);
                    let mut dir = std::array::from_fn(|k| l[k].midpoint(r[k]));
                    if dir[..3] == [0, 0, 0] {
                        dir = l
                    }
                    out.flow.push(dir);
                }
                id
            });
            for k in 0..len {
                let t = faces[k];
                if let Some(p) = (0..3).find(|&p| t[p] == u && t[(p + 1) % 3] == v) {
                    let third = t[(p + 2) % 3];
                    faces[k] = [u, m, third];
                    faces[len] = [m, v, third];
                    len += 1;
                    break;
                }
            }
        }
        out.indices.extend_from_slice(faces[..len].as_flattened());
        out.tri_tissue_ids.extend(std::iter::repeat_n(tid, len));
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn curved_diagonal_has_one_midpoint_and_preserves_winding() {
        let mut m = IndexedMesh::from_pos_nrm_idx(
            vec![
                [0., 0., 0.],
                [0.02, 0., 0.],
                [0., 0.02, 0.],
                [0.02, 0.02, 0.],
            ],
            vec![[0., 0., 1.], [0.6, 0., 0.8], [-0.6, 0., 0.8], [0., 0., 1.]],
            vec![0, 1, 2, 1, 3, 2],
        );
        m.tri_tissue_ids = vec![7, 8];
        let out = refine(&m, LodLevel::Lod0).unwrap();
        assert_eq!(out.positions.len(), 5);
        assert!(out.positions[4][2] > 0.);
        assert_eq!(out.tri_tissue_ids, [7, 7, 8, 8]);
        for t in out.indices.as_chunks::<3>().0 {
            assert!(t.contains(&4));
            let [a, b, c] = t.map(|i| Vec3::from(out.positions[i as usize]));
            assert!((b - a).cross(c - a).z > 0.);
        }
        assert!(refine(&m, LodLevel::Ultra).is_none());
    }
}
