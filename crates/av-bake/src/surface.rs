//! Optional exterior for the standing Z-Anatomy template. Region boundaries
//! are welded in atlas coordinates before fairing and normal reconstruction.
use crate::{
    ExtractedGlbMesh, attachments, hra,
    shard::{IndexedMesh, ShardMeshEntry, build_system_shard_glb},
};
use av_core::schema::{LodLevel, ShardMeta, StructureRecord, SurfaceInput};
use glam::Vec3;
use std::{
    collections::{BTreeMap, HashMap},
    path::Path,
};

const SKIN: u8 = 0;
const CLOTH: u8 = 1;
const NAIL: u8 = 2;
const SCLERA: u8 = 3;
const CORNEA: u8 = 4;
const HAIR: u8 = 5;
const BROW: u8 = 6;
const LASH: u8 = 7;
const CONTOUR: u8 = 9;

#[derive(Default)]
struct Shell {
    positions: Vec<Vec3>,
    indices: Vec<u32>,
    channels: Vec<u8>,
    welded: HashMap<(u8, [i32; 3]), u32>,
}

impl Shell {
    fn face(&mut self, points: [Vec3; 3], channel: u8) {
        let ids = points.map(|mut p| {
            // Mirrored lip and nose boundaries stray across the midline by
            // fractions of a millimeter in the original region meshes.
            if channel == SKIN && p.x.abs() < 0.00032 {
                p.x = 0.
            }
            let scale = if channel == SKIN { 3000. } else { 10000. };
            let cell = (p * scale).round().as_ivec3();
            if channel == SKIN {
                for x in -1..=1 {
                    for y in -1..=1 {
                        for z in -1..=1 {
                            let neighbor = (cell + glam::IVec3::new(x, y, z)).to_array();
                            if let Some(&v) = self.welded.get(&(channel, neighbor))
                                && self.positions[v as usize].distance_squared(p)
                                    < 0.00032f32.powi(2)
                            {
                                return v;
                            }
                        }
                    }
                }
            }
            let key = (channel, cell.to_array());
            *self.welded.entry(key).or_insert_with(|| {
                self.positions.push(p);
                (self.positions.len() - 1) as u32
            })
        });
        if ids[0] != ids[1] && ids[1] != ids[2] && ids[2] != ids[0] {
            self.indices.extend(ids);
            self.channels.push(channel);
        }
    }

    fn fair_skin(&mut self) {
        let mut neighbors = vec![Vec::new(); self.positions.len()];
        for (tri, &channel) in self.indices.as_chunks::<3>().0.iter().zip(&self.channels) {
            if channel != SKIN {
                continue;
            }
            let [a, b, c] = tri.map(|v| v as usize);
            for (i, j, k) in [(a, b, c), (b, c, a), (c, a, b)] {
                neighbors[i].extend([j, k]);
            }
        }
        // A short positive/negative Laplacian pair limits shrinkage at lips and ears.
        for weight in [0.48, -0.28, 0.42, -0.22] {
            let prev = self.positions.clone();
            for (i, ring) in neighbors.iter().enumerate() {
                if ring.is_empty() {
                    continue;
                }
                let mean = ring.iter().map(|&j| prev[j]).sum::<Vec3>() / ring.len() as f32;
                self.positions[i] += (mean - prev[i]).clamp_length_max(0.003) * weight;
            }
        }
    }

    fn finish(self) -> IndexedMesh {
        let mut normals = vec![Vec3::ZERO; self.positions.len()];
        for tri in self.indices.as_chunks::<3>().0 {
            let [a, b, c] = tri.map(|v| self.positions[v as usize]);
            let normal = (b - a).cross(c - a).normalize_or_zero();
            for &i in tri {
                normals[i as usize] += normal
            }
        }
        let mut mesh = IndexedMesh::from_pos_nrm_idx(
            self.positions.into_iter().map(Into::into).collect(),
            normals
                .into_iter()
                .map(|n| n.try_normalize().unwrap_or(Vec3::Y).into())
                .collect(),
            self.indices,
        );
        mesh.tri_tissue_ids = self.channels;
        mesh
    }

    // Opaque athletic shorts in the source template's meter coordinates.
    // Two half-waists meet along the center seam and open into separate cuffs.
    fn shorts(&mut self) {
        for side in [-1., 1.] {
            let mut last = None;
            for (y, width, depth, center, leg) in [
                (0.984, 0.142, 0.100, 0.008, 0.),
                (0.981, 0.162, 0.123, 0.011, 0.),
                (0.957, 0.168, 0.129, 0.003, 0.),
                (0.905, 0.179, 0.143, -0.015, 0.),
                (0.833, 0.190, 0.150, -0.020, 0.),
                (0.762, 0.193, 0.139, -0.012, 0.),
                (0.723, 0.193, 0.124, -0.012, 0.13),
                (0.697, 0.191, 0.104, -0.014, 0.72),
                (0.662, 0.191, 0.100, -0.016, 1.),
                (0.659, 0.170, 0.074, -0.016, 1.),
            ] {
                let ring: [Vec3; 48] = std::array::from_fn(|i| {
                    let angle = std::f32::consts::TAU * i as f32 / 48.;
                    let (s, c) = angle.sin_cos();
                    let half = Vec3::new(s.max(0.) * width, y, center + c * depth);
                    let cuff = Vec3::new(width * 0.508 + s * width * 0.492, y, center + c * depth);
                    let mut p = half.lerp(cuff, leg);
                    p.x *= side;
                    p
                });
                if let Some(prev) = last {
                    let prev: [Vec3; 48] = prev;
                    for i in 0..48 {
                        let j = (i + 1) % 48;
                        // The inner half above the fork is shared, with no internal walls.
                        if i >= 24 && leg == 0. {
                            continue;
                        }
                        for mut tri in [[prev[i], ring[i], ring[j]], [prev[i], ring[j], prev[j]]] {
                            if side < 0. {
                                tri.swap(1, 2)
                            }
                            self.face(tri, CLOTH);
                        }
                    }
                }
                last = Some(ring);
            }
        }
    }
}

fn region_channel(name: &str) -> Option<u8> {
    match name {
        "Hairs of head" => return Some(HAIR),
        "Hairs of eyebrow.l" | "Hairs of eyebrow.r" => return Some(BROW),
        "Eyelashes.l" | "Eyelashes.r" => return Some(LASH),
        _ => {}
    }
    if name.contains("hairs")
        || name.starts_with("Hairs")
        || name.starts_with("Eyelashes")
        || name.starts_with("Urogenital region")
        || name.starts_with("Anal region")
    {
        None
    } else if name.starts_with("Nail plate") {
        Some(NAIL)
    } else {
        Some(SKIN)
    }
}

pub fn bake(
    inputs: &mut BTreeMap<String, SurfaceInput>,
    geometry: &HashMap<String, ExtractedGlbMesh>,
    structures: &[StructureRecord],
    dir: &Path,
) -> anyhow::Result<Option<ShardMeta>> {
    if let Some(input) = inputs.get_mut(hra::SKIN)
        && input.collection == hra::EXTERIOR
    {
        // The HRA envelope is already welded. Preserve the same coordinates
        // as the internal structures and keep this layer outside the quiz.
        let mut mesh = geometry[hra::SKIN].mesh.clone();
        mesh.tri_tissue_ids = vec![CONTOUR; mesh.indices.len() / 3];
        input.surface_channel = Some(CONTOUR);
        return write(&mesh, hra::SKIN, LodLevel::Lod0, dir);
    }
    let mut shell = Shell::default();
    for (name, input) in inputs.iter_mut() {
        if input.collection != attachments::REGIONS {
            continue;
        }
        let Some(channel) = region_channel(name) else {
            continue;
        };
        let source = &geometry
            .get(name)
            .ok_or_else(|| anyhow::anyhow!("Missing region geometry: {name}"))?
            .mesh;
        let before = shell.channels.len();
        for tri in source.indices.as_chunks::<3>().0 {
            let points = tri.map(|i| Vec3::from(source.positions[i as usize]));
            // Remove covered pelvic faces instead of hiding them with shader tint.
            if points
                .iter()
                .all(|p| p.x.abs() < 0.204 && (0.675..0.961).contains(&p.y))
            {
                continue;
            }
            shell.face(points, channel);
        }
        if shell.channels.len() > before {
            input.surface_channel = Some(channel)
        }
    }
    if shell.indices.is_empty() {
        return Ok(None);
    }
    shell.fair_skin();
    shell.shorts();
    // Only copy ocular surfaces retained by the license-filtered catalog.
    for s in structures {
        let channel = match s.za_name.as_str() {
            "Sclera.l" | "Sclera.r" => SCLERA,
            "Cornea.l" | "Cornea.r" => CORNEA,
            _ => continue,
        };
        let src = &geometry[&s.za_name].mesh;
        for tri in src.indices.as_chunks::<3>().0 {
            shell.face(tri.map(|i| Vec3::from(src.positions[i as usize])), channel);
        }
        inputs.insert(
            s.za_name.clone(),
            SurfaceInput {
                collection: s.system_id.clone(),
                license_tag: s.license_tag.clone(),
                ta2_code: s.ta2_code.clone(),
                muscles: vec![],
                surface_channel: Some(channel),
            },
        );
    }
    write(&shell.finish(), "Z-Anatomy exterior", LodLevel::Ultra, dir)
}

fn write(
    mesh: &IndexedMesh,
    name: &str,
    lod: LodLevel,
    dir: &Path,
) -> anyhow::Result<Option<ShardMeta>> {
    let entry = ShardMeshEntry {
        structure_id: 0,
        batch_index: 0,
        za_name: name,
        mesh,
    };
    let shard = build_system_shard_glb("shards/surface.glb", &[entry], lod)?;
    std::fs::write(dir.join(&shard.meta.file), shard.glb_bytes)?;
    Ok(Some(shard.meta))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn weld_cross_region_seams_but_keep_materials_separate() {
        let mut s = Shell::default();
        s.face([Vec3::ZERO, Vec3::X, Vec3::Y], SKIN);
        s.face([Vec3::X, Vec3::X + Vec3::Y, Vec3::Y], SKIN);
        s.face([Vec3::ZERO, Vec3::X, Vec3::Y], NAIL);
        s.fair_skin();
        let mesh = s.finish();
        assert_eq!(mesh.positions.len(), 7);
        assert!(mesh.normals.iter().all(|n| n[2] > 0.99));
        assert_eq!(region_channel("Urogenital region.r"), None);
        assert_eq!(region_channel("Hairs of head"), Some(HAIR));
        assert_eq!(region_channel("Hairs of eyebrow.l"), Some(BROW));
        assert_eq!(region_channel("Eyelashes.r"), Some(LASH));
        assert_eq!(region_channel("Pubic hairs"), None);
    }
}
