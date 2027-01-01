//! Static rest-pose registration for the published Z-Anatomy template.
//! Station coordinates are in millimetres. A shared deformation is
//! followed by local corrections for specific seams.
pub(crate) mod rims;
mod vessels;
use crate::{
    BakeOptions, LicenseProfile, Ta2Row, attachments, fit, hra, read_geometry, source_catalog,
};
use anyhow::{Context, Result, ensure};
use av_core::{
    license::classify_z_anatomy_license,
    schema::{RawObjectMeta, RawSceneMeta, sha256_hex},
};
use glam::Vec3;
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::Path,
};

fn mix<const N: usize>(y: f32, rows: &[[f32; N]]) -> [f32; N] {
    let i = rows.partition_point(|r| r[0] < y).clamp(1, rows.len() - 1);
    let (a, b) = (rows[i - 1], rows[i]);
    let t = ((y - a[0]) / (b[0] - a[0])).clamp(0., 1.);
    std::array::from_fn(|k| a[k] + (b[k] - a[k]) * t)
}

fn ramp(x: f32, lo: f32, hi: f32) -> f32 {
    let t = ((x - lo) / (hi - lo)).clamp(0., 1.);
    t * t * (3. - 2. * t)
}

// Axial sections constrained by the ilia, vertebral column, sternum,
// sclerae and outer head. Columns: source height, destination height,
// X origin, transverse scale, Z origin, sagittal scale.
fn axial(p: Vec3) -> Vec3 {
    let [_, y, cx, sx, cz, sz] = mix(
        p.y,
        &[
            [650., 618., -10., 1.05, -58., 1.],
            [805., 765., -9., 1.06, -53., 1.],
            [920., 891., -9., 1.08, -79., 1.],
            [1010., 970., -8., 0.96, -65., 1.],
            [1105., 1096., -7., 0.93, -68., 1.07],
            [1230., 1195., -6., 0.94, -84., 0.86],
            [1300., 1257., -4., 0.94, -85., 0.86],
            [1375., 1330., -9., 0.94, -72., 0.84],
            [1430., 1391., -10., 0.94, -60., 0.92],
            [1505., 1465., -10., 0.96, -43., 0.94],
            [1591., 1565., -5., 0.96, -42., 0.94],
            [1720., 1662., -6., 0.91, -52., 0.91],
        ],
    );
    // The anterior wall follows the reference omentum and transverse
    // colon. Fade the correction out toward the spine and lateral trunk.
    let anterior = mix(
        y,
        &[
            [800., 0.],
            [840., 22.],
            [871., 36.],
            [900., 31.],
            [945., 27.],
            [992., 35.],
            [1015., 30.],
            [1042., 10.],
            [1090., 0.],
        ],
    )[1];
    let wall = ramp(p.z, -15., 75.) * (1. - ramp(p.x.abs(), 67., 165.));
    // The donor waist is narrower and its posterior midline is shallower
    // than the reference. Fit the wall around the fixed lumbar processes,
    // renal capsules and flanks using transverse sections of both envelopes.
    let [_, width, midline, flank] = mix(
        y,
        &[
            [798., 0., 0., 0.],
            [865., 0., 18., 4.],
            [917., 0.03, 13., 8.],
            [970., 0.12, 21., 25.],
            [1010., 0.17, 25., 35.],
            [1050., 0.17, 19., 32.],
            [1095., 0.14, 12., 15.],
            [1140., 0.07, 5., 9.],
            [1200., 0., 0., 0.],
        ],
    );
    let side = ramp(p.x.abs(), 15., 88.);
    let posterior = ramp(-p.z, 3., 57. - side * 16.) * (midline + (flank - midline) * side);
    Vec3::new(
        cx + p.x * (sx + width),
        y,
        cz + p.z * sz + wall * anterior - posterior,
    )
}

// Oblique wrist frame, with independent centerlines for the palm and
// opposed thumb. Interpolate offsets continuously between the fingers.
fn hand(p: Vec3) -> Vec3 {
    let u = p.x.abs() - 263.;
    let t = 870. - p.y;
    let [_, cx, cz, dx, dz, scale] = mix(
        t,
        &[
            [-60., -12., -1., 13., -50., 0.82],
            [0., -1., 15., 12., -41., 0.8],
            [30., 0., 25., 13., -36., 0.73],
            [60., 2., 32., 14., -34., 0.72],
            [90., 6., 36., 15., -32., 0.73],
            [120., 7., 48., 8., -20., 0.93],
            [150., 12., 74., 6., -5., 0.94],
            [175., 20., 91., 14., 1., 0.95],
        ],
    );
    let fingers = ramp(t, 82., 121.);
    let tip = ramp(t, 121., 165.);
    let [_, lateral, depth, length] = mix(
        u,
        &[
            [-31., -33. - tip * 3., -20. + tip * 10., -14.],
            [-7., -10. - tip * 9., -21. + tip * 15., 6.],
            [4., 4. - tip * 9., -21. + tip * 17., 3.],
            [19., 17. - tip * 7., -20. + tip * 19., 0.],
            [28., 23. - tip * 5., -18. + tip * 18., -1.],
            [37., 44. - tip * 3., -13. + tip * 15., -5.],
            [45., 50. - tip * 4., -11. + tip * 14., -7.],
        ],
    );
    let base = Vec3::new(dx + (u - cx) * scale, t, dz + (p.z - cz) * 0.68);
    // Extrapolate past the outer centerlines to preserve digit thickness.
    let edge = u - u.clamp(-31., 45.);
    let digits = Vec3::new(lateral + 0.54 * edge, t + length, depth + (p.z - cz) * 0.44);
    let thumb = ramp(u, 40., 61.) * ramp(t, 20., 65.) * (1. - ramp(t, 104., 128.));
    let local = base.lerp(digits, fingers).lerp(
        Vec3::new(0.93 * u + 9., t * 0.73, 0.65 * (p.z - 43.) - 2.),
        thumb,
    );
    Vec3::new(
        (353. + 0.866 * local.x + 0.5 * local.y) * p.x.signum() - 6.,
        894. + 0.5 * local.x - 0.866 * local.y,
        local.z,
    )
}

// Forearm and hand rotate outwards. Interpolate source and target
// centerlines separately, including the wrist and metacarpals.
fn arm(p: Vec3) -> Vec3 {
    let [_, x, z, tx, ty, tz, shear] = mix(
        p.y,
        &[
            [870., 263., 17., 365., 900., -41., 0.4],
            [930., 252., -8., 346., 935., -47., 0.38],
            [980., 240., -15., 314., 986., -56., 0.35],
            [1040., 232., -26., 279., 1041., -67., 0.35],
            [1095., 225., -36., 239., 1090., -76., 0.34],
            [1160., 213., -36., 218., 1150., -82., 0.12],
            [1310., 181., -31., 185., 1278., -95., 0.05],
            [1430., 165., -19., 158., 1381., -85., 0.],
        ],
    );
    let dx = p.x.abs() - x;
    let dz = p.z - z;
    let forearm = 1. - ramp(p.y, 1000., 1150.);
    let result = Vec3::new(
        (tx + dx * 0.83) * p.x.signum() - 6.,
        ty + shear * dx,
        tz + dz * (0.94 - forearm * 0.17),
    );
    if p.y >= 932. {
        result
    } else {
        hand(p).lerp(result, ramp(p.y, 860., 932.))
    }
}

// The donor toes splay laterally. The reference feet point more nearly
// forwards. Apply the same adjustment to all tarsals and distal tissues.
fn leg(p: Vec3) -> Vec3 {
    let [_, y, x, tx, z, tz] = mix(
        p.y,
        &[
            [0., 9., 80., 135., -44., -86.],
            [85., 90., 80., 135., -44., -89.],
            [260., 257., 90., 130., -52., -98.],
            [443., 445., 82., 117., -23., -61.],
            [640., 614., 88., 118., -20., -66.],
            [800., 766., 105., 122., -16., -75.],
            [950., 906., 100., 110., -16., -81.],
        ],
    );
    let foot = (1. - ramp(p.y, 60., 160.)) * ramp(p.z, -54., 110.);
    let side = p.x.signum();
    let xoff = (p.x.abs() - x) * (0.94 - 0.26 * foot);
    // Match the medial leg surface, especially the knee and proximal
    // thigh. The same field carries fascia, nerves and vascular branches.
    let medial = mix(
        y,
        &[
            [315., 0.],
            [385., 11.],
            [445., 30.],
            [528., 38.],
            [610., 27.],
            [680., 29.],
            [748., 34.],
            [818., 0.],
        ],
    )[1];
    let spread = tx + (xoff - foot * 3.) - p.x.abs();
    let lateral = p.x.abs() + spread * ramp(p.x.abs(), 0., 60.);
    // Taper before the femoral shaft. A taper wider than the largest
    // offset keeps the transverse mapping strictly increasing.
    let inner = medial * ramp(lateral, 0., 26.) * ((76. - lateral) / 46.).clamp(0., 1.);
    Vec3::new(
        side * (lateral + inner) - 9.,
        y + 14. * foot * (1. - ramp(p.y, 15., 70.)),
        tz + (p.z - z) * (1.01 - 0.04 * foot) + 5. - 9. * ramp(p.x, -45., 45.),
    )
}

fn map(point: Vec3) -> Vec3 {
    let p = point * 1000.;
    let arm_start = mix(
        p.y,
        &[
            [675., 187.],
            [920., 177.],
            [1100., 148.],
            [1160., 148.],
            [1320., 144.],
            [1420., 153.],
        ],
    )[1];
    let arm_weight = ramp(p.x.abs(), arm_start, arm_start + 33.)
        * (1. - ramp(p.y, 1350., 1420.))
        * ramp(p.y, 660., 697.);
    let torso = if p.y > 665. { axial(p) } else { Vec3::ZERO };
    let core = if p.y < 899. {
        leg(p).lerp(torso, ramp(p.y, 665., 899.))
    } else {
        torso
    };
    core.lerp(arm(p), arm_weight) * 0.001
}

// Local residuals in the HRA frame, calibrated separately on each side.
// Recenter the hindfoot and the branches on the dorsum together.
// The medial and lateral malleoli belong to the fixed HRA bones.
// Taper the shift below them for the surrounding soft tissue.
fn ankle_offset(p: Vec3, name: &str) -> Vec3 {
    if p.y < 190. {
        let follows_foot = name.starts_with("Talus.")
            || name.starts_with("Calcaneus.")
            || name.starts_with("Calcaneal tendon.")
            || name.contains("talocalcaneal")
            || name.starts_with("Talocalcaneal")
            || name.contains("dorsal cutaneous nerve of foot")
            || name.starts_with("Superficial fibular nerve.")
            || name.starts_with("Dorsalis pedis artery.")
            || name.starts_with("Lateral tarsal artery.")
            || name.starts_with("Tendon of extensor digitorum longus.");
        let top = if follows_foot {
            1. - ramp(p.y, 110., 190.)
        } else {
            1. - ramp(p.y, 36., 65.)
        };
        let w = ramp(p.y, 23., 67.) * top * (1. - ramp(p.z, -55., 35.)) * ramp(p.z, -165., -113.);
        return w * if p.x > 0. {
            Vec3::new(11., -1., 1.)
        } else {
            Vec3::new(-15., -1., 0.)
        };
    }
    Vec3::ZERO
}

// The source tendon fans out into two different heights. Match its
// proximal sheet to the distal Denver calf contours on each side,
// leaving the calcaneal insertion and both muscle bellies unchanged.
fn calf_offset(p: Vec3) -> Vec3 {
    let w = ramp(p.y, 100., 223.);
    let lateral = ramp((p.x + 9.).abs(), 101., 125.);
    let (medial, outer) = if p.x > 0. {
        (Vec3::new(0., 51., -4.), Vec3::new(-1., 46., -9.))
    } else {
        (Vec3::new(0., 45., -4.), Vec3::new(-2., 43., -15.))
    };
    w * medial.lerp(outer, lateral)
}

fn local_offset(q: Vec3, name: &str) -> Vec3 {
    let p = q * 1000.;
    let left = p.x > -9.;
    let medial = (p.x + 9.).abs();
    let delta = if p.y < 190. {
        ankle_offset(p, name)
    } else if name.starts_with("Clavicle.") || name.contains("sternoclavicular") {
        // Leave the acromial end fixed.
        let w = 1. - ramp(medial, 30., 96.);
        w * if left {
            Vec3::new(10., 4., 6.)
        } else {
            Vec3::new(-3.5, 2.5, -3.5)
        }
    } else if name.starts_with("Internal jugular vein.") {
        // Route the confluences clear of the HRA carotid and
        // brachiocephalic artery. Keep the cranial ends fixed.
        if left {
            Vec3::new(3., 0., 7.) * (1. - ramp(p.y, 1409., 1450.))
        } else {
            Vec3::new(-6., 0., 0.) * (1. - ramp(p.y, 1405., 1432.))
        }
    } else if name == "Left subclavian vein" {
        Vec3::new(2., -1., 6.) * (1. - ramp(p.x, 18., 45.))
    } else if name.starts_with("Femoral nerve.") || name.starts_with("Genitofemoral nerve.") {
        let w = (1. - ramp(medial, 32., 75.)) * ramp(p.y, 980., 1030.);
        w * if left {
            Vec3::new(6., 0., 10.)
        } else {
            Vec3::new(-4., 5., 0.)
        }
    } else if name.starts_with("Sciatic nerve.") {
        // The three proximal runs pass the sacrum at different depths.
        // Taper before the distal branches and behind the ischial surface.
        let upper = ramp(p.y, 856., 882.);
        let posterior = ramp(-p.z, 133., 151.);
        let shift = if left { 5. } else { 6.5 };
        let lower = ramp(p.y, 720., 764.) * (1. - ramp(p.y, 815., 850.));
        Vec3::new(
            (if left { 4. } else { -6. }) * ramp(p.y, 899., 922.),
            0.,
            upper * (shift + 3. * posterior) - 6. * lower,
        )
    } else {
        Vec3::ZERO
    };
    let tendon = if matches!(name, "Calcaneal tendon.l" | "Calcaneal tendon.r") {
        calf_offset(p)
    } else {
        Vec3::ZERO
    };
    (delta + tendon) * 0.001
}

// The medial edges of the donor aponeuroses leave a narrow gap along
// the reference omentum. Preserve the organ and fit the linea alba to
// those edges, allowing for the coarser triangle spacing at LOD1.
fn register(point: Vec3, name: &str) -> Vec3 {
    let mut q = map(point);
    if name == "Linea alba" {
        let y = q.y * 1000.;
        let weight = ramp(y, 817., 865.) * (1. - ramp(y, 1018., 1070.));
        let mid = mix(y, &[[865., -9.], [970., -8.], [1096., -7.]])[1];
        let dx = q.x * 1000. - mid;
        q.x += 0.003 * weight * (dx / 3.).clamp(-1., 1.);
        q.z += weight
            * mix(
                y,
                &[[865., 0.008], [932., 0.007], [975., 0.004], [1018., 0.006]],
            )[1];
    }
    q + local_offset(q, name)
}

// Preserve complete cross sections where the two sources meet.
pub(crate) fn preserve(name: &str) -> bool {
    vessels::guide(name).is_some()
}

fn missing(obj: &RawObjectMeta) -> bool {
    let name = obj.za_name.trim_end_matches(".l").trim_end_matches(".r");
    let has = |col: &str| obj.za_collections.iter().any(|c| c == col);
    let peripheral = obj
        .za_collections
        .iter()
        .any(|c| c.ends_with(" limb") || c.ends_with(" foot") || c.ends_with(" hand"));
    let lower = name.to_ascii_lowercase();
    if [
        "penis",
        "penile",
        "testicular",
        "spermatic",
        "prostatic",
        "scrot",
        "deferens",
        "pudendal",
        "genital branch",
        "pubo-analis",
        "anal sphincter",
        "cremaster",
    ]
    .iter()
    .any(|s| lower.contains(s))
    {
        return false;
    }
    match obj.root_system_collection.as_deref() {
        Some("1: Skeletal system") => {
            !name.starts_with("Vertebra ")
                && !matches!(
                    name,
                    "Atlas (C1)"
                        | "Axis (C2)"
                        | "Body of sternum"
                        | "Manubrium of sternum"
                        | "Xiphoid process"
                        | "Hip bone"
                        | "Sacrum"
                        | "Coccyx"
                        | "Femur"
                        | "Tibia"
                        | "Fibula"
                        | "Patella"
                        | "Thyroid cartilage"
                        | "Arytenoid cartilage"
                        | "Cricoid cartilage"
                        | "Corniculate cartilage"
                )
        }
        // Use the reference pelvis, knee and ocular structures. Limit
        // additional gliding and connective surfaces to the fitted bones.
        Some("3: Joints") => {
            has("Left upper limb")
                || has("Right upper limb")
                || has("Left foot")
                || has("Right foot")
                || has("Sternoclavicular joint")
                || (has("Head") && name != "Lateral temporomandibular ligament")
                || lower.contains("costal")
        }
        Some("4: Muscular system") => {
            !has("Pelvis")
                && (!has("Muscles of lower limb") || obj.bbox_max[1] < 0.46)
                && !matches!(
                    name,
                    "Superior rectus muscle"
                        | "Inferior rectus muscle"
                        | "Medial rectus muscle"
                        | "Lateral rectus muscle"
                        | "Inferior oblique muscle"
                        | "Superior oblique muscle"
                        | "Trochlea of superior oblique muscle"
                )
        }
        Some("5: Cardiovascular system") => {
            (preserve(&obj.za_name)
                || peripheral
                || has("Head")
                || has("Neck")
                || lower.contains("axillary")
                || lower.contains("subclavian")
                || lower.contains("intercostal"))
                && !lower.contains("retinal")
                && !lower.contains("ciliary")
        }
        Some("6: Lymphoid organs") => {
            lower.contains("node") && (peripheral || has("Head") || has("Neck"))
        }
        Some("7: Nervous system & Sense organs") => {
            (has("Brain") || has("Peripheral nervous system") || has("Nerves"))
                && !lower.contains("optic nerve")
                && !lower.contains("optic chiasm")
        }
        _ => false,
    }
}

fn verify_pose(meta: &RawSceneMeta) -> Result<()> {
    ensure!(
        meta.schema_version == 4,
        "Registration expects raw Z-Anatomy v4"
    );
    for (name, expected) in [
        ("Sclera.l", [31., 1591., 63.]),
        ("Body of sternum", [0., 1299., 100.]),
        ("Humerus.l", [197., 1246., -27.]),
        ("Third metacarpal bone.l", [271., 802., 27.]),
        ("Sacrum", [0., 923., -49.]),
        ("Femur.l", [90., 657., -20.]),
        ("Patella.r", [-84., 444., 7.]),
        ("Calcaneus.l", [78., 37., -54.]),
    ] {
        let o = meta
            .objects
            .iter()
            .find(|r| r.za_name == name)
            .with_context(|| format!("Missing donor anchor {name}"))?;
        let center = (Vec3::from(o.bbox_min) + Vec3::from(o.bbox_max)) * 500.;
        ensure!(
            center.distance(expected.into()) < 1.,
            "Unexpected donor pose at {name}"
        );
    }
    Ok(())
}

fn bounds(obj: &mut RawObjectMeta, mesh: &crate::IndexedMesh) -> Result<()> {
    let mut min = Vec3::splat(f32::INFINITY);
    let mut max = -min;
    for &p in &mesh.positions {
        min = min.min(p.into());
        max = max.max(p.into());
    }
    obj.polygon_count = u32::try_from(mesh.indices.len() / 3)?;
    obj.bbox_min = min.into();
    obj.bbox_max = max.into();
    Ok(())
}

pub fn add(
    scene: &mut hra::Scene,
    dir: &Path,
    rows: &[Ta2Row],
    options: &BakeOptions,
) -> Result<String> {
    let metadata = fs::read(dir.join("raw_scene_meta.json"))?;
    let raw: RawSceneMeta = serde_json::from_slice(&metadata)?;
    verify_pose(&raw)?;
    // Resolve the original source names before moving anything. A matching
    // reference concept wins, including Denver parts with nonstandard IDs.
    let catalog = |meta, hra| {
        source_catalog(
            meta,
            rows,
            &HashMap::new(),
            LicenseProfile::Publishable,
            options,
            hra,
        )
        .0
    };
    let reference = catalog(&scene.0, true);
    vessels::check_coverage(&reference)?;
    let native: HashSet<_> = reference
        .structures
        .into_iter()
        .filter_map(|s| s.ta2_code)
        .collect();
    let donor = catalog(&raw, false);
    let eligible: HashSet<_> = donor
        .structures
        .iter()
        .filter(|s| s.region_id != av_core::schema::RegionId::Pelvis || vessels::bridge(&s.za_name))
        .filter(|s| s.ta2_code.as_ref().is_none_or(|c| !native.contains(c)))
        .map(|s| s.za_name.as_str())
        .collect();
    let selected: HashSet<_> = raw
        .objects
        .iter()
        .filter(|o| eligible.contains(o.za_name.as_str()) && missing(o))
        .map(|o| o.za_name.clone())
        .collect();
    let glb = fs::read(dir.join("raw_geometry.glb"))?;
    let mut meshes = HashMap::new();
    for ext in read_geometry(&glb, true)? {
        meshes.insert(
            ext.za_name.clone().unwrap_or_else(|| ext.node_name.clone()),
            ext,
        );
    }
    scene.0.blender_version = raw.blender_version;
    scene.0.texts = raw.texts;
    for mut leader in raw
        .leaders
        .into_iter()
        .filter(|l| selected.contains(&l.owner))
    {
        for p in leader.points.iter_mut().chain([&mut leader.origin]) {
            *p = register(Vec3::from(*p), &leader.owner).into();
        }
        scene.0.leaders.push(leader);
    }
    for mut obj in raw.objects {
        let name = &obj.za_name;
        ensure!(
            !fit::reference(name) && obj.root_system_collection.as_deref() != Some(hra::EXTERIOR),
            "Donor uses reserved HRA identity {name}"
        );
        let license = classify_z_anatomy_license(name, &obj.za_collections);
        // Keep restricted records for the standard exclusion report. They
        // supply no vertices to the fit, attribution set or output shards.
        if !license.publishable {
            scene.0.objects.push(obj);
            continue;
        }
        let patch = obj.root_system_collection.as_deref() == Some(attachments::PATCHES)
            && obj
                .parent_za_name
                .as_ref()
                .is_some_and(|parent| selected.contains(parent));
        if !(selected.contains(name) || patch) || obj.polygon_count <= 1 {
            scene.2.push(name.clone());
            continue;
        }
        let mut ext = meshes
            .remove(name)
            .with_context(|| format!("Missing donor geometry {name}"))?;
        for pos in &mut ext.mesh.positions {
            let q = register(Vec3::from(*pos), name);
            ensure!(q.is_finite(), "Invalid donor point on {name}");
            *pos = q.into();
        }
        vessels::align(name, &mut ext)?;
        rims::join(name, &mut ext, &scene.1)?;
        bounds(&mut obj, &ext.mesh)?;
        fit::normals(&mut ext.mesh)?;
        scene.0.objects.push(obj);
        scene.1.push(ext);
    }
    rims::finish(scene)?;
    scene.2.sort();
    Ok(format!("{}:{}", sha256_hex(&glb), sha256_hex(&metadata)))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn local_registration_keeps_remote_endpoints_fixed() {
        for (p, name) in [
            ([0.14, 0.01, -0.1], "Calcaneus.l"),
            ([-0.14, 0.1, 0.05], "Metatarsal.r"),
            ([0.15, 1.35, -0.08], "Clavicle.l"),
            ([-0.12, 0.6, -0.08], "Sciatic nerve.r"),
            ([0.08, 0.9, -0.09], "Femoral nerve.l"),
        ] {
            assert_eq!(local_offset(p.into(), name), Vec3::ZERO);
        }
        let ankle = Vec3::new(0.13, 0.09, -0.09);
        for name in [
            "Great saphenous vein.l",
            "Small saphenous vein.l",
            "Sural nerve.l",
        ] {
            assert_eq!(local_offset(ankle, name), Vec3::ZERO);
        }
        assert!(local_offset(ankle, "Talus.l").x > 0.);
    }

    #[test]
    fn shoulder_fingers_and_ankles_stay_on_their_own_side() {
        for x in [-1., 1.] {
            for (p, t) in [
                ([0.197, 1.246, -0.027], [0.20, 1.215, -0.085]),
                ([0.271, 0.802, 0.027], [0.397, 0.841, -0.032]),
                ([0.078, 0.037, -0.054], [0.134, 0.045, -0.098]),
            ] {
                let side = Vec3::new(x, 1., 1.);
                let actual = map(Vec3::from(p) * side);
                assert!(
                    actual.distance(Vec3::from(t) * side) < 0.025,
                    "{p:?} mapped to {actual:?}"
                );
            }
        }
    }
}
