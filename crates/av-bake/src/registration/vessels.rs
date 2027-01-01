//! Named transitions between the pinned HRA and Z-Anatomy exports.
//! Stations are measured in the shared millimetre frame after registration.
//! Only move existing rings. Never extrapolate or join arbitrary neighbours.
use crate::ExtractedGlbMesh;
use anyhow::{Result, ensure};
use glam::{Quat, Vec3};

const WIDTH: usize = 8;
type Station = [f32; 5]; // original ring number, centre xyz, radius

pub(super) fn bridge(name: &str) -> bool {
    matches!(
        name,
        "Common iliac artery.l"
            | "Common iliac artery.r"
            | "External iliac artery.l"
            | "External iliac artery.r"
            | "External iliac vein.l"
            | "External iliac vein.r"
            | "Left brachiocephalic vein"
            | "Right brachiocephalic vein"
    )
}

// Some HRA neck segments have no TA2 code and others have a generic
// one. Require the exact side-specific proximal coverage before cutting
// back a longer donor. A changed reference needs new measurements.
pub(super) fn check_coverage(reference: &av_core::schema::AtlasManifest) -> Result<()> {
    for (name, y) in [
        ("VH_F_left_common_carotid_artery_a", 1356.),
        ("VH_F_left_common_carotid_artery_b", 1404.),
        ("VH_F_left_subclavian_artery_a", 1362.),
        ("VH_F_left_subclavian_artery_b", 1390.),
        ("VH_F_brachiocephalic_artery_b", 1407.),
    ] {
        ensure!(
            reference.structures.iter().any(|s| s.za_name == name
                && s.system_id == "vascular"
                && (s.bbox_max[1] * 1000. - y).abs() < 1.),
            "Unexpected native segment coverage at {name}"
        );
    }
    Ok(())
}

pub(super) fn guide(name: &str) -> Option<(usize, &'static [Station])> {
    // The two aortic outlets have separate origins and branch directions.
    // The last common and first external rings share the same target.
    // Leave the femoral ports at their donor positions.
    Some(match name {
        "Common iliac artery.l" => (
            7,
            &[
                [0., 15., 966., -60., 5.],
                [2., 22., 952., -59., 5.5],
                [6., 35., 923., -59., 6.],
            ],
        ),
        "Common iliac artery.r" => (
            13,
            &[
                [0., -9., 966., -57., 4.8],
                [3., -19., 956., -58., 5.4],
                [12., -47., 923., -59., 6.],
            ],
        ),
        "External iliac artery.l" => (
            19,
            &[
                [0., 35., 923., -59., 6.],
                [7., 52., 902., -55., 5.7],
                [10., 58., 893., -52., 5.7],
                [12., 59., 887., -49., 5.7],
                [15., 55., 876., -40., 5.7],
                [18., 49.1, 863.4, -27.8, 5.8],
            ],
        ),
        "External iliac artery.r" => (
            19,
            &[
                [0., -47., 923., -59., 6.],
                [7., -65., 902., -57., 5.7],
                [12., -72., 889., -53., 5.7],
                [15., -70., 879., -44., 5.7],
                [18., -67.1, 863.4, -27.8, 5.8],
            ],
        ),
        // Beyond ring five the donor doubles back along the existing
        // HRA common iliac vein. Keep its junction with the internal vein.
        "External iliac vein.l" => (
            13,
            &[
                [0., 37.9, 850.8, -12.6, 5.6],
                [2., 38., 870., -34., 5.5],
                [4., 45., 883., -57., 5.],
                [5., 51.5, 891., -66., 4.8],
            ],
        ),
        "External iliac vein.r" => (
            13,
            &[
                [0., -55.9, 850.8, -12.4, 5.6],
                [2., -56., 870., -34., 5.5],
                [4., -58., 883., -58., 5.],
                [5., -61., 891., -64., 4.7],
            ],
        ),
        // Subclavian confluences to the superior vena cava.
        "Left brachiocephalic vein" => (
            19,
            &[
                [0., 16.5, 1371.3, -40., 4.5],
                [3., 13., 1366., -39.5, 4.5],
                [6., 5.5, 1363., -39., 4.4],
                [12., -12.5, 1360., -42., 4.3],
                [15., -23.5, 1349., -47., 4.85],
                [18., -22., 1337., -49., 7.],
            ],
        ),
        "Right brachiocephalic vein" => (
            13,
            &[
                [0., -38.8, 1371.3, -47., 4.5],
                [2., -38.5, 1366., -48., 4.6],
                [5., -39.5, 1361., -50., 5.1],
                [9., -41., 1353., -56., 6.5],
                [12., -39., 1347., -59., 7.7],
            ],
        ),
        // HRA keeps the proximal segments, even where A and B have no
        // TA2 match. Retain the distal donor to the original bifurcation
        // or axillary port. Indices refer to the untrimmed donor.
        "Left common carotid artery" => (
            25,
            &[
                [15., 10., 1398., -37., 2.5],
                [18., 11., 1412., -39., 3.1],
                [22., 17., 1435., -47., 3.7],
                [24., 19.8, 1446.4, -47.4, 3.8],
            ],
        ),
        "Right common carotid artery" => (
            19,
            &[
                [12., -35., 1401., -47.5, 2.5],
                [15., -37., 1425., -48., 3.5],
                [18., -39.8, 1446.4, -47.4, 3.8],
            ],
        ),
        "Left subclavian artery" => (
            25,
            &[
                [8., 17., 1385., -68., 3.1],
                [11., 23., 1390., -67., 3.],
                [16., 40., 1386., -62., 2.5],
                [20., 53., 1380., -63., 2.3],
                [24., 65.2, 1371.1, -66.7, 2.2],
            ],
        ),
        "Right subclavian artery" => (
            19,
            &[
                [0., -31., 1374., -52., 2.6],
                [4., -38., 1377., -62., 2.8],
                [10., -54., 1381., -64., 2.7],
                [14., -69., 1379., -63., 2.6],
                [18., -84.5, 1371.1, -66.7, 2.6],
            ],
        ),
        "Right subclavian vein" => (
            19,
            &[
                [0., -97.2, 1358.1, -64.7, 3.1],
                [6., -82., 1368., -58., 3.2],
                [11., -59., 1371., -54., 3.6],
                [15., -44., 1368., -49., 3.7],
                [17., -38.8, 1366., -48., 3.6],
            ],
        ),
        _ => return None,
    })
}

// Cubic interpolation with a shared tangent on each side of an interior
// station. Linear interpolation here produces visibly angular bends.
fn section(stations: &[Station], index: usize) -> (Vec3, f32) {
    let point = |i: usize| {
        let [_, x, y, z, _] = stations[i];
        Vec3::new(x, y, z)
    };
    let tangent = |i: usize| {
        let a = i.saturating_sub(1);
        let b = (i + 1).min(stations.len() - 1);
        (point(b) - point(a)) / (stations[b][0] - stations[a][0])
    };
    let x = index as f32;
    let j = stations.partition_point(|r| r[0] < x).max(1);
    let i = j - 1;
    let width = stations[j][0] - stations[i][0];
    let t = (x - stations[i][0]) / width;
    let pos = point(i).lerp(point(j), t * t * (3. - 2. * t))
        + width * t * (1. - t) * ((1. - t) * tangent(i) - t * tangent(j));
    (pos, stations[i][4] * (1. - t) + stations[j][4] * t)
}

pub(super) fn align(name: &str, ext: &mut ExtractedGlbMesh) -> Result<()> {
    let Some((count, stations)) = guide(name) else {
        return Ok(());
    };
    let mesh = &mut ext.mesh;
    let first = stations[0][0] as usize;
    let last = stations.last().unwrap()[0] as usize;
    let triangles = mesh.indices.as_chunks::<3>().0;
    ensure!(
        mesh.positions.len() == WIDTH * count
            && last < count
            && first < last
            && triangles.len() == 2 * WIDTH * (count - 1)
            && ext.tri_material_slots.len() == triangles.len(),
        "Unexpected ring layout on {name}"
    );
    let mut indices = Vec::new();
    let mut slots = Vec::new();
    for (tri, &slot) in triangles.iter().zip(&ext.tri_material_slots) {
        let rings = tri.map(|i| i as usize / WIDTH);
        let lo = *rings.iter().min().unwrap();
        let hi = *rings.iter().max().unwrap();
        ensure!(hi == lo + 1 && hi < count, "Unexpected topology on {name}");
        if lo >= first && hi <= last {
            indices.extend(tri.map(|i| i - (first * WIDTH) as u32));
            slots.push(slot);
        }
    }
    ensure!(
        slots.len() == 2 * WIDTH * (last - first),
        "Incomplete vessel {name}"
    );
    mesh.indices = indices;
    ext.tri_material_slots = slots;
    mesh.positions = mesh.positions[first * WIDTH..(last + 1) * WIDTH].to_vec();
    let sections: Vec<_> = (first..=last).map(|i| section(stations, i)).collect();
    let centre_of = |ring: &[[f32; 3]; WIDTH]| {
        ring.iter().copied().map(Vec3::from).sum::<Vec3>() / WIDTH as f32
    };
    let source_centres: Vec<_> = mesh
        .positions
        .as_chunks::<WIDTH>()
        .0
        .iter()
        .map(centre_of)
        .collect();
    for (i, ring) in mesh
        .positions
        .as_chunks_mut::<WIDTH>()
        .0
        .iter_mut()
        .enumerate()
    {
        let (target, radius) = sections[i];
        let axis = sections[(i + 1).min(last - first)].0 - sections[i.saturating_sub(1)].0;
        let centre = source_centres[i];
        let source_axis =
            source_centres[(i + 1).min(last - first)] - source_centres[i.saturating_sub(1)];
        // Transport the original cross section to the new tangent. Keep
        // angular order and winding on reflected donor meshes as well.
        let u = Vec3::from(ring[0]) - centre;
        let v = Vec3::from(ring[2]) - centre;
        let normal = u.cross(v).normalize();
        let tangent = axis.normalize();
        let rotation = Quat::from_rotation_arc(normal * normal.dot(source_axis).signum(), tangent);
        for p in ring {
            let radial = rotation * (Vec3::from(*p) - centre);
            *p = ((target + radius * radial.normalize()) * 0.001).into();
        }
    }
    ensure!(
        mesh.positions.iter().flatten().all(|v| v.is_finite()),
        "Degenerate ring on {name}"
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn neck_continuations_keep_the_distal_rim() {
        for name in [
            "Left common carotid artery",
            "Right common carotid artery",
            "Left subclavian artery",
        ] {
            let (n, segments) = guide(name).unwrap();
            assert!(segments[0][0] > 0.);
            assert_eq!(segments.last().unwrap()[0] as usize, n - 1);
        }
    }

    #[test]
    fn only_reviewed_iliac_segments_are_admitted() {
        for suffix in ["l", "r"] {
            assert!(!bridge(&format!("Internal iliac artery.{suffix}")));
            assert!(!bridge(&format!("Common iliac vein.{suffix}")));
            let (_, common) = guide(&format!("Common iliac artery.{suffix}")).unwrap();
            let (_, external) = guide(&format!("External iliac artery.{suffix}")).unwrap();
            assert_eq!(
                section(common, common.last().unwrap()[0] as usize),
                section(external, 0)
            );
            let (n, vein) = guide(&format!("External iliac vein.{suffix}")).unwrap();
            assert!(vein.last().unwrap()[0] < (n - 1) as f32);
        }
    }
}
