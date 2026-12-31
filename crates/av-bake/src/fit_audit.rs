//! Diagnostics across the boundaries of independent source datasets.
//! A crossing can be normal at an insertion. Report it for review rather
//! than cutting tissue or changing the native reference geometry.
use crate::{ExtractedGlbMesh, hra, occlusion::Probe, shard::IndexedMesh};
use anyhow::{Context, Result};
use av_core::schema::{AtlasManifest, RegistrationAudit};
use glam::Vec3;
use std::collections::HashMap;

fn um(distance: f32) -> u32 {
    (distance.abs() * 1_000_000.).round() as u32
}

fn gap(a: &IndexedMesh, b: &IndexedMesh) -> u32 {
    let mut min = f32::INFINITY;
    for &p in a
        .positions
        .iter()
        .step_by(a.positions.len().div_ceil(1024).max(1))
    {
        for &q in b
            .positions
            .iter()
            .step_by(b.positions.len().div_ceil(4096).max(1))
        {
            min = min.min(Vec3::from(p).distance_squared(Vec3::from(q)));
        }
    }
    um(min.sqrt())
}

pub(crate) fn measure(
    manifest: &AtlasManifest,
    meshes: &HashMap<String, ExtractedGlbMesh>,
) -> Result<RegistrationAudit> {
    let get = |name: &str| {
        meshes
            .get(name)
            .map(|m| &m.mesh)
            .with_context(|| format!("Missing audit mesh {name}"))
    };
    let mut audit = RegistrationAudit::default();
    let skin = Probe::new(get(hra::SKIN)?);
    let mut bones = Vec::new();
    for s in &manifest.structures {
        // Keep the same reference surfaces when the viewer groups discs
        // and menisci with joints. The calf checks depend on the menisci.
        if s.za_name.starts_with("VH_F_")
            && (s.system_id == "skeletal"
                || s.za_name.starts_with("VH_F_intervertebral_disk_")
                || s.za_name.starts_with("VH_F_meniscus_"))
        {
            bones.push((s, Probe::new(get(&s.za_name)?)));
        }
    }
    let by_name: HashMap<_, _> = manifest
        .structures
        .iter()
        .map(|s| (s.za_name.as_str(), s))
        .collect();
    for s in &manifest.structures {
        let name = &s.za_name;
        if name.starts_with("VH_F_") {
            continue;
        }
        let m = get(name)?;
        let mut out = 0;
        for &p in m.positions.iter().step_by(8) {
            audit.envelope_samples += 1;
            out += usize::from(!skin.contains(p.into()));
        }
        if out > 0 {
            audit.outside_samples.insert(name.clone(), out);
        }
        for (bone, probe) in &bones {
            if (0..3).any(|k| s.bbox_min[k] > bone.bbox_max[k] || s.bbox_max[k] < bone.bbox_min[k])
            {
                continue;
            }
            if m.indices.as_chunks::<3>().0.iter().step_by(4).any(|tri| {
                let [a, b, c] = tri.map(|i| Vec3::from(m.positions[i as usize]));
                probe.crosses(a, b) || probe.crosses(b, c) || probe.crosses(c, a)
            }) {
                audit
                    .bone_crossings
                    .entry(name.clone())
                    .or_default()
                    .push(bone.za_name.clone());
            }
        }
        let pair = name
            .strip_suffix(".l")
            .map(|base| (base, format!("{base}.r")))
            .or_else(|| {
                name.strip_prefix("VHF:left-")
                    .map(|base| (base, format!("VHF:right-{base}")))
            });
        if let Some((base, right)) = pair
            && let Some(other) = by_name.get(right.as_str())
        {
            audit
                .pair_height_delta_um
                .insert(base.into(), um(s.centroid[1] - other.centroid[1]));
            if s.centroid[0] <= other.centroid[0] {
                audit.reversed_pairs.push(base.into());
            }
        }
    }
    for (a, b) in [
        ("Talus.l", "VH_F_tibia_L"),
        ("Talus.r", "VH_F_tibia_R"),
        ("Clavicle.l", "VH_F_manubrium"),
        ("Clavicle.r", "VH_F_manubrium"),
        ("Occipital bone", "VH_F_cervical_vertebra_1"),
        ("First rib.l", "VH_F_thoracic_vertebra_1"),
        ("First rib.r", "VH_F_thoracic_vertebra_1"),
        ("Scapula.l", "Humerus.l"),
        ("Scapula.r", "Humerus.r"),
    ] {
        audit
            .joint_vertex_gap_um
            .insert(format!("{a} / {b}"), gap(get(a)?, get(b)?));
    }
    // HRA provides the quadriceps tendon but the Denver segmentation
    // supplies no separate sheets for either vastus. Keep both sources
    // intact and make these unsupported spans visible to every rebake.
    for (side, suffix) in [("left", "L"), ("right", "R")] {
        let tendon = format!("VH_F_tendon_of_quadriceps_femoris_{suffix}");
        for part in ["VastusMedialis", "VastusLateralis"] {
            let muscle = format!("VHF:{side}-{part}");
            audit.unsupported_transition_gap_um.insert(
                format!("{muscle} / {tendon}"),
                gap(get(&muscle)?, get(&tendon)?),
            );
        }
    }
    Ok(audit)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn closed_shell_and_finite_segments() {
        let mesh = IndexedMesh::from_pos_nrm_idx(
            vec![[0., 0., 0.], [1., 0., 0.], [0., 1., 0.], [0., 0., 1.]],
            vec![[1., 0., 0.]; 4],
            vec![0, 1, 2, 0, 2, 3, 0, 1, 3, 1, 2, 3],
        );
        let p = Probe::new(&mesh);
        let inside = Vec3::splat(0.1);
        assert!(p.contains(inside));
        assert!(!p.contains(Vec3::splat(0.6)));
        assert!(!p.crosses(inside, Vec3::splat(0.2)));
        assert!(p.crosses(inside, Vec3::splat(0.4)));
        assert!(!p.crosses(inside, Vec3::new(0., 0.1, 0.1)));
        assert_eq!(gap(&mesh, &mesh), 0);
    }
}
