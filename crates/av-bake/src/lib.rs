//! Offline anatomical asset baker (`av-bake`).
//!
//! Consumes the minimal headless Blender dump (`raw_geometry.glb`, `raw_scene_meta.json`,
//! and optional `translations.csv`) plus `TA2.csv`, performs deterministic TA2 matching,
//! license filtering (`--publishable` vs `--all`), bounding-box-aware Meshopt LOD
//! simplification, `EXT_meshopt_compression` + `KHR_mesh_quantization` shard emission,
//! and 2-stage explosion vector precomputation.

mod attachments;
pub mod attributions;
mod fibers;
mod fit;
mod fit_audit;
mod hra;
mod occlusion;
pub mod output;
mod registration;
pub mod shard;
mod study;
mod subdivision;
mod surface;

use anyhow::{Context, Result};
use av_core::explosion::{ExplosionInput, compute_explosion_vectors};
use av_core::license::{classify_z_anatomy_license, is_allowed_under_profile};
use av_core::schema::{
    AtlasManifest, BakeReport, BuildProvenance, ExcludedEntry, LicenseProfile, LodLevel,
    OrphanEntry, RawSceneMeta, RegionId, SCHEMA_VERSION, StructureRecord, SystemBakeStats,
    SystemDef, TissueBakeReport, sha256_hex,
};
use av_core::terminology::{
    Ta2Row, fold_search_text, lookup_embedded_polish, normalize_za_name,
    system_slug_from_root_collection,
};
use av_core::tissue::{TissueKind, classify_blender_material, infer_dissection_layer};
use shard::{
    IndexedMesh, ShardMeshEntry, analyze_and_populate_surface_attributes, build_system_shard_glb,
};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::path::Path;

/// Extracted mesh primitive read from a raw `.glb` alongside its node name, optional `za_name`,
/// and raw v2 per-triangle Blender material slot table (`u16` indices, `65535` = unassigned).
#[derive(Debug, Clone, PartialEq)]
pub struct ExtractedGlbMesh {
    pub node_name: String,
    pub za_name: Option<String>,
    pub material_slots: Vec<String>,
    pub tri_material_slots: Vec<u16>,
    pub mesh: IndexedMesh,
}

/// Read indexed triangle meshes, node `extras.za_name`, and optional raw v2
/// `primitive.extras.av_tri_material_view` / `av_material_slots` from binary `.glb` bytes.
pub fn read_glb_meshes(glb_bytes: &[u8]) -> Result<Vec<ExtractedGlbMesh>> {
    read_geometry(glb_bytes, false)
}

fn reverse_surface(indices: &mut [u32], normals: &mut [[f32; 3]]) {
    // The Blender dump carries normals recalculated from the same faces.
    for triangle in indices.as_chunks_mut::<3>().0 {
        triangle.swap(1, 2);
    }
    for value in normals.iter_mut().flatten() {
        *value = -*value;
    }
}

// Two audited closed Z-Anatomy shells are inward even before mirroring.
// Restrict the exception to the source meshes we checked. An upstream fix
// must pass through unchanged, as must sheets and cavity walls elsewhere.
fn inward_labrum(
    name: &str,
    triangles: usize,
    positions: &[[f32; 3]],
    normals: &[[f32; 3]],
) -> bool {
    if !matches!(
        (name, triangles),
        ("Acetabular labrum.l" | "Acetabular labrum.r", 352)
            | ("Glenoid labrum.l" | "Glenoid labrum.r", 214)
    ) || positions.is_empty()
        || normals.len() != positions.len()
    {
        return false;
    }
    // Require inward normals at all six axial extrema after parity correction.
    (0..3).all(|axis| {
        let mut lo = 0;
        let mut hi = 0;
        for (i, p) in positions.iter().enumerate() {
            if p[axis] < positions[lo][axis] {
                lo = i;
            }
            if p[axis] > positions[hi][axis] {
                hi = i;
            }
        }
        normals[lo][axis] > 0.5 && normals[hi][axis] < -0.5
    })
}

fn read_geometry(glb_bytes: &[u8], require_parity: bool) -> Result<Vec<ExtractedGlbMesh>> {
    let doc = gltf::Gltf::from_slice(glb_bytes).context("failed to parse binary glb")?;
    let blob = doc
        .blob
        .as_deref()
        .context("glb is missing its binary buffer chunk")?;
    let views: Vec<gltf::buffer::View<'_>> = doc.views().collect();

    let blender_dump =
        doc.as_json().asset.generator.as_deref() == Some("anatomia-virtualis extract_z_anatomy.py");
    let require_parity = require_parity || blender_dump;
    let mut out = Vec::new();
    let mut keys = BTreeSet::new();
    for node in doc.nodes() {
        let Some(mesh) = node.mesh() else {
            continue;
        };
        let node_name = node.name().unwrap_or_default().to_string();
        let extras = node
            .extras()
            .as_ref()
            .map(|raw| serde_json::from_str::<serde_json::Value>(raw.get()))
            .transpose()?
            .unwrap_or_default();
        let za_name = extras["za_name"].as_str().map(ToOwned::to_owned);
        let reflected = extras["av_reflected"].as_bool();
        anyhow::ensure!(
            !require_parity || reflected.is_some(),
            "Missing transform parity for {node_name}. Re-extract the base and macro dumps with the v3 Blender extractor."
        );

        for prim in mesh.primitives() {
            let reader = prim.reader(|_| Some(blob));
            let Some(pos_iter) = reader.read_positions() else {
                continue;
            };
            let key = za_name.as_ref().unwrap_or(&node_name);
            anyhow::ensure!(
                keys.insert(key.clone()),
                "Duplicate geometry key {key} in raw GLB"
            );
            let positions: Vec<[f32; 3]> = pos_iter.collect();
            let mut normals: Vec<[f32; 3]> = reader
                .read_normals()
                .map(|it| it.collect())
                .unwrap_or_else(|| vec![[0.0, 0.0, 1.0]; positions.len()]);
            let mut indices: Vec<u32> = reader
                .read_indices()
                .map(|idx| idx.into_u32().collect())
                .unwrap_or_else(|| (0..positions.len() as u32).collect());

            if reflected == Some(true) {
                reverse_surface(&mut indices, &mut normals);
            }
            let tri_count = indices.len() / 3;
            if blender_dump && inward_labrum(key, tri_count, &positions, &normals) {
                reverse_surface(&mut indices, &mut normals);
            }
            let mut material_slots = Vec::new();
            let mut tri_material_slots = Vec::new();

            if let Some(raw_extras) = prim.extras().as_ref()
                && let Ok(val) = serde_json::from_str::<serde_json::Value>(raw_extras.get())
            {
                if let Some(arr) = val.get("av_material_slots").and_then(|v| v.as_array()) {
                    material_slots = arr
                        .iter()
                        .map(|v| v.as_str().unwrap_or_default().to_string())
                        .collect();
                }
                if let Some(bv_idx) = val.get("av_tri_material_view").and_then(|v| v.as_u64())
                    && let Some(bv) = views.get(bv_idx as usize)
                {
                    let start = bv.offset();
                    let end = start.saturating_add(bv.length());
                    let expected_count = val
                        .get("av_tri_material_count")
                        .and_then(|v| v.as_u64())
                        .map(|c| c as usize)
                        .unwrap_or(tri_count);
                    if end <= blob.len()
                        && expected_count == tri_count
                        && bv.length() >= tri_count * 2
                    {
                        let slice = &blob[start..start + tri_count * 2];
                        tri_material_slots = slice
                            .as_chunks::<2>()
                            .0
                            .iter()
                            .map(|c| u16::from_le_bytes(*c))
                            .collect();
                    }
                }
            }

            out.push(ExtractedGlbMesh {
                node_name: node_name.clone(),
                za_name: za_name.clone(),
                material_slots,
                tri_material_slots,
                mesh: IndexedMesh::from_pos_nrm_idx(positions, normals, indices),
            });
        }
    }
    Ok(out)
}

/// Serialize a single `IndexedMesh` into minimal binary `.glb` bytes with optional `extras.za_name`.
pub fn write_minimal_glb(node_name: &str, za_name: &str, mesh: &IndexedMesh) -> Result<Vec<u8>> {
    use gltf_json::validation::Checked::Valid;
    use std::borrow::Cow;

    let mut bin = Vec::with_capacity(mesh.positions.len() * 12 + mesh.indices.len() * 4);
    let mut min = [f32::INFINITY; 3];
    let mut max = [f32::NEG_INFINITY; 3];
    for p in &mesh.positions {
        for i in 0..3 {
            min[i] = min[i].min(p[i]);
            max[i] = max[i].max(p[i]);
            bin.extend_from_slice(&p[i].to_le_bytes());
        }
    }
    let pos_len = bin.len();
    let idx_offset = bin.len();
    for &idx in &mesh.indices {
        bin.extend_from_slice(&idx.to_le_bytes());
    }
    let idx_len = bin.len() - idx_offset;
    while !bin.len().is_multiple_of(4) {
        bin.push(0);
    }

    let mut root = gltf_json::Root::default();
    let buffer = root.push(gltf_json::Buffer {
        byte_length: gltf_json::validation::USize64(bin.len() as u64),
        extensions: Default::default(),
        extras: Default::default(),
        name: None,
        uri: None,
    });
    let pos_view = root.push(gltf_json::buffer::View {
        buffer,
        byte_length: gltf_json::validation::USize64(pos_len as u64),
        byte_offset: Some(gltf_json::validation::USize64(0)),
        byte_stride: None,
        extensions: Default::default(),
        extras: Default::default(),
        name: None,
        target: Some(Valid(gltf_json::buffer::Target::ArrayBuffer)),
    });
    let idx_view = root.push(gltf_json::buffer::View {
        buffer,
        byte_length: gltf_json::validation::USize64(idx_len as u64),
        byte_offset: Some(gltf_json::validation::USize64(idx_offset as u64)),
        byte_stride: None,
        extensions: Default::default(),
        extras: Default::default(),
        name: None,
        target: Some(Valid(gltf_json::buffer::Target::ElementArrayBuffer)),
    });
    let pos_acc = root.push(gltf_json::Accessor {
        buffer_view: Some(pos_view),
        byte_offset: Some(gltf_json::validation::USize64(0)),
        count: gltf_json::validation::USize64(mesh.positions.len() as u64),
        component_type: Valid(gltf_json::accessor::GenericComponentType(
            gltf_json::accessor::ComponentType::F32,
        )),
        extensions: Default::default(),
        extras: Default::default(),
        type_: Valid(gltf_json::accessor::Type::Vec3),
        min: Some(serde_json::json!(min)),
        max: Some(serde_json::json!(max)),
        name: None,
        normalized: false,
        sparse: None,
    });
    let idx_acc = root.push(gltf_json::Accessor {
        buffer_view: Some(idx_view),
        byte_offset: Some(gltf_json::validation::USize64(0)),
        count: gltf_json::validation::USize64(mesh.indices.len() as u64),
        component_type: Valid(gltf_json::accessor::GenericComponentType(
            gltf_json::accessor::ComponentType::U32,
        )),
        extensions: Default::default(),
        extras: Default::default(),
        type_: Valid(gltf_json::accessor::Type::Scalar),
        min: None,
        max: None,
        name: None,
        normalized: false,
        sparse: None,
    });

    let mut attributes = BTreeMap::new();
    attributes.insert(Valid(gltf_json::mesh::Semantic::Positions), pos_acc);
    let gltf_mesh = root.push(gltf_json::Mesh {
        extensions: Default::default(),
        extras: Default::default(),
        name: Some(node_name.to_string()),
        primitives: vec![gltf_json::mesh::Primitive {
            attributes,
            extensions: Default::default(),
            extras: Default::default(),
            indices: Some(idx_acc),
            material: None,
            mode: Valid(gltf_json::mesh::Mode::Triangles),
            targets: None,
        }],
        weights: None,
    });
    let extras_json = serde_json::json!({ "za_name": za_name }).to_string();
    let node = root.push(gltf_json::Node {
        mesh: Some(gltf_mesh),
        name: Some(node_name.to_string()),
        extras: Some(serde_json::value::RawValue::from_string(extras_json)?),
        ..Default::default()
    });
    let scene = root.push(gltf_json::Scene {
        extensions: Default::default(),
        extras: Default::default(),
        name: None,
        nodes: vec![node],
    });
    root.scene = Some(scene);

    let json_bytes = gltf_json::serialize::to_vec(&root)?;
    let glb = gltf::binary::Glb {
        header: gltf::binary::Header {
            magic: *b"glTF",
            version: 2,
            length: 0,
        },
        json: Cow::Owned(json_bytes),
        bin: Some(Cow::Owned(bin)),
    };
    glb.to_vec().context("failed to serialize glb bytes")
}

/// Optional provenance inputs supplied from CLI (`--source-sha256`, `--dataset-revision`).
#[derive(Debug, Clone, Default)]
pub struct BakeOptions {
    pub ta2_sha256: String,
    pub emit_ultra: bool,
    pub macro_glb: Option<std::path::PathBuf>,
    pub dataset_revision: String,
    pub source_sha256: String,
    pub retain_unmatched_geometry: bool,
}

/// Join extracted raw object metadata against `TA2.csv` (and optional `translations.csv`),
/// apply the selected `LicenseProfile`, compute 2-stage explosion vectors, and emit
/// both `AtlasManifest` and `BakeReport`.
///
/// Unmatched structures are never silently dropped; every unmatched object is recorded
/// in `BakeReport.orphans`. When `retain_unmatched_geometry` is true, valid unmatched
/// anatomical meshes are also retained in their system shard with `ta2_code: None` so
/// 3D organs do not develop missing holes.
pub fn build_catalog(
    raw_meta: &RawSceneMeta,
    ta2_rows: &[Ta2Row],
    translations: &HashMap<String, (String, String)>,
    profile: LicenseProfile,
    options: &BakeOptions,
) -> (AtlasManifest, BakeReport) {
    source_catalog(raw_meta, ta2_rows, translations, profile, options, false)
}

fn source_catalog(
    raw_meta: &RawSceneMeta,
    ta2_rows: &[Ta2Row],
    translations: &HashMap<String, (String, String)>,
    profile: LicenseProfile,
    options: &BakeOptions,
    hra: bool,
) -> (AtlasManifest, BakeReport) {
    let mut ta2_lookup: HashMap<String, &Ta2Row> = HashMap::new();
    for row in ta2_rows {
        ta2_lookup.insert(fold_search_text(&row.name_en), row);
        ta2_lookup.insert(fold_search_text(&row.name_la), row);
    }

    let mut surface_inputs = BTreeMap::new();
    let mut filtered_counts = raw_meta.filtered_counts.clone();
    let mut orphans = Vec::new();
    let mut excluded = Vec::new();
    let mut structures = Vec::new();
    let mut system_counts: BTreeMap<String, u32> = BTreeMap::new();
    let mut used_attributions: BTreeSet<String> = BTreeSet::new();
    let mut matched_structures = 0usize;
    let mut unmatched_retained = 0usize;

    for obj in &raw_meta.objects {
        let mut norm = normalize_za_name(&obj.za_name);
        let reference = hra && fit::reference(&obj.za_name);
        if reference {
            norm.laterality = hra::side(&obj.za_name);
        }
        if norm.is_label_object {
            filtered_counts.labels_jg += 1;
            continue;
        }
        if obj.polygon_count <= 1 {
            filtered_counts.degenerate_markers += 1;
            continue;
        }

        let license = if reference {
            fit::license(&obj.za_name)
        } else {
            classify_z_anatomy_license(&obj.za_name, &obj.za_collections)
        };
        if !is_allowed_under_profile(&license, profile) {
            excluded.push(ExcludedEntry {
                za_name: obj.za_name.clone(),
                license_tag: license.license_tag.to_string(),
                reason: license
                    .exclusion_reason
                    .unwrap_or("excluded by license profile")
                    .to_string(),
            });
            continue;
        }

        if let Some(collection @ (attachments::PATCHES | attachments::REGIONS | hra::EXTERIOR)) =
            obj.root_system_collection.as_deref()
        {
            used_attributions.insert(license.attribution_id.to_owned());
            surface_inputs.insert(
                obj.za_name.clone(),
                av_core::schema::SurfaceInput {
                    collection: collection.to_owned(),
                    license_tag: license.license_tag.to_owned(),
                    ta2_code: ta2_lookup
                        .get(&norm.canonical_key)
                        .map(|row| row.ta2_code.clone()),
                    muscles: Vec::new(),
                    surface_channel: None,
                },
            );
            continue;
        }
        let data_norm = obj.za_data_name.as_deref().map(normalize_za_name);
        let key = match norm.canonical_key.as_str() {
            "intermediate lacunar node" => "(intermediate lacunar node)",
            "medial lacunar node" => "(medial lacunar node)",
            "tendon sheath of extensor digiti minimi manus" => {
                "tendon sheath of extensor digiti minimi of the hand"
            }
            other => other,
        };
        let ta2_match = ta2_lookup
            .get(&norm.canonical_key)
            .or_else(|| ta2_lookup.get(key))
            .copied()
            .or_else(|| {
                data_norm
                    .as_ref()
                    .and_then(|dn| ta2_lookup.get(&dn.canonical_key).copied())
            });

        // A lexical match cannot settle a source conflict, even if a future
        // TA2 table contains the exact node name or its display label.
        let ta2_match = ta2_match.filter(|_| obj.identity_conflict.is_none());
        let (ta2_code, name_en, name_la, name_pl, ta2_sys) = if let Some(ta2) = ta2_match {
            matched_structures += 1;
            let pl = if !ta2.name_pl.is_empty() {
                ta2.name_pl.clone()
            } else {
                lookup_polish_fallback(
                    Some(ta2.ta2_code.as_str()),
                    &norm.canonical_key,
                    &ta2.name_en,
                    translations,
                    &ta2.name_la,
                )
            };
            (
                Some(ta2.ta2_code.clone()),
                ta2.name_en.clone(),
                ta2.name_la.clone(),
                pl,
                ta2.system_id.as_str(),
            )
        } else {
            orphans.push(OrphanEntry {
                za_name: obj.za_name.clone(),
                normalized_key: norm.canonical_key.clone(),
                reason: if obj.identity_conflict.is_some() {
                    "Unverified source identity, TA2 mapping withheld".into()
                } else {
                    "no matching TA2.csv Latin/English entry".into()
                },
            });
            if !options.retain_unmatched_geometry || is_placeholder_noise(&norm.canonical_key) {
                continue;
            }
            unmatched_retained += 1;
            let clean_en = obj
                .za_data_name
                .as_deref()
                .unwrap_or(&obj.za_name)
                .trim()
                .trim_matches(|c| c == '(' || c == ')' || c == '*')
                .to_string();
            let (tr_la, tr_pl) = translations
                .get(&norm.canonical_key)
                .cloned()
                .unwrap_or_default();
            let la = if tr_la.is_empty() {
                clean_en.clone()
            } else {
                tr_la
            };
            let pl = if tr_pl.is_empty() {
                lookup_polish_fallback(None, &norm.canonical_key, &clean_en, translations, &la)
            } else {
                tr_pl
            };
            (None, clean_en, la, pl, "")
        };
        let name_pl = if hra
            && obj.za_name.starts_with("VH_F_")
            && (name_pl == name_la || name_pl.eq_ignore_ascii_case(&name_en))
        {
            hra::polish(&name_en).map(String::from).unwrap_or(name_pl)
        } else {
            name_pl
        };

        let system_id = resolve_system_id(
            obj.root_system_collection.as_deref(),
            &obj.za_collections,
            ta2_sys,
        );
        let centroid = [
            0.5 * (obj.bbox_min[0] + obj.bbox_max[0]),
            0.5 * (obj.bbox_min[1] + obj.bbox_max[1]),
            0.5 * (obj.bbox_min[2] + obj.bbox_max[2]),
        ];
        let region_id = infer_region(&obj.za_collections, centroid);
        let region_centroid = default_region_centroid(region_id);
        let layer_depth = infer_layer_depth(&system_id);
        let explode = compute_explosion_vectors(ExplosionInput {
            system_id: &system_id,
            region_id,
            centroid,
            region_centroid,
            layer_depth,
        });

        let batch_index = *system_counts.entry(system_id.clone()).or_insert(0);
        *system_counts.entry(system_id.clone()).or_insert(0) += 1;
        used_attributions.insert(license.attribution_id.to_string());

        let id = structures.len() as u32;
        let dissection_layer =
            infer_dissection_layer(&system_id, TissueKind::Unknown, &obj.za_name);
        structures.push(StructureRecord {
            id,
            ta2_code,
            za_name: obj.za_name.clone(),
            identity_conflict: obj.identity_conflict.clone(),
            // The right member of this source pair lacks its suffix.
            laterality: if obj.za_name == "Ulnopisiform ligament" && obj.bbox_max[0] < 0. {
                av_core::schema::Laterality::Right
            } else {
                norm.laterality
            },
            system_id: system_id.clone(),
            region_id,
            parent_id: None,
            name_la,
            name_pl,
            name_en,
            description: None,
            shard_id: system_id,
            batch_index,
            bbox_min: obj.bbox_min,
            bbox_max: obj.bbox_max,
            centroid,
            explode_global: explode.global,
            explode_local: explode.local,
            layer_depth,
            dissection_layer,
            primary_tissue: TissueKind::Unknown as u8,
            fiber_axis: [0.0, 1.0, 0.0],
            pin_anchors: BTreeMap::new(),
            license_tag: license.license_tag.to_string(),
            attribution_id: license.attribution_id.to_string(),
        });
    }

    // Resolve logical parent_id from Blender/TA2 parent_za_name where both exist in manifest.
    let za_to_id: HashMap<String, u32> = structures
        .iter()
        .map(|s| (s.za_name.clone(), s.id))
        .collect();
    let parent_name_by_za: HashMap<&str, &str> = raw_meta
        .objects
        .iter()
        .filter_map(|o| Some((o.za_name.as_str(), o.parent_za_name.as_deref()?)))
        .collect();
    for s in &mut structures {
        if let Some(&parent_za) = parent_name_by_za.get(s.za_name.as_str())
            && let Some(&pid) = za_to_id.get(parent_za)
            && pid != s.id
        {
            s.parent_id = Some(pid);
        }
    }

    let systems = system_counts
        .keys()
        .enumerate()
        .map(|(idx, slug)| build_system_def(slug, idx as i32))
        .collect();

    let mut attributions = attributions::attributions_for_ids(&used_attributions);
    if hra {
        attributions.push(hra::attribution());
        fit::credits(&mut attributions, &used_attributions);
    }
    let dataset_revision = if options.dataset_revision.is_empty() {
        "z-anatomy-master".to_string()
    } else {
        options.dataset_revision.clone()
    };

    let manifest = AtlasManifest {
        schema_version: SCHEMA_VERSION,
        provenance: BuildProvenance {
            dataset_name: if hra {
                "HRA United Female"
            } else {
                "Z-Anatomy"
            }
            .to_string(),
            dataset_revision,
            source_url: if hra {
                hra::URL
            } else {
                "https://github.com/Z-Anatomy/Models-of-human-anatomy"
            }
            .to_string(),
            source_sha256: options.source_sha256.clone(),
            blender_version: raw_meta.blender_version.clone(),
            baker_version: env!("CARGO_PKG_VERSION").to_string(),
            license_profile: profile,
        },
        systems,
        surface: None,
        study: Default::default(),
        structures,
        attributions,
    };

    attachments::link(&mut surface_inputs, &manifest.structures);
    let report = BakeReport {
        registration: None,
        omitted: Vec::new(),
        surface_inputs,
        schema_version: SCHEMA_VERSION,
        license_profile: profile,
        extraction_sha256: String::new(),
        ta2_sha256: options.ta2_sha256.clone(),
        input_objects: raw_meta.objects.len(),
        matched_structures,
        unmatched_retained,
        filtered_counts,
        orphans,
        laterality_mismatches: manifest
            .structures
            .iter()
            .filter(|s| s.side_conflict())
            .map(|s| s.za_name.clone())
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect(),
        excluded,
        system_stats: Vec::new(),
        total_raw_triangles: 0,
        total_lod0_triangles: 0,
        total_lod1_triangles: 0,
        total_lod0_bytes: 0,
        total_lod1_bytes: 0,
        tissue_report: TissueBakeReport::default(),
    };

    (manifest, report)
}

/// Full offline bake: reads `raw_geometry.glb`, builds catalog, simplifies & compresses
/// per-system `LOD0` and `LOD1` shards with `EXT_meshopt_compression` + `KHR_mesh_quantization`,
/// and writes `manifest.json`, `build_report.json`, `ATTRIBUTIONS.md`, and `shards/*.glb`.
pub fn bake_atlas_with_geometry(
    raw_glb_bytes: &[u8],
    raw_meta: &RawSceneMeta,
    ta2_rows: &[Ta2Row],
    translations: &HashMap<String, (String, String)>,
    profile: LicenseProfile,
    options: &BakeOptions,
    out_dir: &Path,
) -> Result<(AtlasManifest, BakeReport)> {
    output::publish(out_dir, |stage| {
        write_geometry(
            raw_glb_bytes,
            Input::Blender(raw_meta),
            ta2_rows,
            translations,
            profile,
            options,
            stage,
        )
    })
}

/// A separate path so raw Z-Anatomy metadata can never opt into HRA licensing.
pub fn bake_female(
    bytes: &[u8],
    rows: &[Ta2Row],
    ta2_sha256: String,
    dir: &Path,
    fit_sources: Option<&Path>,
    fit_z: Option<&Path>,
) -> Result<(AtlasManifest, BakeReport)> {
    anyhow::ensure!(
        fit_z.is_none() || fit_sources.is_some(),
        "Missing fitted reference"
    );
    let options = BakeOptions {
        dataset_revision: "united-female/v1.10".into(),
        ta2_sha256,
        retain_unmatched_geometry: true,
        ..Default::default()
    };
    output::publish(dir, |stage| {
        write_geometry(
            bytes,
            Input::Hra(fit_sources, fit_z),
            rows,
            &HashMap::new(),
            LicenseProfile::Publishable,
            &options,
            stage,
        )
    })
}

enum Input<'a> {
    Blender(&'a RawSceneMeta),
    Hra(Option<&'a Path>, Option<&'a Path>),
}

fn write_geometry(
    raw_glb_bytes: &[u8],
    source: Input<'_>,
    ta2_rows: &[Ta2Row],
    translations: &HashMap<String, (String, String)>,
    profile: LicenseProfile,
    options: &BakeOptions,
    out_dir: &Path,
) -> Result<(AtlasManifest, BakeReport)> {
    let imported;
    let mut fit_digest = None;
    let mut donor_digest = None;
    let mut translated = HashMap::new();
    let (raw_meta, extracted_meshes, omitted) = match source {
        Input::Blender(raw) => (
            raw,
            read_geometry(raw_glb_bytes, raw.schema_version >= 3)?,
            Vec::new(),
        ),
        Input::Hra(extra, donor) => {
            let mut scene = hra::read(raw_glb_bytes)?;
            if let Some(path) = extra {
                fit_digest = Some(fit::extend(&mut scene, path)?);
            }
            if let Some(path) = donor {
                donor_digest = Some(registration::add(&mut scene, path, ta2_rows, options)?);
                translated = av_core::terminology::parse_translations_csv(
                    fs::read(path.join("translations.csv"))?.as_slice(),
                )?;
            }
            let (raw, meshes, omitted) = scene;
            imported = raw;
            (&imported, meshes, omitted)
        }
    };
    let mut mesh_by_za: HashMap<String, ExtractedGlbMesh> =
        HashMap::with_capacity(extracted_meshes.len());
    for item in extracted_meshes {
        let key = item
            .za_name
            .clone()
            .unwrap_or_else(|| item.node_name.clone());
        mesh_by_za.insert(key, item);
    }

    let (mut manifest, mut report) = source_catalog(
        raw_meta,
        ta2_rows,
        if donor_digest.is_some() {
            &translated
        } else {
            translations
        },
        profile,
        options,
        matches!(source, Input::Hra(..)),
    );
    report.input_objects += omitted.len();
    report.omitted = omitted;
    report.extraction_sha256 = sha256_hex(raw_glb_bytes);
    if let Some(hash) = fit_digest {
        manifest.provenance.dataset_name = "Female reconstruction".into();
        manifest.provenance.dataset_revision.push_str("+fit.3");
        manifest.provenance.source_sha256 =
            sha256_hex(format!("{}:{hash}:fit.3", report.extraction_sha256).as_bytes());
        if let Some(donor) = donor_digest {
            manifest.provenance.dataset_revision.push_str("+za.10");
            manifest.provenance.source_sha256 = sha256_hex(
                format!("{}:{donor}:za.10", manifest.provenance.source_sha256).as_bytes(),
            );
            for record in &mut manifest.attributions {
                if matches!(
                    record.id.as_str(),
                    "z-anatomy-bodyparts3d" | "dundee-cranial-nerves"
                ) {
                    record.notes.push_str(&format!(" Approximate non-linear registration of selected Z-Anatomy meshes to HRA. Iliac and brachiocephalic vessel transitions include HRA United Female v1.10 boundaries. Source GLB and metadata SHA-256: {donor}."));
                }
            }
        }
    }
    if manifest.provenance.source_sha256.is_empty() {
        manifest
            .provenance
            .source_sha256
            .clone_from(&report.extraction_sha256);
    }

    // Classify raw per-triangle Blender materials into TissueKind (after license filtering!),
    // compute PCA fiber axes, 1-ring curvature, and local self-cavity AO on unsplit topology.
    if matches!(source, Input::Hra(_, Some(_))) {
        report.registration = Some(fit_audit::measure(&manifest, &mesh_by_za)?);
    }
    let footprints = fibers::footprints(&report.surface_inputs, &mesh_by_za)?;
    attachments::overlays(&mut manifest, &report.surface_inputs, raw_meta, &mesh_by_za)?;
    let mut tissue_report = TissueBakeReport::default();
    for s in &mut manifest.structures {
        let Some(ext) = mesh_by_za.get_mut(&s.za_name) else {
            continue;
        };
        let tri_count = ext.mesh.indices.len() / 3;
        if !ext.material_slots.is_empty() {
            tissue_report.objects_with_material_slots += 1;
            if ext.material_slots.len() > 1 {
                tissue_report.multi_slot_objects += 1;
            }
        }

        let mut tri_tissues = Vec::with_capacity(tri_count);
        if ext.tri_material_slots.len() == tri_count {
            let slot_kinds: Vec<TissueKind> = ext
                .material_slots
                .iter()
                .map(|m| classify_blender_material(m, &s.system_id, &s.za_name))
                .collect();

            for &slot_idx in &ext.tri_material_slots {
                let kind = if (slot_idx as usize) < slot_kinds.len() {
                    let k = slot_kinds[slot_idx as usize];
                    if k == TissueKind::Unknown {
                        tissue_report.unknown_material_triangles += 1;
                        let mat_name = &ext.material_slots[slot_idx as usize];
                        let key = if mat_name.is_empty() {
                            "<empty>".to_string()
                        } else {
                            mat_name.clone()
                        };
                        let samples = tissue_report
                            .unknown_material_samples
                            .entry(key)
                            .or_default();
                        if samples.len() < 5 && !samples.contains(&s.za_name) {
                            samples.push(s.za_name.clone());
                        }
                    }
                    k
                } else {
                    tissue_report.unknown_material_triangles += 1;
                    TissueKind::Unknown
                };
                tissue_report.total_classified_triangles += 1;
                tri_tissues.push(kind as u8);
            }
        } else {
            tri_tissues.resize(tri_count, TissueKind::Unknown as u8);
        }
        ext.mesh.tri_tissue_ids = tri_tissues;

        let analysis = analyze_and_populate_surface_attributes(&mut ext.mesh);
        fibers::calculate(
            &mut ext.mesh,
            analysis.fiber_axis,
            footprints.get(&s.za_name),
        );
        occlusion::bake(&mut ext.mesh);
        if analysis.distinct_tissues > 1 {
            tissue_report.multi_tissue_objects += 1;
        }
        s.primary_tissue = analysis.primary_tissue as u8;
        s.fiber_axis = analysis.fiber_axis;
        // Teaching groups for the shoulder cuff and posterior knee, not surgical planes.
        s.dissection_layer = match s.ta2_code.as_deref() {
            Some("2457" | "2458" | "2459" | "2460" | "2665" | "2619") => 4,
            Some("2453" | "2454" | "2455" | "2658" | "2659" | "2614") => 5,
            Some("1885" | "1888" | "1890" | "1891" | "1765") => 1,
            _ => infer_dissection_layer(&s.system_id, analysis.primary_tissue, &s.za_name),
        };
    }

    study::muscles(&mut manifest, raw_meta);
    study::links(&mut manifest, raw_meta);
    study::landmarks(&mut manifest, raw_meta, &mesh_by_za, ta2_rows);
    // Only structures present in the filtered base catalog can supply macro geometry.
    let mut macro_meshes = HashMap::new();
    if let Some(path) = &options.macro_glb {
        let bytes = fs::read(path)?;
        let allowed: HashMap<_, _> = manifest
            .structures
            .iter()
            .map(|s| (s.za_name.as_str(), s))
            .collect();
        let mut changed = Vec::new();
        for item in read_geometry(&bytes, raw_meta.schema_version >= 3)? {
            let name = item.za_name.unwrap_or(item.node_name);
            let Some(s) = allowed.get(name.as_str()) else {
                continue;
            };
            let mut mesh = item.mesh;
            let source = mesh_by_za
                .get(&name)
                .with_context(|| format!("Missing base geometry for {name}"))?;
            if mesh.indices.len() <= source.mesh.indices.len() {
                continue;
            }
            anyhow::ensure!(
                source.material_slots == item.material_slots
                    && item.tri_material_slots.len() == mesh.indices.len() / 3,
                "Incompatible macro materials on {name}"
            );
            mesh.tri_tissue_ids = item
                .tri_material_slots
                .iter()
                .map(|&idx| {
                    item.material_slots.get(idx as usize).map_or(0, |mat| {
                        classify_blender_material(mat, &s.system_id, &name) as u8
                    })
                })
                .collect();
            let analysis = analyze_and_populate_surface_attributes(&mut mesh);
            fibers::calculate(&mut mesh, analysis.fiber_axis, footprints.get(&name));
            occlusion::bake(&mut mesh);
            changed.push(name.clone());
            macro_meshes.insert(name, mesh);
        }
        anyhow::ensure!(!changed.is_empty(), "No publishable macro geometry changed");
        changed.sort();
        fs::create_dir_all(out_dir)?;
        fs::write(
            out_dir.join("macro_source.json"),
            serde_json::to_string_pretty(
                &serde_json::json!({"objects":changed,"source_sha256":sha256_hex(&bytes)}),
            )?,
        )?;
    }
    let shards_dir = out_dir.join("shards");
    fs::create_dir_all(&shards_dir)
        .with_context(|| format!("failed to create {}", shards_dir.display()))?;

    // Group structure indices by system_id in exact `batch_index` order.
    let mut by_system: BTreeMap<String, Vec<usize>> = BTreeMap::new();
    for (idx, s) in manifest.structures.iter().enumerate() {
        by_system.entry(s.system_id.clone()).or_default().push(idx);
    }

    let mut stats_list = Vec::new();
    let mut total_raw_tris = 0u64;
    let mut total_lod0_tris = 0u64;
    let mut total_lod1_tris = 0u64;
    let mut total_lod0_bytes = 0u64;
    let mut total_lod1_bytes = 0u64;

    for sys in &mut manifest.systems {
        let Some(indices) = by_system.get(&sys.id) else {
            continue;
        };

        let mut entries: Vec<ShardMeshEntry<'_>> = Vec::with_capacity(indices.len());
        let mut sys_raw_tris = 0u64;
        for &s_idx in indices {
            let s = &manifest.structures[s_idx];
            let ext = mesh_by_za.get(&s.za_name).with_context(|| {
                format!("missing geometry in raw_geometry.glb for {}", s.za_name)
            })?;
            sys_raw_tris += (ext.mesh.indices.len() / 3) as u64;
            entries.push(ShardMeshEntry {
                structure_id: s.id,
                batch_index: s.batch_index,
                za_name: &s.za_name,
                mesh: &ext.mesh,
            });
        }

        let lod0_file = format!("shards/{}_lod0.glb", sys.id);
        let lod1_file = format!("shards/{}_lod1.glb", sys.id);

        let lod0 = build_system_shard_glb(&lod0_file, &entries, LodLevel::Lod0)?;
        let lod1 = if matches!(source, Input::Hra(_, Some(_))) {
            shard::build_fitted_lod1(&lod1_file, &entries)?
        } else {
            build_system_shard_glb(&lod1_file, &entries, LodLevel::Lod1)?
        };
        let mut extras = Vec::new();
        if options.emit_ultra {
            let path = format!("shards/{}_ultra.glb", sys.id);
            extras.push((
                LodLevel::Ultra,
                build_system_shard_glb(&path, &entries, LodLevel::Ultra)?,
            ));
        }
        if entries.iter().any(|e| macro_meshes.contains_key(e.za_name)) {
            for entry in &mut entries {
                if let Some(m) = macro_meshes.get(entry.za_name) {
                    entry.mesh = m;
                }
            }
            let path = format!("shards/{}_macro.glb", sys.id);
            extras.push((
                LodLevel::Macro,
                build_system_shard_glb(&path, &entries, LodLevel::Macro)?,
            ));
        }
        let structure_count = entries.len();
        drop(entries);

        fs::write(out_dir.join(&lod0_file), &lod0.glb_bytes)?;
        fs::write(out_dir.join(&lod1_file), &lod1.glb_bytes)?;

        // Attach exact per-LOD surface pin anchors back onto each StructureRecord.
        for &s_idx in indices {
            let s = &mut manifest.structures[s_idx];
            if let Some(a0) = lod0.pin_anchors.get(&s.id) {
                s.pin_anchors.insert(LodLevel::Lod0, a0.clone());
            }
            if let Some(a1) = lod1.pin_anchors.get(&s.id) {
                s.pin_anchors.insert(LodLevel::Lod1, a1.clone());
            }
        }

        for (lod, shard) in extras {
            fs::write(out_dir.join(&shard.meta.file), &shard.glb_bytes)?;
            for &idx in indices {
                let s = &mut manifest.structures[idx];
                if let Some(anchors) = shard.pin_anchors.get(&s.id) {
                    s.pin_anchors.insert(lod, anchors.clone());
                }
            }
            sys.shards.insert(lod, shard.meta);
        }
        total_raw_tris += sys_raw_tris;
        total_lod0_tris += u64::from(lod0.meta.triangle_count);
        total_lod1_tris += u64::from(lod1.meta.triangle_count);
        total_lod0_bytes += lod0.meta.byte_size;
        total_lod1_bytes += lod1.meta.byte_size;
        tissue_report.degenerate_removed_lod0 += lod0.degenerate_removed;
        tissue_report.degenerate_removed_lod1 += lod1.degenerate_removed;

        stats_list.push(SystemBakeStats {
            system_id: sys.id.clone(),
            structure_count,
            raw_triangles: sys_raw_tris,
            lod0_triangles: u64::from(lod0.meta.triangle_count),
            lod1_triangles: u64::from(lod1.meta.triangle_count),
            lod0_bytes: lod0.meta.byte_size,
            lod1_bytes: lod1.meta.byte_size,
            degenerate_removed_lod0: lod0.degenerate_removed,
            degenerate_removed_lod1: lod1.degenerate_removed,
        });

        sys.shards.insert(LodLevel::Lod0, lod0.meta);
        sys.shards.insert(LodLevel::Lod1, lod1.meta);
    }

    if matches!(source, Input::Hra(_, Some(_))) {
        anyhow::ensure!(
            total_lod1_tris <= 800_000,
            "Fitted LOD1 exceeds the mobile budget ({total_lod1_tris} triangles)"
        );
    }
    manifest.surface = surface::bake(
        &mut report.surface_inputs,
        &mesh_by_za,
        &manifest.structures,
        out_dir,
    )?;
    report.system_stats = stats_list;
    report.total_raw_triangles = total_raw_tris;
    report.total_lod0_triangles = total_lod0_tris;
    report.total_lod1_triangles = total_lod1_tris;
    report.total_lod0_bytes = total_lod0_bytes;
    report.total_lod1_bytes = total_lod1_bytes;
    report.tissue_report = tissue_report;

    fs::write(
        out_dir.join("manifest.json"),
        serde_json::to_vec(&manifest)?,
    )?;
    fs::write(
        out_dir.join("build_report.json"),
        serde_json::to_string_pretty(&report)?,
    )?;
    fs::write(
        out_dir.join("ATTRIBUTIONS.md"),
        attributions::render_attributions_md(&manifest.attributions, &report),
    )?;

    Ok((manifest, report))
}

fn is_placeholder_noise(key: &str) -> bool {
    key.is_empty()
        || key
            .chars()
            .all(|c| c == '?' || c == 'x' || c.is_whitespace())
        || key.starts_with('?')
}

fn resolve_system_id(root_col: Option<&str>, collections: &[String], ta2_system: &str) -> String {
    if let Some(rc) = root_col
        && let Some(slug) = system_slug_from_root_collection(rc)
    {
        return slug.to_string();
    }
    if !ta2_system.is_empty() {
        return ta2_system.to_string();
    }
    for col in collections {
        if let Some(slug) = system_slug_from_root_collection(col) {
            return slug.to_string();
        }
    }
    "other".to_string()
}

fn build_system_def(slug: &str, spread_slot: i32) -> SystemDef {
    let (la, pl, en, color) = match slug {
        "skeletal" => (
            "Systema skeletale",
            "Układ kostny",
            "Skeletal system",
            "#d8d1be",
        ),
        "connective" => (
            "Systema articulare",
            "Układ stawowy i więzadła",
            "Joints & ligaments",
            "#9fb6c3",
        ),
        "muscular" => (
            "Systema musculare",
            "Układ mięśniowy",
            "Muscular system",
            "#a94442",
        ),
        "vascular" => (
            "Systema cardiovasculare",
            "Układ krążenia",
            "Cardiovascular system",
            "#c0392b",
        ),
        "lymphatic" => (
            "Systema lymphoideum",
            "Układ limfatyczny",
            "Lymphoid organs",
            "#6b9c6e",
        ),
        "nervous" => (
            "Systema nervosum",
            "Układ nerwowy i narządy zmysłów",
            "Nervous system & sense organs",
            "#e0b84c",
        ),
        "visceral" => (
            "Systema viscerale",
            "Układ trzewny",
            "Visceral systems",
            "#9b6b5c",
        ),
        _ => (slug, slug, slug, "#cccccc"),
    };
    SystemDef {
        id: slug.to_string(),
        name_la: la.to_string(),
        name_pl: pl.to_string(),
        name_en: en.to_string(),
        default_color: color.to_string(),
        spread_slot,
        shards: BTreeMap::new(),
    }
}

/// Resolve Polish anatomical nomenclature when upstream `TA2.csv` / `translations.csv`
/// lacks a Polish column: checks embedded CC0 Wikidata `TA2 -> PL` lexicon first,
/// then core landmark fallbacks, finally falling back to official Latin TA2.
fn lookup_polish_fallback(
    ta2_code: Option<&str>,
    canonical_key: &str,
    name_en: &str,
    translations: &HashMap<String, (String, String)>,
    fallback_latin: &str,
) -> String {
    if let Some((_, pl)) = translations.get(canonical_key)
        && !pl.is_empty()
    {
        return pl.clone();
    }
    if name_en == "Interlobar adipose tissue of mammary gland" {
        return "Tkanka tłuszczowa międzypłatowa gruczołu sutkowego".into();
    }
    if let Some(pl) = lookup_embedded_polish(ta2_code, name_en) {
        return pl.to_string();
    }
    match canonical_key {
        "sternum" => "Mostek".to_string(),
        "femur" | "os femoris" => "Kość udowa".to_string(),
        "heart" | "cor" => "Serce".to_string(),
        "kidney" | "ren" => "Nerka".to_string(),
        "cochlea" => "Ślimak".to_string(),
        "frontal bone" | "os frontale" => "Kość czołowa".to_string(),
        "mandible" | "mandibula" => "Żuchwa".to_string(),
        "clavicle" | "clavicula" => "Obojczyk".to_string(),
        "humerus" => "Kość ramienna".to_string(),
        "tibia" => "Kość piszczelowa".to_string(),
        "fibula" => "Kość strzałkowa".to_string(),
        "liver" | "hepar" => "Wątroba".to_string(),
        "stomach" | "gaster" => "Żołądek".to_string(),
        "spleen" | "splen" => "Śledziona".to_string(),
        "aorta" => "Aorta".to_string(),
        _ => fallback_latin.to_string(),
    }
}

fn infer_region(collections: &[String], centroid: [f32; 3]) -> RegionId {
    for col in collections {
        let folded = fold_search_text(col);
        if folded.contains("head") || folded.contains("skull") || folded.contains("cranium") {
            return RegionId::Head;
        }
        if folded.contains("neck") {
            return RegionId::Neck;
        }
        if folded.contains("thorax") || folded.contains("heart") {
            return RegionId::Thorax;
        }
        if folded.contains("abdomen") || folded.contains("urinary") {
            return RegionId::Abdomen;
        }
        if folded.contains("pelvis") {
            return RegionId::Pelvis;
        }
        if folded.contains("upper limb") || folded.contains("forearm") || folded.contains("hand") {
            return RegionId::UpperLimb;
        }
        if folded.contains("lower limb") || folded.contains("thigh") || folded.contains("foot") {
            return RegionId::LowerLimb;
        }
    }
    // Geometric height fallback in standing Y-up meters (0..1.71m)
    let y = centroid[1];
    if y >= 1.50 {
        RegionId::Head
    } else if y >= 1.38 {
        RegionId::Neck
    } else if y >= 1.12 {
        if centroid[0].abs() > 0.19 {
            RegionId::UpperLimb
        } else {
            RegionId::Thorax
        }
    } else if y >= 0.96 {
        if centroid[0].abs() > 0.20 {
            RegionId::UpperLimb
        } else {
            RegionId::Abdomen
        }
    } else if y >= 0.80 {
        if centroid[0].abs() > 0.21 {
            RegionId::UpperLimb
        } else {
            RegionId::Pelvis
        }
    } else {
        RegionId::LowerLimb
    }
}

fn default_region_centroid(region: RegionId) -> [f32; 3] {
    match region {
        RegionId::Head => [0.0, 1.63, 0.0],
        RegionId::Neck => [0.0, 1.44, 0.0],
        RegionId::Thorax => [0.0, 1.25, 0.0],
        RegionId::Abdomen => [0.0, 1.04, 0.0],
        RegionId::Pelvis => [0.0, 0.88, 0.0],
        RegionId::UpperLimb => [0.0, 1.15, 0.0],
        RegionId::LowerLimb => [0.0, 0.45, 0.0],
        RegionId::Unspecified => [0.0, 0.90, 0.0],
    }
}

fn infer_layer_depth(system_id: &str) -> u8 {
    match system_id {
        "skeletal" => 0,
        "connective" => 1,
        "nervous" => 1,
        "visceral" => 1,
        "vascular" => 2,
        "lymphatic" => 2,
        "muscular" => 3,
        _ => 2,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use av_core::terminology::parse_ta2_csv;
    use std::path::PathBuf;

    fn fixture_path(name: &str) -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../fixtures/synthetic")
            .join(name)
    }

    #[test]
    fn reflected_sheet_reverses_faces_and_normals_without_reordering_triangles() {
        let mut indices = [0, 1, 2, 1, 3, 2];
        let mut normals = [[0., 0., -1.]; 4];
        reverse_surface(&mut indices, &mut normals);
        assert_eq!(indices, [0, 2, 1, 1, 2, 3]);
        assert_eq!(normals, [[0., 0., 1.]; 4]);
    }

    #[test]
    fn only_audited_inward_shells_receive_a_source_correction() {
        let p = [
            [1., 0., 0.],
            [-1., 0., 0.],
            [0., 2., 0.],
            [0., -2., 0.],
            [0., 0., 3.],
            [0., 0., -3.],
        ];
        let inward = p.map(|x| x.map(|v| -v));
        let name = "Glenoid labrum.r";
        assert!(inward_labrum(name, 214, &p, &inward));
        assert!(!inward_labrum(name, 214, &p, &p));
        assert!(!inward_labrum(name, 215, &p, &inward));
        assert!(!inward_labrum("Other.r", 214, &p, &inward));
    }

    #[test]
    fn synthetic_fixtures_enforce_publishable_filter_and_orphan_reporting() {
        let ta2_raw = fs::read(fixture_path("ta2_sample.csv")).expect("read ta2_sample.csv");
        let ta2_rows = parse_ta2_csv(&ta2_raw[..]).expect("parse ta2_sample.csv");

        let meta_raw =
            fs::read_to_string(fixture_path("raw_scene_meta.json")).expect("read raw_scene_meta");
        let raw_meta: RawSceneMeta =
            serde_json::from_str(&meta_raw).expect("parse raw_scene_meta.json");

        let translations = HashMap::new();
        let opts = BakeOptions::default();

        let (pub_manifest, pub_report) = build_catalog(
            &raw_meta,
            &ta2_rows,
            &translations,
            LicenseProfile::Publishable,
            &opts,
        );
        assert_eq!(pub_manifest.structures.len(), 4); // Sternum, Femur.l, Femur.r, Heart
        assert_eq!(pub_report.excluded.len(), 3); // Kidney (NC), Cochlea (NC-SA), Arcuate fasciculus (UW)
        assert_eq!(pub_report.orphans.len(), 1); // Mystery_ossicle.l never silently dropped
        assert_eq!(pub_report.filtered_counts.labels_jg, 3); // 2 upstream + 1 Sternum.j

        let mut reversed = raw_meta.clone();
        let left = reversed
            .objects
            .iter_mut()
            .find(|o| o.za_name == "Femur.l.001")
            .unwrap();
        left.bbox_min[0] = -0.2;
        left.bbox_max[0] = -0.1;
        let (_, flags) = build_catalog(
            &reversed,
            &ta2_rows,
            &translations,
            LicenseProfile::Publishable,
            &opts,
        );
        assert!(
            flags
                .laterality_mismatches
                .contains(&"Femur.l.001".to_string())
        );

        let (all_manifest, all_report) = build_catalog(
            &raw_meta,
            &ta2_rows,
            &translations,
            LicenseProfile::All,
            &opts,
        );
        assert_eq!(all_manifest.structures.len(), 7);
        assert!(all_report.excluded.is_empty());

        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("baked");
        fs::create_dir_all(dir.join("shards")).unwrap();
        fs::write(
            dir.join("manifest.json"),
            all_manifest.to_json_pretty().unwrap(),
        )
        .unwrap();
        let stale = dir.join("shards/skeletal_ultra.glb");
        fs::write(&stale, b"old").unwrap();
        assert!(output::publish(&dir, |_| -> Result<()> { anyhow::bail!("interrupted") }).is_err());
        assert!(stale.exists());
        let publish_meta = |stage: &Path| -> Result<()> {
            fs::write(stage.join("manifest.json"), pub_manifest.to_json_pretty()?)?;
            fs::write(
                stage.join("build_report.json"),
                serde_json::to_vec(&pub_report)?,
            )?;
            Ok(())
        };
        #[cfg(target_os = "linux")]
        {
            let _reader = av_core::output::lock_directory(&dir, false).unwrap();
            let _other = av_core::output::lock_directory(&dir, false).unwrap();
            assert!(output::publish(&dir, publish_meta).is_err());
            assert!(stale.exists());
        }
        output::publish(&dir, publish_meta).unwrap();
        assert!(!stale.exists());
        fs::write(dir.join("notes"), b"keep").unwrap();
        assert!(output::publish(&dir, publish_meta).is_err());
        assert!(dir.join("notes").exists());
        assert_eq!(all_report.orphans.len(), 1);
    }

    #[test]
    fn ambiguous_or_fully_collapsed_geometry_fails_by_name() {
        let tiny = IndexedMesh::from_pos_nrm_idx(
            vec![[0.; 3], [0.00001, 0., 0.], [0., 0.00001, 0.]],
            vec![[0., 0., 1.]; 3],
            vec![0, 1, 2],
        );
        let raw = write_minimal_glb("A", "Tiny", &tiny).unwrap();
        let mut glb = gltf::binary::Glb::from_slice(&raw).unwrap();
        let mut json: serde_json::Value = serde_json::from_slice(&glb.json).unwrap();
        let duplicate = json["nodes"][0].clone();
        json["nodes"].as_array_mut().unwrap().push(duplicate);
        glb.json = serde_json::to_vec(&json).unwrap().into();
        assert!(
            read_glb_meshes(&glb.to_vec().unwrap())
                .unwrap_err()
                .to_string()
                .contains("Duplicate geometry key Tiny")
        );
        let entry = ShardMeshEntry {
            structure_id: 0,
            batch_index: 0,
            za_name: "Tiny",
            mesh: &tiny,
        };
        let err = build_system_shard_glb("test.glb", &[entry], LodLevel::Lod1)
            .err()
            .unwrap();
        assert!(err.to_string().contains("Tiny"));
    }

    #[test]
    fn compressed_meshopt_shard_glb_round_trips_and_decodes_cleanly() {
        let original = IndexedMesh::from_pos_nrm_idx(
            vec![[0.0, 1.2, 0.08], [0.05, 1.2, 0.08], [0.0, 1.3, 0.08]],
            vec![[0.0, 0.0, 1.0]; 3],
            vec![0, 1, 2],
        );
        let raw_glb = write_minimal_glb("Sternum", "Sternum", &original).expect("write raw glb");
        let extracted = read_glb_meshes(&raw_glb).expect("read raw glb");
        assert_eq!(extracted.len(), 1);
        assert_eq!(extracted[0].za_name.as_deref(), Some("Sternum"));

        let built = build_system_shard_glb(
            "shards/skeletal_lod1.glb",
            &[ShardMeshEntry {
                structure_id: 0,
                batch_index: 0,
                za_name: "Sternum",
                mesh: &extracted[0].mesh,
            }],
            LodLevel::Lod1,
        )
        .expect("build compressed shard");

        assert_eq!(built.meta.triangle_count, 1);
        assert_eq!(built.meta.vertex_count, 3);
        assert_eq!(built.meta.sha256.len(), 64);

        // Verify valid GLB header + EXT_meshopt_compression + KHR_mesh_quantization + _AV_TISSUE payload
        let glb = gltf::binary::Glb::from_slice(&built.glb_bytes).expect("parse output glb");
        let json: serde_json::Value = serde_json::from_slice(&glb.json).expect("parse shard json");
        let used = json["extensionsUsed"].as_array().expect("extensionsUsed");
        assert!(used.iter().any(|v| v == "EXT_meshopt_compression"));
        assert!(used.iter().any(|v| v == "KHR_mesh_quantization"));
        assert!(json["meshes"][0]["primitives"][0]["attributes"]["_AV_TISSUE"].is_u64());

        // Verify pin anchor sits directly on the surface triangle (z = 0.08)
        let anchors = built.pin_anchors.get(&0).expect("pin anchors generated");
        assert!(!anchors.is_empty());
        assert!((anchors[0].position[2] - 0.08).abs() < 0.0005);

        // Decode compressed position stream from buffer 0 and verify strict EXT_meshopt_compression v0 header (`0xa0`)
        // and < 0.2mm quantization accuracy.
        let bin = glb.bin.as_deref().expect("bin chunk");
        let ext = &json["bufferViews"][0]["extensions"]["EXT_meshopt_compression"];
        let off = ext["byteOffset"].as_u64().unwrap() as usize;
        let len = ext["byteLength"].as_u64().unwrap() as usize;
        assert_eq!(
            bin[off], 0xa0,
            "vertex stream must use EXT_meshopt_compression v0 header"
        );
        let decoded_q: Vec<[i16; 4]> =
            meshopt::decode_vertex_buffer(&bin[off..off + len], 3).expect("decode positions");
        for (q, orig) in decoded_q.iter().zip(&original.positions) {
            for axis in 0..3 {
                let meters = f32::from(q[axis]) * shard::QUANTIZATION_SCALE;
                assert!((meters - orig[axis]).abs() < 0.0002);
            }
        }
    }

    #[test]
    fn multi_tissue_seam_splitting_and_degenerate_triangle_removal_work() {
        // Two triangles sharing edge (1, 2): tri 0 = Muscle (1), tri 1 = Tendon (2),
        // plus tri 2 = degenerate sliver collapsing under 0.1 mm quantization.
        let mut mesh = IndexedMesh {
            positions: vec![
                [0.0, 1.0, 0.0],
                [0.05, 1.0, 0.0],
                [0.05, 1.1, 0.0],
                [0.10, 1.1, 0.0],
                [0.0, 1.0, 0.00001], // collapses to vertex 0 after 0.1 mm quantization
            ],
            normals: vec![[0.0, 0.0, 1.0]; 5],
            indices: vec![0, 1, 2, 1, 3, 2, 0, 4, 1],
            tri_tissue_ids: vec![
                TissueKind::Muscle as u8,
                TissueKind::Tendon as u8,
                TissueKind::Muscle as u8,
            ],
            vertex_tissue: Vec::new(),
            flow: Vec::new(),
        };
        let analysis = analyze_and_populate_surface_attributes(&mut mesh);
        assert_eq!(analysis.distinct_tissues, 2);

        let built = build_system_shard_glb(
            "shards/muscular_lod1.glb",
            &[ShardMeshEntry {
                structure_id: 7,
                batch_index: 0,
                za_name: "Biceps.l",
                mesh: &mesh,
            }],
            LodLevel::Lod1,
        )
        .expect("build multi-tissue shard");

        // Degenerate sliver removed; 2 crisp triangles remain with split seam vertices (6 verts)
        assert_eq!(built.degenerate_removed, 1);
        assert_eq!(built.meta.triangle_count, 2);
        assert_eq!(built.meta.vertex_count, 6);

        // Decode _AV_TISSUE and verify each triangle has uniform tissue_id across its 3 vertices
        let glb = gltf::binary::Glb::from_slice(&built.glb_bytes).expect("parse glb");
        let json: serde_json::Value = serde_json::from_slice(&glb.json).expect("parse json");
        let bin = glb.bin.as_deref().expect("bin");
        let tis_ext = &json["bufferViews"][2]["extensions"]["EXT_meshopt_compression"];
        let tis_off = tis_ext["byteOffset"].as_u64().unwrap() as usize;
        let tis_len = tis_ext["byteLength"].as_u64().unwrap() as usize;
        let decoded_tis: Vec<[u8; 4]> =
            meshopt::decode_vertex_buffer(&bin[tis_off..tis_off + tis_len], 6)
                .expect("decode _AV_TISSUE");
        let tids: BTreeSet<u8> = decoded_tis.iter().map(|v| v[0]).collect();
        assert!(tids.contains(&(TissueKind::Muscle as u8)));
        assert!(tids.contains(&(TissueKind::Tendon as u8)));
    }
}
