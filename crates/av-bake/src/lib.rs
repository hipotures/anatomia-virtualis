//! Offline anatomical asset baker (`av-bake`).
//!
//! Consumes the minimal headless Blender dump (`raw_geometry.glb` + `raw_scene_meta.json`)
//! and `TA2.csv`, performs deterministic TA2 matching, license filtering (`--publishable`
//! vs `--all`), Meshopt optimization/compression, and 2-stage explosion vector precomputation.

use anyhow::{Context, Result};
use av_core::explosion::{ExplosionInput, compute_explosion_vectors};
use av_core::license::{classify_z_anatomy_license, is_allowed_under_profile};
use av_core::schema::{
    AtlasManifest, AttributionRecord, BakeReport, BuildProvenance, ExcludedEntry, LicenseProfile,
    OrphanEntry, RawSceneMeta, RegionId, SCHEMA_VERSION, StructureRecord, SystemDef,
};
use av_core::terminology::{Ta2Row, fold_search_text, normalize_za_name};
use std::collections::{BTreeMap, HashMap};

/// Simple indexed triangle mesh buffer used between glTF ingestion and Meshopt processing.
#[derive(Debug, Clone, PartialEq)]
pub struct IndexedMesh {
    pub positions: Vec<[f32; 3]>,
    pub normals: Vec<[f32; 3]>,
    pub indices: Vec<u32>,
}

/// Meshopt-encoded vertex and index streams ready for `EXT_meshopt_compression` glTF shards.
#[derive(Debug, Clone)]
pub struct EncodedMeshStreams {
    pub vertex_count: usize,
    pub index_count: usize,
    pub encoded_positions: Vec<u8>,
    pub encoded_indices: Vec<u8>,
}

/// Extracted mesh primitive read from a raw `.glb` alongside its node name and optional `za_name`.
#[derive(Debug, Clone, PartialEq)]
pub struct ExtractedGlbMesh {
    pub node_name: String,
    pub za_name: Option<String>,
    pub mesh: IndexedMesh,
}

/// Read indexed triangle meshes and node `extras.za_name` tags from binary `.glb` bytes.
pub fn read_glb_meshes(glb_bytes: &[u8]) -> Result<Vec<ExtractedGlbMesh>> {
    let doc = gltf::Gltf::from_slice(glb_bytes).context("failed to parse binary glb")?;
    let blob = doc
        .blob
        .as_deref()
        .context("glb is missing its binary buffer chunk")?;

    let mut out = Vec::new();
    for node in doc.nodes() {
        let Some(mesh) = node.mesh() else {
            continue;
        };
        let node_name = node.name().unwrap_or_default().to_string();
        let za_name = node
            .extras()
            .as_ref()
            .and_then(|raw| serde_json::from_str::<serde_json::Value>(raw.get()).ok())
            .and_then(|val| val.get("za_name")?.as_str().map(ToOwned::to_owned));

        for prim in mesh.primitives() {
            let reader = prim.reader(|_| Some(blob));
            let Some(pos_iter) = reader.read_positions() else {
                continue;
            };
            let positions: Vec<[f32; 3]> = pos_iter.collect();
            let normals: Vec<[f32; 3]> = reader
                .read_normals()
                .map(|it| it.collect())
                .unwrap_or_else(|| vec![[0.0, 0.0, 1.0]; positions.len()]);
            let indices: Vec<u32> = reader
                .read_indices()
                .map(|idx| idx.into_u32().collect())
                .unwrap_or_else(|| (0..positions.len() as u32).collect());
            out.push(ExtractedGlbMesh {
                node_name: node_name.clone(),
                za_name: za_name.clone(),
                mesh: IndexedMesh {
                    positions,
                    normals,
                    indices,
                },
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

/// Optimize vertex cache order and encode position + index streams with `meshopt`.
pub fn optimize_and_encode_mesh(mesh: &IndexedMesh) -> Result<EncodedMeshStreams> {
    let vertex_count = mesh.positions.len();
    let optimized_indices = meshopt::optimize_vertex_cache(&mesh.indices, vertex_count);
    let encoded_positions = meshopt::encode_vertex_buffer(&mesh.positions)
        .context("meshopt encode_vertex_buffer failed")?;
    let encoded_indices = meshopt::encode_index_buffer(&optimized_indices, vertex_count)
        .context("meshopt encode_index_buffer failed")?;
    Ok(EncodedMeshStreams {
        vertex_count,
        index_count: optimized_indices.len(),
        encoded_positions,
        encoded_indices,
    })
}

/// Join extracted raw object metadata against `TA2.csv` rows, apply the selected
/// `LicenseProfile`, compute explosion vectors, and emit both `AtlasManifest` and `BakeReport`.
///
/// Unmatched structures are never silently dropped; they are always recorded in `BakeReport.orphans`.
pub fn build_catalog(
    raw_meta: &RawSceneMeta,
    ta2_rows: &[Ta2Row],
    profile: LicenseProfile,
) -> (AtlasManifest, BakeReport) {
    let mut ta2_lookup: HashMap<String, &Ta2Row> = HashMap::new();
    for row in ta2_rows {
        ta2_lookup.insert(fold_search_text(&row.name_en), row);
        ta2_lookup.insert(fold_search_text(&row.name_la), row);
    }

    let mut filtered_counts = raw_meta.filtered_counts.clone();
    let mut orphans = Vec::new();
    let mut excluded = Vec::new();
    let mut structures = Vec::new();
    let mut system_counts: BTreeMap<String, u32> = BTreeMap::new();

    for obj in &raw_meta.objects {
        let norm = normalize_za_name(&obj.za_name);
        if norm.is_label_object {
            filtered_counts.labels_jg += 1;
            continue;
        }
        if obj.polygon_count <= 1 {
            filtered_counts.degenerate_markers += 1;
            continue;
        }

        let license = classify_z_anatomy_license(&obj.za_name, &obj.za_collections);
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

        let Some(ta2) = ta2_lookup.get(&norm.canonical_key) else {
            orphans.push(OrphanEntry {
                za_name: obj.za_name.clone(),
                normalized_key: norm.canonical_key,
                reason: "no matching TA2.csv Latin/English entry".to_string(),
            });
            continue;
        };

        let centroid = [
            0.5 * (obj.bbox_min[0] + obj.bbox_max[0]),
            0.5 * (obj.bbox_min[1] + obj.bbox_max[1]),
            0.5 * (obj.bbox_min[2] + obj.bbox_max[2]),
        ];
        let region_id = infer_region(&obj.za_collections);
        let region_centroid = default_region_centroid(region_id);
        let layer_depth = infer_layer_depth(&ta2.system_id);
        let explode = compute_explosion_vectors(ExplosionInput {
            system_id: &ta2.system_id,
            region_id,
            centroid,
            region_centroid,
            layer_depth,
        });

        let batch_index = *system_counts.entry(ta2.system_id.clone()).or_insert(0);
        *system_counts.entry(ta2.system_id.clone()).or_insert(0) += 1;

        let id = structures.len() as u32;
        structures.push(StructureRecord {
            id,
            ta2_code: Some(ta2.ta2_code.clone()),
            za_name: obj.za_name.clone(),
            laterality: norm.laterality,
            system_id: ta2.system_id.clone(),
            region_id,
            parent_id: None,
            name_la: ta2.name_la.clone(),
            name_pl: ta2.name_pl.clone(),
            name_en: ta2.name_en.clone(),
            description: None,
            shard_id: ta2.system_id.clone(),
            batch_index,
            bbox_min: obj.bbox_min,
            bbox_max: obj.bbox_max,
            centroid,
            explode_global: explode.global,
            explode_local: explode.local,
            layer_depth,
            license_tag: license.license_tag.to_string(),
            attribution_id: license.attribution_id.to_string(),
        });
    }

    let systems = system_counts
        .keys()
        .enumerate()
        .map(|(idx, slug)| SystemDef {
            id: slug.clone(),
            name_la: slug.clone(),
            name_pl: slug.clone(),
            name_en: slug.clone(),
            default_color: default_system_color(slug).to_string(),
            spread_slot: idx as i32,
            shards: BTreeMap::new(),
        })
        .collect();

    let manifest = AtlasManifest {
        schema_version: SCHEMA_VERSION,
        provenance: BuildProvenance {
            dataset_name: "Z-Anatomy".to_string(),
            dataset_revision: "unverified-bootstrap".to_string(),
            source_url: "https://github.com/Z-Anatomy/Models-of-human-anatomy".to_string(),
            source_sha256: String::new(),
            blender_version: raw_meta.blender_version.clone(),
            baker_version: env!("CARGO_PKG_VERSION").to_string(),
            license_profile: profile,
        },
        systems,
        structures,
        attributions: vec![AttributionRecord {
            id: "z-anatomy-bodyparts3d".to_string(),
            title: "Z-Anatomy (derived from BodyParts3D)".to_string(),
            license_tag: "CC-BY-SA-4.0".to_string(),
            source_url: "https://github.com/Z-Anatomy/Models-of-human-anatomy".to_string(),
            notes: "Open-source anatomical models derived from BodyParts3D.".to_string(),
        }],
    };

    let report = BakeReport {
        schema_version: SCHEMA_VERSION,
        license_profile: profile,
        input_objects: raw_meta.objects.len(),
        matched_structures: manifest.structures.len(),
        filtered_counts,
        orphans,
        excluded,
    };

    (manifest, report)
}

fn infer_region(collections: &[String]) -> RegionId {
    for col in collections {
        let folded = fold_search_text(col);
        if folded.contains("head") || folded.contains("skull") || folded.contains("cranium") {
            return RegionId::Head;
        }
        if folded.contains("neck") {
            return RegionId::Neck;
        }
        if folded.contains("thorax") {
            return RegionId::Thorax;
        }
        if folded.contains("abdomen") || folded.contains("urinary") {
            return RegionId::Abdomen;
        }
        if folded.contains("pelvis") {
            return RegionId::Pelvis;
        }
        if folded.contains("upper limb") {
            return RegionId::UpperLimb;
        }
        if folded.contains("lower limb") {
            return RegionId::LowerLimb;
        }
    }
    RegionId::Unspecified
}

fn default_region_centroid(region: RegionId) -> [f32; 3] {
    match region {
        RegionId::Head => [0.0, 1.63, 0.0],
        RegionId::Neck => [0.0, 1.48, 0.0],
        RegionId::Thorax => [0.0, 1.25, 0.0],
        RegionId::Abdomen => [0.0, 1.04, 0.0],
        RegionId::Pelvis => [0.0, 0.90, 0.0],
        RegionId::UpperLimb => [0.0, 1.15, 0.0],
        RegionId::LowerLimb => [0.0, 0.45, 0.0],
        RegionId::Unspecified => [0.0, 0.90, 0.0],
    }
}

fn infer_layer_depth(system_id: &str) -> u8 {
    match system_id {
        "skeletal" => 0,
        "nervous" => 1,
        "visceral" => 1,
        "vascular" => 2,
        "muscular" => 3,
        _ => 2,
    }
}

fn default_system_color(system_id: &str) -> &'static str {
    match system_id {
        "skeletal" => "#d8d1be",
        "muscular" => "#a94442",
        "vascular" => "#c0392b",
        "nervous" => "#e0b84c",
        "visceral" => "#9b6b5c",
        "connective" => "#9fb6c3",
        _ => "#cccccc",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use av_core::terminology::parse_ta2_csv;
    use std::fs;
    use std::path::PathBuf;

    fn fixture_path(name: &str) -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../fixtures/synthetic")
            .join(name)
    }

    #[test]
    fn synthetic_fixtures_enforce_publishable_filter_and_orphan_reporting() {
        let ta2_raw = fs::read(fixture_path("ta2_sample.csv")).expect("read ta2_sample.csv");
        let ta2_rows = parse_ta2_csv(&ta2_raw[..]).expect("parse ta2_sample.csv");

        let meta_raw =
            fs::read_to_string(fixture_path("raw_scene_meta.json")).expect("read raw_scene_meta");
        let raw_meta: RawSceneMeta =
            serde_json::from_str(&meta_raw).expect("parse raw_scene_meta.json");

        let (pub_manifest, pub_report) =
            build_catalog(&raw_meta, &ta2_rows, LicenseProfile::Publishable);
        assert_eq!(pub_manifest.structures.len(), 4); // Sternum, Femur.l, Femur.r, Heart
        assert_eq!(pub_report.excluded.len(), 3); // Kidney (NC), Cochlea (NC-SA), Arcuate fasciculus (UW)
        assert_eq!(pub_report.orphans.len(), 1); // Mystery_ossicle.l never silently dropped
        assert_eq!(pub_report.filtered_counts.labels_jg, 3); // 2 upstream + 1 Sternum.j

        let (all_manifest, all_report) = build_catalog(&raw_meta, &ta2_rows, LicenseProfile::All);
        assert_eq!(all_manifest.structures.len(), 7);
        assert!(all_report.excluded.is_empty());
        assert_eq!(all_report.orphans.len(), 1);
    }

    #[test]
    fn glb_and_meshopt_round_trip_works_in_rust() {
        let original = IndexedMesh {
            positions: vec![[0.0, 0.0, 0.0], [0.1, 0.0, 0.0], [0.0, 0.1, 0.0]],
            normals: vec![[0.0, 0.0, 1.0]; 3],
            indices: vec![0, 1, 2],
        };
        let glb_bytes = write_minimal_glb("Sternum", "Sternum", &original).expect("write glb");
        let extracted = read_glb_meshes(&glb_bytes).expect("read glb");
        assert_eq!(extracted.len(), 1);
        assert_eq!(extracted[0].za_name.as_deref(), Some("Sternum"));
        assert_eq!(extracted[0].mesh.positions, original.positions);

        let encoded = optimize_and_encode_mesh(&extracted[0].mesh).expect("meshopt encode");
        assert_eq!(encoded.vertex_count, 3);
        assert_eq!(encoded.index_count, 3);

        let decoded_pos: Vec<[f32; 3]> =
            meshopt::decode_vertex_buffer(&encoded.encoded_positions, encoded.vertex_count)
                .expect("meshopt decode vertices");
        let decoded_idx: Vec<u32> =
            meshopt::decode_index_buffer(&encoded.encoded_indices, encoded.index_count)
                .expect("meshopt decode indices");
        assert_eq!(decoded_pos, original.positions);
        assert_eq!(decoded_idx.len(), original.indices.len());
    }
}
