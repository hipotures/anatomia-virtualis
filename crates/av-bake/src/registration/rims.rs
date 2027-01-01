//! Match the measured branch outlets to the actual welded HRA
//! perimeter. The cava has both outer and inner walls at each outlet.
//! Keep the outer boundary verbatim so 0.1 mm packing is identical.
use crate::{ExtractedGlbMesh, IndexedMesh};
use anyhow::{Context, Result, ensure};
use glam::Vec3;
use std::collections::{BTreeMap, BTreeSet};

const AORTA: &str = "VH_F_descending_aorta_b";
const CAVA: &str = "VH_F_superior_vena_cava";

const LEFT: [&str; 2] = ["VH_F_left_common_iliac_vein", "VH_F_internal_iliac_vein_L"];
const RIGHT: [&str; 2] = ["VH_F_right_common_iliac_vein", "VH_F_internal_iliac_vein_R"];

pub(crate) fn locked(name: &str) -> bool {
    matches!(
        name,
        AORTA
            | CAVA
            | "VH_F_ascending_aorta"
            | "VH_F_aortic_arch"
            | "VH_F_descending_aorta_a"
            | "VH_F_left_subclavian_artery_a"
            | "VH_F_left_subclavian_artery_b"
            | "VH_F_left_common_carotid_artery_a"
            | "VH_F_left_common_carotid_artery_b"
            | "VH_F_brachiocephalic_artery_a"
            | "VH_F_brachiocephalic_artery_b"
    ) || LEFT.contains(&name)
        || RIGHT.contains(&name)
}

fn perimeter<'a>(
    meshes: impl Iterator<Item = &'a IndexedMesh>,
    target: Vec3,
    radius: f32,
) -> Result<Vec<[f32; 3]>> {
    // Cancel shared edges across the common and internal iliac veins
    // before identifying the external branch of their common opening.
    let mut edges = BTreeSet::new();
    for mesh in meshes {
        for &tri in mesh.indices.as_chunks::<3>().0 {
            let [a, b, c] = tri.map(|i| mesh.positions[i as usize].map(f32::to_bits));
            for (u, v) in [(a, b), (b, c), (c, a)] {
                if !edges.remove(&(v, u)) {
                    edges.insert((u, v));
                }
            }
        }
    }
    let mut next = BTreeMap::new();
    for (u, v) in edges {
        ensure!(next.insert(u, v).is_none(), "Ambiguous reference boundary");
    }
    let mut result = None;
    while let Some((&start, _)) = next.first_key_value() {
        let mut i = start;
        let mut points = Vec::new();
        loop {
            points.push(i.map(f32::from_bits));
            i = next.remove(&i).context("Broken reference perimeter")?;
            if i == start {
                break;
            }
        }
        let coords = || points.iter().copied().map(|p| Vec3::from(p) * 1000.);
        let center = coords().sum::<Vec3>() / points.len() as f32;
        let r = coords().map(|p| p.distance(center)).sum::<f32>() / points.len() as f32;
        if center.distance(target) < 1.5 && (r - radius).abs() < 0.45 {
            ensure!(result.is_none(), "Multiple candidate rims at {target}");
            result = Some(points);
        }
    }
    result.with_context(|| format!("Missing reference perimeter at {target}"))
}

pub(super) fn join(
    name: &str,
    donor: &mut ExtractedGlbMesh,
    reference: &[ExtractedGlbMesh],
) -> Result<()> {
    let (sources, center, radius): (&[&str], _, _) = match name {
        "Common iliac artery.l" => (&[AORTA], [10.8, 971., -59.4], 4.96),
        "Common iliac artery.r" => (&[AORTA], [-3.8, 970., -56.2], 4.65),
        "Left brachiocephalic vein" => (&[CAVA], [-25.1, 1332.1, -51.3], 9.09),
        "Right brachiocephalic vein" => (&[CAVA], [-36.9, 1341.9, -59.2], 8.37),
        "External iliac vein.l" => (&LEFT, [48., 893.7, -69.], 5.26),
        "External iliac vein.r" => (&RIGHT, [-56.3, 892.6, -66.5], 5.15),
        _ => return Ok(()),
    };
    let native = reference
        .iter()
        .filter(|m| m.za_name.as_deref().is_some_and(|s| sources.contains(&s)))
        .map(|m| &m.mesh);
    let rim = perimeter(native, center.into(), radius)?;
    let mesh = &mut donor.mesh;
    let base = mesh.positions.len() as u32;
    let start = if sources[0] == AORTA { 0 } else { base - 8 };
    // Traverse the donor rim opposite to its original boundary winding.
    let forward = mesh
        .indices
        .as_chunks::<3>()
        .0
        .iter()
        .any(|tri| (0..3).any(|i| tri[i] == start + 1 && tri[(i + 1) % 3] == start));
    let index = |i: usize| start + (if forward { i } else { 8 - i % 8 } % 8) as u32;
    let n = rim.len();
    let cost = |offset: usize| {
        (0..8)
            .map(|i| {
                let p = Vec3::from(mesh.positions[index(i) as usize]);
                p.distance_squared(rim[(offset + (i * n + 4) / 8) % n].into())
            })
            .sum::<f32>()
    };
    let offset = (0..n).min_by(|a, b| cost(*a).total_cmp(&cost(*b))).unwrap();
    mesh.positions.extend(rim);
    let at = |i: usize| base + ((offset + i) % n) as u32;
    // Advance the next closest angular step on the two perimeters.
    let (mut i, mut j) = (0, 0);
    while i < n || j < 8 {
        let a = at(i);
        let b = index(j);
        let face = if (2 * i + 1) * 8 < (2 * j + 1) * n {
            i += 1;
            [at(i), a, b]
        } else {
            j += 1;
            [a, b, index(j)]
        };
        mesh.indices.extend(face);
        donor.tri_material_slots.push(donor.tri_material_slots[0]);
    }
    Ok(())
}

// The two neighbouring donor meshes retain the original octagonal
// sampling. Match phase and winding to the named continuation without
// moving the continuation or creating another scene object.
fn snap(ring: &mut [[f32; 3]], other: &[[f32; 3]]) -> Result<()> {
    let candidate = |phase: usize, i: usize| other[(phase + if phase < 8 { i } else { 8 - i }) % 8];
    let cost = |phase| {
        ring.iter()
            .enumerate()
            .map(|(i, &p)| Vec3::from(p).distance_squared(candidate(phase, i).into()))
            .sum::<f32>()
    };
    let best = (0..16)
        .min_by(|&a, &b| cost(a).total_cmp(&cost(b)))
        .unwrap();
    for (i, p) in ring.iter_mut().enumerate() {
        let q = candidate(best, i);
        ensure!(
            Vec3::from(*p).distance(q.into()) < 0.005,
            "Mismatched continuation"
        );
        *p = q;
    }
    Ok(())
}

pub(super) fn finish(scene: &mut crate::hra::Scene) -> Result<()> {
    let mut seams = BTreeSet::new();
    for s in ["l", "r"] {
        let find = |name: &str| {
            scene
                .1
                .iter()
                .position(|m| m.za_name.as_deref() == Some(name))
                .with_context(|| format!("Missing donor {name}"))
        };
        let common = find(&format!("Common iliac artery.{s}"))?;
        let artery = find(&format!("External iliac artery.{s}"))?;
        let vein = find(&format!("External iliac vein.{s}"))?;
        let fa = find(&format!("Femoral artery.{s}"))?;
        let fv = find(&format!("Femoral vein.{s}"))?;
        let neck = find(if s == "l" {
            "Left brachiocephalic vein"
        } else {
            "Right brachiocephalic vein"
        })?;
        let jugular = find(&format!("Internal jugular vein.{s}"))?;
        let common_end = if s == "l" { 6 * 8 } else { 12 * 8 };
        let vein_end = scene.1[fv]
            .mesh
            .positions
            .len()
            .checked_sub(8)
            .context("Missing femoral vein ring")?;
        for (src, i, dst, j) in [
            (artery, 0, common, common_end),
            (artery, 18 * 8, fa, 0),
            (vein, 0, fv, vein_end),
            // The subclavian enters from the side and keeps its own rim.
            (neck, 0, jugular, 72 * 8),
        ] {
            let [a, b] = scene.1.get_disjoint_mut([src, dst])?;
            snap(
                a.mesh
                    .positions
                    .get_mut(i..i + 8)
                    .context("Missing vessel ring")?,
                b.mesh
                    .positions
                    .get(j..j + 8)
                    .context("Missing continuation ring")?,
            )?;
            seams.extend([src, dst]);
        }
        for i in [artery, vein, neck] {
            let ext = &mut scene.1[i];
            let obj = scene
                .0
                .objects
                .iter_mut()
                .find(|o| Some(&o.za_name) == ext.za_name.as_ref())
                .context("Missing seam metadata")?;
            super::bounds(obj, &ext.mesh)?;
            crate::fit::normals(&mut ext.mesh)?;
        }
    }

    // Only shared vertices on the named segments receive a common normal.
    // The positions must coincide exactly before quantization.
    for (i, ext) in scene.1.iter().enumerate() {
        if ext.za_name.as_deref().is_some_and(locked) {
            seams.insert(i);
        }
    }
    let mut normals = BTreeMap::<_, Vec3>::new();
    for &i in &seams {
        let m = &scene.1[i].mesh;
        for (p, n) in m.positions.iter().zip(&m.normals) {
            *normals.entry(p.map(f32::to_bits)).or_default() += Vec3::from(*n);
        }
    }
    for i in seams {
        let m = &mut scene.1[i].mesh;
        for (p, n) in m.positions.iter().zip(&mut m.normals) {
            if let Some(unit) = normals[&p.map(f32::to_bits)].try_normalize() {
                *n = unit.into();
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ring(z: f32) -> [[f32; 3]; 8] {
        std::array::from_fn(|i| {
            let (s, c) = (i as f32 * std::f32::consts::FRAC_PI_4).sin_cos();
            [c * 0.006, s * 0.006, z]
        })
    }

    #[test]
    fn shared_branch_edge_cancels_but_ambiguous_outlets_fail() {
        let half = |z, start: usize| {
            let mut p = ring(z);
            p.rotate_left(start);
            IndexedMesh::from_pos_nrm_idx(
                p[..5].to_vec(),
                vec![[0., 0., 1.]; 5],
                vec![0, 1, 2, 0, 2, 3, 0, 3, 4],
            )
        };
        let sections = [half(0., 0), half(0., 4), half(0.001, 0), half(0.001, 4)];
        let outlet = perimeter(sections[..2].iter(), Vec3::ZERO, 6.).unwrap();
        assert_eq!(outlet.len(), 8);
        assert!(ring(0.).iter().all(|v| outlet.contains(v)));
        assert!(perimeter(sections.iter(), Vec3::ZERO, 6.).is_err());
        assert!(perimeter(sections.iter(), Vec3::ZERO, 3.).is_err());
    }

    #[test]
    fn reflected_continuation_keeps_cyclic_order_and_rejects_a_large_gap() {
        let reference = ring(0.);
        let mut donor = ring(0.001);
        donor.reverse();
        donor.rotate_left(3);
        let expected = donor.map(|[x, y, _]| [x, y, 0.]);
        snap(&mut donor, &reference).unwrap();
        assert_eq!(donor, expected);
        assert!(snap(&mut ring(0.006), &reference).is_err());
    }
}
