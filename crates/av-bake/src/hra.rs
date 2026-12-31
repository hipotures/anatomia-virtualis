//! Import the pinned HuBMAP reference set in its own coordinate system.
//! Only this verified binary can use the separate attribution path.
use crate::{ExtractedGlbMesh, IndexedMesh};
use anyhow::{Context, Result, ensure};
use av_core::license::LicenseClassification;
use av_core::schema::{
    AttributionRecord, IdentityConflict, Laterality, RawObjectMeta, RawSceneMeta, sha256_hex,
};
use glam::{Mat3, Mat4, Vec3};

const DIGEST: &str = "95f0c3d2f918582608692ca1139e8bdb18c147a16470e9ee9af8b276bd77c422";
pub const URL: &str = "https://lod.humanatlas.io/ref-organ/united-female/v1.10/";
pub const SKIN: &str = "VH_F_skin";
pub const EXTERIOR: &str = "VH_F_integumentary_system";

/// Display-only translations scoped to the pinned reference. Never use these
/// to infer TA2 identity, registration, material, laterality or license.
pub fn polish(label: &str) -> Option<&'static str> {
    use std::{collections::HashMap, sync::OnceLock};
    static LABELS: OnceLock<HashMap<&str, &str>> = OnceLock::new();
    LABELS
        .get_or_init(|| {
            include_str!("../data/hra_pl.tsv")
                .lines()
                .map(|line| line.split_once('\t').expect("HRA label pair"))
                .collect()
        })
        .get(label.to_ascii_lowercase().as_str())
        .copied()
}

#[test]
fn check_polish_glossary() {
    let mut keys = std::collections::BTreeSet::new();
    for row in include_str!("../data/hra_pl.tsv").lines() {
        let (key, value) = row.split_once('\t').unwrap();
        assert!(keys.insert(key) && !value.is_empty() && !value.contains('\t'));
        assert_eq!(polish(&key.to_ascii_uppercase()), Some(value));
    }
}

pub fn license() -> LicenseClassification {
    LicenseClassification {
        license_tag: "CC-BY-4.0",
        attribution_id: "hra-united-female-v1.10",
        publishable: true,
        exclusion_reason: None,
    }
}

pub fn attribution() -> AttributionRecord {
    AttributionRecord { id:license().attribution_id.into(), license_tag:license().license_tag.into(),
        title:"HRA United Female v1.10 · Kristen Browne and Heidi Schlehlein (2026)".into(),
        source_url:URL.into(), notes:"HuBMAP Human Reference Atlas, based on the NLM Visible Human Dataset. https://doi.org/10.48539/HBM637.DWBM.744 · https://creativecommons.org/licenses/by/4.0/ · Contour exterior and selected internal structures, translated, regrouped, shaded and simplified for this viewer.".into() }
}

pub fn side(name: &str) -> Laterality {
    if name.starts_with("VHF:left-") || name.split('_').any(|s| matches!(s, "L" | "left")) {
        Laterality::Left
    } else if name.starts_with("VHF:right-") || name.split('_').any(|s| matches!(s, "R" | "right"))
    {
        Laterality::Right
    } else {
        Laterality::Midline
    }
}

fn classify(system: &str, name: &str) -> (&'static str, &'static str) {
    // These are rendering proxies, not TA2 aliases.
    match name {
        "VH_F_optic_chiasm" => return ("Nervous", "Brain-Inner"),
        "VH_F_optic_disc_L" | "VH_F_optic_disc_R" => return ("Nervous", "Eye"),
        "VH_F_tendon_of_quadriceps_femoris_L" | "VH_F_tendon_of_quadriceps_femoris_R" => {
            return ("Muscular system", "Tendon");
        }
        "VH_F_meniscus_L" | "VH_F_meniscus_R" => return ("Joints", "Cartilage"),
        "VH_F_aortic_arch"
        | "VH_F_celiac_trunk"
        | "VH_F_left_marginal_branch"
        | "VH_F_posterior_left_ventricular_branch" => return ("Cardiovascular", "Artery"),
        "VH_F_coronary_sinus" => return ("Cardiovascular", "Vein"),
        "VH_F_pulmonary_trunk" | "VH_F_pulmonary_artery_L" | "VH_F_pulmonary_artery_R" => {
            return ("Cardiovascular", "Pulmonary artery");
        }
        _ if name.starts_with("VH_F_pulmonary_vein_") => {
            return ("Cardiovascular", "Pulmonary vein");
        }
        "VH_F_dura_mater_left" | "VH_F_dura_mater_right" => return ("Nervous", "Fascia"),
        "VH_F_epiploic_appendage_of_transverse_colon" => return ("Visceral", "Fat"),
        "VH_F_ileum"
        | "VH_F_jejenum"
        | "VH_F_ileum_terminal"
        | "VH_F_rectum"
        | "VH_F_caecum"
        | "VH_F_vermiform_appendix"
        | "VH_F_duodenum_superior"
        | "VH_F_duodenum_descending"
        | "VH_F_duodenum_ascending"
        | "VH_F_duodenum_horizontal" => return ("Visceral", "Intestine"),
        _ => {}
    }
    // These paired meshes belong to the mammary glands, unlike the
    // separate abdominal specimens from the VHFAdipose collection.
    if matches!(name, "VH_F_fat_L" | "VH_F_fat_R") {
        return ("Visceral", "Fat");
    }
    if name.contains("ligament") {
        return ("Joints", "Ligament");
    }
    if name.contains("cartilage")
        || name.starts_with("VH_F_intervertebral_disk_")
        || name.contains("anulus_fibrosus")
        || name.contains("nucleus_pulposus")
    {
        return ("Joints", "Cartilage");
    }
    if name.contains("muscle") {
        return ("Muscular system", "Muscle");
    }
    if name.contains("nerve") {
        return ("Nervous", "Nerve");
    }
    if name.contains("vein") || name.contains("vena_cava") {
        return ("Cardiovascular", "Vein");
    }
    if name.contains("arter") || name.contains("aorta") {
        return ("Cardiovascular", "Artery");
    }
    if name.contains("brain") {
        return ("Nervous", "Brain");
    }
    if name.contains("lung") || name.contains("bronch") {
        return ("Visceral", "Lung");
    }
    if name.contains("intestine") || name.contains("colon") || name.contains("stomach") {
        return ("Visceral", "Intestine");
    }
    match system {
        "VH_F_lower_limb" | "VH_F_skeletal_system" => ("Skeletal", "Bone"),
        "VH_F_nervous_system" if name.contains("spinal") => ("Nervous", "Nerve"),
        "VH_F_nervous_system" => ("Nervous", "Eye"),
        "VH_F_lymphatic_system" => ("Lymphoid", "Organ"),
        "VH_F_circulatory_system" => ("Cardiovascular", "Organ"),
        "VH_F_muscular_system" => ("Muscular system", "Muscle"),
        _ => ("Visceral", "Organ"),
    }
}

// The Maya export splits normals at polygon boundaries. Shared positions
// must have a common index before simplification, within each part only.
fn weld(positions: Vec<[f32; 3]>, normals: Vec<[f32; 3]>, mut indices: Vec<u32>) -> IndexedMesh {
    let mut ids = std::collections::HashMap::new();
    let mut vertices = Vec::new();
    let mut sums = Vec::new();
    let mut fallback = Vec::new();
    let mut remap = Vec::with_capacity(positions.len());
    for (p, n) in positions.into_iter().zip(normals) {
        let id = *ids.entry(p.map(f32::to_bits)).or_insert_with(|| {
            vertices.push(p);
            sums.push(Vec3::ZERO);
            fallback.push(Vec3::from(n));
            vertices.len() - 1
        });
        sums[id] += Vec3::from(n);
        remap.push(id as u32);
    }
    for index in &mut indices {
        *index = remap[*index as usize];
    }
    let normals = sums
        .into_iter()
        .zip(fallback)
        .map(|(n, f)| n.normalize_or(f).to_array())
        .collect();
    IndexedMesh::from_pos_nrm_idx(vertices, normals, indices)
}

// Keep the raw extras separate from the display name. In v1.10 the two
// vein nodes repeat arterial metadata and the cardiac branch loses its
// identity if "Left" is removed for the general TA2 lookup.
fn identity_conflict(name: &str, extras: &serde_json::Value) -> Result<Option<IdentityConflict>> {
    if !matches!(
        name,
        "VH_F_left_marginal_branch" | "VH_F_inferior_mesenteric_vein" | "VH_F_superior_rectal_vein"
    ) {
        return Ok(None);
    }
    let raw = |key: &str| {
        extras[key]
            .as_str()
            .map(str::to_owned)
            .with_context(|| format!("Missing HRA {key} for {name}"))
    };
    Ok(Some(IdentityConflict {
        label: raw("label")?,
        ontology_id: raw("ontologyid")?,
        source_organ: raw("glb_file_of_single_organs")?,
    }))
}

fn visit(
    node: gltf::Node<'_>,
    parent: Mat4,
    system: &str,
    blob: &[u8],
    supplement: bool,
    out: &mut (RawSceneMeta, Vec<ExtractedGlbMesh>, Vec<String>),
) -> Result<()> {
    let name = node.name().context("Missing HRA node name")?;
    let matrix = parent * Mat4::from_cols_array_2d(&node.transform().matrix());
    for child in node.children() {
        visit(child, matrix, system, blob, supplement, out)?;
    }
    let Some(mesh) = node.mesh() else {
        return Ok(());
    };
    if supplement && !crate::fit::pelvis(name) && !name.starts_with("VH_F_ilium_") {
        return Ok(());
    }
    let extras: serde_json::Value = serde_json::from_str(
        node.extras()
            .as_ref()
            .context("Missing HRA metadata")?
            .get(),
    )?;
    let group = extras["anatomical_structure_of"]
        .as_str()
        .unwrap_or_default();
    // Exclude separate specimens and high-resolution
    // sub-atlases. Retain their exact IDs in the coverage report.
    if !name.starts_with("VH_F_") || matches!(group, "#VHFPlacenta" | "#VHFMouth" | "#VHFAdipose") {
        out.2.push(name.into());
        return Ok(());
    }
    let conflict = identity_conflict(name, &extras)?;
    let mut label = extras["label"]
        .as_str()
        .filter(|s| !s.is_empty() && *s != "-")
        .map(str::to_owned)
        .unwrap_or_else(|| name.trim_start_matches("VH_F_").replace('_', " "));
    let node_side = side(name);
    if conflict.is_some() {
        let node_label = name.trim_start_matches("VH_F_").replace('_', " ");
        label = format!("Unverified · {node_label}");
    } else if matches!(node_side, Laterality::Left | Laterality::Right) {
        for side in ["Left ", "Right ", "left ", "right "] {
            label = label.replace(side, "");
        }
        // TA2 assigns four distinct codes. The inferior pair's extras.label
        // sides are reversed in v1.10. Node suffix and bounds agree on both.
        if name.starts_with("VH_F_pulmonary_vein_") {
            let prefix = if node_side == Laterality::Left {
                "Left"
            } else {
                "Right"
            };
            label = format!("{prefix} {label}");
        }
    }
    let label = match label.to_ascii_lowercase().as_str() {
        "optic chiasma" => "Optic chiasm".into(),
        "optic nerve" => "Optic nerve (II)".into(),
        "superior rectus" | "inferior rectus" | "medial rectus" | "lateral rectus"
        | "superior oblique" | "inferior oblique" => format!("{label} muscle"),
        "arch of aorta" => "Aortic arch".into(),
        "celiac trunk" => "Coeliac trunk".into(),
        "brachiocephalic artery" => "Brachiocephalic trunk".into(),
        "lung hilus" => "Hilum of lung".into(),
        "manubrium" => "Manubrium of sternum".into(),
        "uterovesical pouch" => "Vesico-uterine pouch".into(),
        "uterine cervix" => "Cervix of uterus".into(),
        "rectus femoris" => "Rectus femoris muscle".into(),
        "tendon of quadriceps femoris" => "Tendon of quadriceps femoris muscle".into(),
        "uterine vein" => "Uterine veins".into(),
        "fimbria of uterine tube" => "Fimbriae of uterine tube".into(),
        "ovarian ligament" => "Proper ovarian ligament".into(),
        "mammary lobe" => "Lobes of mammary gland".into(),
        "main lactiferous duct" => "Lactiferous ducts".into(),
        "lactiferous sinus" => "Lactiferous sinuses".into(),
        "suspensory ligament of breast" => "Suspensory ligaments of breast".into(),
        "female areola" => "Areola".into(),
        "areolar tubercle" => "Areolar tubercles".into(),
        _ => label,
    };
    let (root, material) = if name == SKIN {
        (EXTERIOR, "Skin")
    } else {
        classify(system, name)
    };
    let prim = mesh.primitives().next().context("Missing primitive")?;
    ensure!(
        mesh.primitives().len() == 1 && prim.mode() == gltf::mesh::Mode::Triangles,
        "Unsupported primitive {name}"
    );
    let reader = prim.reader(|_| Some(blob));
    let normal_matrix = Mat3::from_mat4(matrix).inverse().transpose();
    let mut min = Vec3::splat(f32::INFINITY);
    let mut max = -min;
    let positions: Vec<_> = reader
        .read_positions()
        .context("Missing positions")?
        .map(|p| {
            let p = matrix.transform_point3(p.into());
            min = min.min(p);
            max = max.max(p);
            p.to_array()
        })
        .collect();
    let normals: Vec<_> = reader
        .read_normals()
        .context("Missing normals")?
        .map(|v| {
            (normal_matrix * Vec3::from(v))
                .normalize_or_zero()
                .to_array()
        })
        .collect();
    let mut indices: Vec<_> = reader
        .read_indices()
        .context("Missing indices")?
        .into_u32()
        .collect();
    ensure!(
        normals.len() == positions.len() && indices.iter().all(|&i| (i as usize) < positions.len()),
        "Invalid HRA mesh {name}"
    );
    if matrix.determinant() < 0. {
        for face in indices.as_chunks_mut::<3>().0 {
            face.swap(1, 2);
        }
    }
    let count = indices.len() / 3;
    let mut cols = vec![system.into(), group.into()];
    if system == "VH_F_reproductive_system"
        || name.contains("uterine")
        || name.contains("ovarian")
        || name.contains("bladder")
    {
        cols.insert(0, "Pelvis".into());
    }
    out.0.objects.push(RawObjectMeta {
        node_name: name.into(),
        za_name: name.into(),
        za_data_name: Some(label),
        identity_conflict: conflict,
        za_collections: cols,
        root_system_collection: Some(root.into()),
        parent_za_name: None,
        object_type: Some("MESH".into()),
        polygon_count: count as u32,
        material_slots: vec![material.into()],
        used_material_slots: 1,
        bbox_min: min.to_array(),
        bbox_max: max.to_array(),
    });
    out.1.push(ExtractedGlbMesh {
        node_name: name.into(),
        za_name: Some(name.into()),
        material_slots: vec![material.into()],
        tri_material_slots: vec![0; count],
        mesh: weld(positions, normals, indices),
    });
    Ok(())
}

pub type Scene = (RawSceneMeta, Vec<ExtractedGlbMesh>, Vec<String>);

pub fn read(bytes: &[u8]) -> Result<Scene> {
    ensure!(
        sha256_hex(bytes) == DIGEST,
        "Expected HRA United Female v1.10 GLB"
    );
    decode(bytes, false)
}

pub fn decode(bytes: &[u8], supplement: bool) -> Result<Scene> {
    let doc = gltf::Gltf::from_slice(bytes)?;
    let blob = doc.blob.as_deref().context("Missing binary data")?;
    let mut out = (
        RawSceneMeta {
            schema_version: av_core::schema::RAW_SCHEMA_VERSION,
            blender_version: "N/A".into(),
            source_blend: "3d-vh-f-united.glb".into(),
            filtered_counts: Default::default(),
            objects: Vec::new(),
            leaders: Vec::new(),
            texts: Default::default(),
        },
        Vec::new(),
        Vec::new(),
    );
    // Shift the complete internal set above the viewer floor without scaling organs.
    let up = Mat4::from_translation(Vec3::Y * 0.80);
    for root in doc.scenes().next().context("Missing scene")?.nodes() {
        let base = up * Mat4::from_cols_array_2d(&root.transform().matrix());
        for group in root.children() {
            visit(
                group.clone(),
                base,
                group.name().context("Missing group")?,
                blob,
                supplement,
                &mut out,
            )?;
        }
    }
    ensure!(
        supplement
            || out.0.objects.len() + out.2.len()
                == doc.nodes().filter(|n| n.mesh().is_some()).count(),
        "Missing HRA nodes"
    );
    out.2.sort();
    Ok(out)
}

#[test]
fn disputed_source_blocks_a_lexical_match_without_losing_provenance() {
    let name = "VH_F_left_marginal_branch";
    let extras = serde_json::json!({
        "label": "Left marginal artery",
        "ontologyid": "FMA:3902",
        "glb_file_of_single_organs": "VH_F_Heart&lf;",
    });
    let mut scene: RawSceneMeta = serde_json::from_str(include_str!(
        "../../../fixtures/synthetic/raw_scene_meta.json"
    ))
    .unwrap();
    scene.objects.truncate(1);
    let obj = &mut scene.objects[0];
    obj.za_name = name.into();
    obj.za_data_name = Some("Unverified · left marginal branch".into());
    obj.identity_conflict = identity_conflict(name, &extras).unwrap();
    let rows = [av_core::terminology::Ta2Row {
        ta2_code: "fixture".into(),
        name_en: name.into(),
        name_la: String::new(),
        name_pl: String::new(),
        system_id: String::new(),
        parent_ta2_code: None,
    }];
    let (manifest, report) = crate::source_catalog(
        &scene,
        &rows,
        &Default::default(),
        crate::LicenseProfile::Publishable,
        &crate::BakeOptions {
            retain_unmatched_geometry: true,
            ..Default::default()
        },
        true,
    );
    assert_eq!(report.unmatched_retained, 1);
    let part = &manifest.structures[0];
    assert_eq!(part.ta2_code, None);
    assert_eq!(part.name_pl, "Niezweryfikowane · gałąź brzeżna lewa");
    let raw = part.identity_conflict.as_ref().unwrap();
    assert_eq!(raw.label, "Left marginal artery");
    assert_eq!(raw.ontology_id, "FMA:3902");
    assert_eq!(raw.source_organ, "VH_F_Heart&lf;");
}

#[test]
fn cardiac_materials_distinguish_vessels_from_valves_and_walls() {
    for (name, material) in [
        ("VH_F_aortic_arch", "Artery"),
        ("VH_F_celiac_trunk", "Artery"),
        ("VH_F_left_marginal_branch", "Artery"),
        ("VH_F_posterior_left_ventricular_branch", "Artery"),
        ("VH_F_coronary_sinus", "Vein"),
        ("VH_F_pulmonary_trunk", "Pulmonary artery"),
        ("VH_F_pulmonary_valve", "Organ"),
        ("VH_F_aortic_valve", "Organ"),
        ("VH_F_left_ventricle", "Organ"),
    ] {
        assert_eq!(
            classify("VH_F_circulatory_system", name),
            ("Cardiovascular", material),
            "{name}"
        );
    }
}

#[test]
fn reject_unverified_source_and_check_side() {
    assert!(read(b"arbitrary input").is_err());
    assert_eq!(side("VH_F_left_ovary"), Laterality::Left);
    assert_eq!(side("VH_F_femur_R"), Laterality::Right);
    assert_eq!(side("VH_F_renal_papilla_L_a"), Laterality::Left);
    assert_eq!(side("VH_F_dura_mater_right"), Laterality::Right);
    assert_eq!(side("VH_F_lumbar_vertebra_5"), Laterality::Midline);
}
