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

fn guide(name: &str) -> Option<(usize, &'static [Station])> {
    // At the aortic bifurcation both sides begin at the same section.
    // The last common and first external rings share the same target.
    // Leave the femoral ports at their donor positions.
    Some(match name {
        "Common iliac artery.l" => (
            7,
            &[
                [0., 2., 971., -56., 7.5],
                [2., 10., 955., -56., 6.7],
                [6., 35., 923., -59., 6.],
            ],
        ),
        "Common iliac artery.r" => (
            13,
            &[
                [0., 2., 971., -56., 7.5],
                [3., -9., 957., -55., 6.7],
                [12., -47., 923., -59., 6.],
            ],
        ),
        "External iliac artery.l" => (
            19,
            &[
                [0., 35., 923., -59., 6.],
                [7., 49., 902., -59., 5.7],
                [12., 56., 889., -55., 5.7],
                [15., 53., 879., -44., 5.7],
                [18., 49.1, 863.4, -27.8, 5.8],
            ],
        ),
        "External iliac artery.r" => (
            19,
            &[
                [0., -47., 923., -59., 6.],
                [7., -62., 902., -59., 5.7],
                [12., -70., 889., -55., 5.7],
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
                [4., 43., 883., -60., 5.3],
                [5., 46., 893., -72., 5.],
            ],
        ),
        "External iliac vein.r" => (
            13,
            &[
                [0., -55.9, 850.8, -12.4, 5.6],
                [2., -56., 870., -34., 5.5],
                [4., -56., 883., -58., 5.3],
                [5., -55., 892., -68., 5.],
            ],
        ),
        // Subclavian confluences to the superior vena cava.
        "Left brachiocephalic vein" => (
            19,
            &[
                [0., 17.5, 1371., -44., 4.2],
                [6., 6., 1365., -36.5, 4.6],
                [12., -13., 1360., -40., 5.],
                [15., -27., 1352., -46., 5.3],
                [18., -31., 1340., -58., 8.],
            ],
        ),
        "Right brachiocephalic vein" => (
            13,
            &[
                [0., -36., 1368., -45., 4.],
                [5., -39., 1358., -48., 5.],
                [9., -37., 1348., -53., 6.],
                [12., -31., 1340., -58., 8.],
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
    let centre_of =
        |ring: &[[f32; 3]]| ring.iter().copied().map(Vec3::from).sum::<Vec3>() / WIDTH as f32;
    let source_centres: Vec<_> = mesh.positions.chunks_exact(WIDTH).map(centre_of).collect();
    for (i, ring) in mesh.positions.chunks_exact_mut(WIDTH).enumerate() {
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
