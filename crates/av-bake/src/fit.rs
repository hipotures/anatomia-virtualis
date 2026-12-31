//! Optional, separately identified reconstructions. The base HRA catalog stays independent.
use crate::{ExtractedGlbMesh, IndexedMesh, hra};
use anyhow::{Context, Result, ensure};
use av_core::license::LicenseClassification;
use av_core::schema::{AttributionRecord, RawObjectMeta, sha256_hex};
use glam::Vec3;
use serde::Deserialize;
use std::{collections::BTreeSet, fs, path::Path};

const PELVIS: &str = "hra-united-female-v1.5";
const DENVER: &str = "denver-vhf-human-atlas";
const FILES: [(&str, &str); 4] = [
    (
        "hra-1.5.glb",
        "472567a56896b9b7890508da6501fbf858e56aaa30745365f7a71ade782b529c",
    ),
    (
        "du.json",
        "2ef9de67f0a0776a54225546c7f6accd0aec9902a6e402a270e76eafb92e867b",
    ),
    (
        "female-13.bin",
        "668fefeb88b46dc6b652fc176968a165af6c2458af8465ed4e9e3e41c35ff508",
    ),
    (
        "female-14.bin",
        "857f6e3844fb515c9328be5bba10b437167269b174fc8abc7e8b467e3bcc8b8d",
    ),
];

pub fn pelvis(name: &str) -> bool {
    name.starts_with("VH_F_ischium_") || name.starts_with("VH_F_pubis_")
}

pub fn reference(name: &str) -> bool {
    name.starts_with("VH_F_") || name.starts_with("VHF:")
}

pub fn license(name: &str) -> LicenseClassification {
    let mut tag = hra::license();
    if pelvis(name) {
        tag.attribution_id = PELVIS;
    }
    if name.starts_with("VHF:") {
        tag.attribution_id = DENVER;
    }
    tag
}

pub fn credits(list: &mut Vec<AttributionRecord>, ids: &BTreeSet<String>) {
    if ids.contains(PELVIS) {
        list.push(AttributionRecord {
            id: PELVIS.into(), license_tag: "CC-BY-4.0".into(),
            title: "HRA United Female v1.5 · Kristen Browne and Heidi Schlehlein (2023)".into(),
            source_url: "https://lod.humanatlas.io/ref-organ/united-female/v1.5/".into(),
            notes: "HuBMAP, NLM Visible Human Dataset. https://doi.org/10.48539/HBM352.BTSQ.586 · https://creativecommons.org/licenses/by/4.0/ · Eight pelvic components translated with the reference, welded and simplified.".into(),
        });
    }
    if ids.contains(DENVER) {
        list.push(AttributionRecord {
            id: DENVER.into(), license_tag: "CC-BY-4.0".into(),
            title: "University of Denver Center for Orthopaedic Biomechanics · T. E. Andreassen, D. R. Hume, L. D. Hamilton, K. E. Walker, S. E. Higinbotham and K. B. Shelburne (2023)".into(),
            source_url: "https://digitalcommons.du.edu/visiblehuman/1/".into(),
            notes: "NLM Visible Human Female · https://doi.org/10.1038/s41597-022-01905-2 · https://creativecommons.org/licenses/by/4.0/ · HRA placement and simplification by slorksmo, https://github.com/slorksmo/Human-Atlas/blob/831234cef6e6e75977f3cc9dc810ecd370e6a5c9/public/ATTRIBUTION.md · Recentered and remeshed for this atlas. Medial gastrocnemius fitted to the calf envelope. Approximate alignment. The donor fit reports 17.4–36.1 mm bone disagreement.".into(),
        });
    }
}

fn pinned(dir: &Path, (name, hash): (&str, &str)) -> Result<Vec<u8>> {
    let data = fs::read(dir.join(name))
        .with_context(|| format!("Missing {name}. Run scripts/fetch-female-fit.sh"))?;
    ensure!(
        sha256_hex(&data) == hash,
        "Unexpected female supplement {name}"
    );
    Ok(data)
}

fn add_pelvis(scene: &mut hra::Scene, bytes: &[u8]) -> Result<()> {
    let (meta, meshes, _) = hra::decode(bytes, true)?;
    let mut counts = (0, 0);
    for (mut obj, mesh) in meta.objects.into_iter().zip(meshes) {
        let prior = scene.0.objects.iter().find(|r| r.za_name == obj.za_name);
        if pelvis(&obj.za_name) {
            ensure!(prior.is_none(), "Pelvic structure already present");
            obj.za_collections.insert(0, "Pelvis".into());
            obj.za_data_name = Some(obj.za_name[5..obj.za_name.len() - 2].replace('_', " "));
            obj.root_system_collection = Some("Skeletal".into());
            scene.0.objects.push(obj);
            scene.1.push(mesh);
            counts.0 += 1;
        } else {
            let anchor = prior.context("Missing ilium")?;
            for (p, q) in [
                (obj.bbox_min, anchor.bbox_min),
                (obj.bbox_max, anchor.bbox_max),
            ] {
                ensure!(
                    Vec3::from(p).distance(q.into()) < 0.0001,
                    "Pelvic reference frames disagree"
                );
            }
            counts.1 += 1;
        }
    }
    ensure!(counts == (8, 4), "Incomplete pelvic supplement");
    Ok(())
}

#[derive(Deserialize)]
struct Catalog {
    parts: Vec<Part>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Part {
    concept_id: String,
    name: String,
    system: String,
    chunk: usize,
    positions: usize,
    indices: usize,
    vertex_count: usize,
    index_count: usize,
    bounds: [[f32; 3]; 2],
}

// Only undo the stage translation. This residual checks the shared HRA
// coordinate frame, not the anatomical accuracy of the Denver registration.
fn stage_offset(scene: &hra::Scene, parts: &[Part]) -> Result<Vec3> {
    let mut offsets = Vec::new();
    for bone in ["femur", "patella", "tibia", "fibula"] {
        for side in ["L", "R"] {
            let suffix = format!("{bone}_{side}");
            let key = format!("HRA:{suffix}");
            let bounds = parts
                .iter()
                .find(|p| p.concept_id == key)
                .context("Missing stage reference")?
                .bounds;
            let name = format!("VH_F_{suffix}");
            let obj = scene
                .0
                .objects
                .iter()
                .find(|r| r.za_name == name)
                .context("Missing HRA reference")?;
            offsets.push(Vec3::from(obj.bbox_min) - Vec3::from(bounds[0]));
            offsets.push(Vec3::from(obj.bbox_max) - Vec3::from(bounds[1]));
        }
    }
    let mean = offsets.iter().copied().sum::<Vec3>() / offsets.len() as f32;
    ensure!(
        offsets.iter().all(|p| p.distance(mean) < 0.0001),
        "Denver stage is not a translation of HRA"
    );
    Ok(mean)
}

fn muscle_label(name: &str) -> String {
    let base = name.split(" (").next().unwrap_or(name);
    match base {
        "Biceps femoris long" | "Biceps femoris long head" => "Long head of biceps femoris",
        "Biceps femoris short" | "Biceps femoris short head" => "Short head of biceps femoris",
        "Gastrocnemius medial" => "Medial head of gastrocnemius",
        "Gastrocnemius lateral" => "Lateral head of gastrocnemius",
        "Peroneus longus" => "Fibularis longus muscle",
        "Adductor brevis"
        | "Adductor longus"
        | "Adductor magnus"
        | "Psoas major"
        | "Tensor fasciae latae"
        | "Obturator externus"
        | "Obturator internus"
        | "Extensor digitorum longus"
        | "Extensor hallucis longus"
        | "Flexor digitorum longus"
        | "Flexor hallucis longus" => base,
        _ => return format!("{base} muscle"),
    }
    .into()
}

pub fn normals(mesh: &mut IndexedMesh) -> Result<()> {
    let mut sums = vec![Vec3::ZERO; mesh.positions.len()];
    for tri in mesh.indices.as_chunks::<3>().0 {
        let [a, b, c] = tri.map(|i| Vec3::from(mesh.positions[i as usize]));
        let n = (b - a).cross(c - a);
        for &i in tri {
            sums[i as usize] += n;
        }
    }
    ensure!(sums.iter().all(|n| n.is_finite()), "Invalid fitted normals");
    mesh.normals = sums
        .into_iter()
        .map(|n| n.try_normalize().unwrap_or(Vec3::Y).to_array())
        .collect();
    Ok(())
}

fn add_muscles(scene: &mut hra::Scene, dir: &Path) -> Result<()> {
    let catalog: Catalog = serde_json::from_slice(&pinned(dir, FILES[1])?)?;
    let offset = stage_offset(scene, &catalog.parts)?;
    let bins = [pinned(dir, FILES[2])?, pinned(dir, FILES[3])?];
    let mut ids = BTreeSet::new();
    for part in catalog.parts.iter().filter(|p| p.system == "donor-muscle") {
        let name = &part.concept_id;
        ensure!(
            name.starts_with("VHF:") && ids.insert(name),
            "Ambiguous Denver structure"
        );
        // Preserve the HRA rectus femoris and its quadriceps tendon on both sides.
        if part.name.starts_with("Rectus femoris (") {
            scene.2.push(name.clone());
            continue;
        }
        let bytes = &bins[part.chunk - 13];
        let f = |i: usize| f32::from_le_bytes(bytes[i..i + 4].try_into().unwrap());
        let medial = name.ends_with("-GastrocnemiusMedial");
        let mut min = Vec3::splat(f32::INFINITY);
        let mut max = Vec3::splat(f32::NEG_INFINITY);
        let positions = (0..part.vertex_count)
            .map(|i| {
                let p = part.positions + i * 12;
                let mut v = Vec3::new(f(p), f(p + 4), f(p + 8)) + offset;
                if medial {
                    // Align the distal belly with the HRA calf. Fade the
                    // correction towards the knee and the anterior surface.
                    let weight = ((0.409 - v.y) / 0.094).clamp(0., 1.);
                    v.x += 0.026 * v.x.signum() * weight;
                    v.z += 0.010 * ((-v.z - 0.117) / 0.025).clamp(0., 1.);
                }
                min = min.min(v);
                max = max.max(v);
                v.to_array()
            })
            .collect();
        let indices: Vec<_> = bytes[part.indices..part.indices + 4 * part.index_count]
            .as_chunks::<4>()
            .0
            .iter()
            .map(|v| u32::from_le_bytes(*v))
            .collect();
        ensure!(
            indices.len().is_multiple_of(3)
                && indices.iter().all(|&i| (i as usize) < part.vertex_count),
            "Invalid Denver indices"
        );
        let mut mesh = IndexedMesh::from_pos_nrm_idx(positions, Vec::new(), indices);
        normals(&mut mesh)?;
        let count = part.index_count / 3;
        let material_slots = vec![String::from("Muscle")];
        scene.0.objects.push(RawObjectMeta {
            node_name: name.clone(),
            za_name: name.clone(),
            za_data_name: Some(muscle_label(&part.name)),
            identity_conflict: None,
            za_collections: vec!["Lower limb".into()],
            root_system_collection: Some("Muscular system".into()),
            parent_za_name: None,
            object_type: Some("MESH".into()),
            polygon_count: count as u32,
            material_slots: material_slots.clone(),
            used_material_slots: 1,
            bbox_min: min.into(),
            bbox_max: max.into(),
        });
        scene.1.push(ExtractedGlbMesh {
            node_name: name.clone(),
            za_name: Some(name.clone()),
            material_slots,
            tri_material_slots: vec![0; count],
            mesh,
        });
    }
    ensure!(ids.len() == 76, "Incomplete Denver muscle set");
    Ok(())
}

pub fn extend(scene: &mut hra::Scene, dir: &Path) -> Result<String> {
    add_pelvis(scene, &pinned(dir, FILES[0])?)?;
    add_muscles(scene, dir)?;
    scene.2.sort();
    Ok(sha256_hex(FILES.map(|(_, h)| h).concat().as_bytes()))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn separate_donor_and_reference() {
        assert_eq!(
            license("VH_F_ischium_compact_bone_R").attribution_id,
            PELVIS
        );
        assert_eq!(license("VH_F_ilium_compact_bone_R"), hra::license());
        assert_eq!(
            license("VHF:right-VastusIntermedius").attribution_id,
            DENVER
        );
        assert_eq!(
            muscle_label("Peroneus longus (right)"),
            "Fibularis longus muscle"
        );
        let tmp = tempfile::tempdir().unwrap();
        fs::write(tmp.path().join(FILES[1].0), b"{}").unwrap();
        assert!(pinned(tmp.path(), FILES[1]).is_err());
    }
}
