//! Versioned data contracts exchanged between `scripts/extract_z_anatomy.py`,
//! `av-bake`, `av-server`, and the `web/` WebXR client.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

/// Current wire and manifest contract version (`2` adds `_AV_TISSUE`, `primary_tissue`,
/// `dissection_layer`, `fiber_axis`, and per-LOD surface `pin_anchors` while remaining
/// backwards-compatible for reading `v1` manifests via `#[serde(default)]`).
pub const SCHEMA_VERSION: u32 = 2;

/// Raw v3 requires transform parity. Raw v4 includes auxiliary surface source meshes.
pub const RAW_SCHEMA_VERSION: u32 = 4;

/// Minimum supported schema version accepted when reading manifests or raw dumps.
pub const MIN_SUPPORTED_SCHEMA_VERSION: u32 = 1;

/// Compute a lowercase hex SHA-256 digest used for source/shard provenance checksums.
pub fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
}

/// Counts of non-anatomical objects skipped during headless Blender extraction.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct FilteredCounts {
    pub labels_jg: u32,
    pub degenerate_markers: u32,
    pub non_mesh: u32,
    #[serde(default)]
    pub auxiliary_overlays: u32,
}

/// Unmodified HRA metadata for a disputed identity. The source node ID is `za_name`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct IdentityConflict {
    pub label: String,
    pub ontology_id: String,
    pub source_organ: String,
}

/// Raw object metadata emitted by `scripts/extract_z_anatomy.py` alongside `raw_geometry.glb`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RawObjectMeta {
    pub node_name: String,
    pub za_name: String,
    #[serde(default)]
    pub za_data_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub identity_conflict: Option<IdentityConflict>,
    pub za_collections: Vec<String>,
    #[serde(default)]
    pub root_system_collection: Option<String>,
    pub parent_za_name: Option<String>,
    #[serde(default)]
    pub object_type: Option<String>,
    pub polygon_count: u32,
    #[serde(default)]
    pub material_slots: Vec<String>,
    #[serde(default)]
    pub used_material_slots: u32,
    pub bbox_min: [f32; 3],
    pub bbox_max: [f32; 3],
}

/// Root metadata JSON emitted by `scripts/extract_z_anatomy.py`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RawSceneMeta {
    #[serde(default)]
    pub texts: BTreeMap<String, String>,
    #[serde(default)]
    pub leaders: Vec<RawLeader>,
    pub schema_version: u32,
    pub blender_version: String,
    pub source_blend: String,
    pub filtered_counts: FilteredCounts,
    pub objects: Vec<RawObjectMeta>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RawLeader {
    pub line: String,
    pub label: String,
    pub owner: String,
    pub origin: [f32; 3],
    pub points: Vec<[f32; 3]>,
}

/// Licensing profile used to bake an atlas distribution.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LicenseProfile {
    /// Excludes Non-Commercial (NC) and unlicensed third-party sub-models.
    Publishable,
    /// Includes all Z-Anatomy structures for local/non-commercial inspection.
    All,
}

/// Anatomical laterality derived from Z-Anatomy suffixes (`.l` / `.r`) or TA2 metadata.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Laterality {
    Left,
    Right,
    Midline,
    Bilateral,
}

/// High-level anatomical body region used for explosion vectors and presets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RegionId {
    Head,
    Neck,
    Thorax,
    Abdomen,
    Pelvis,
    UpperLimb,
    LowerLimb,
    Unspecified,
}

/// Level-of-detail tier for baked `.glb` system shards.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LodLevel {
    /// High detail for desktop inspection and Focus Drill-down.
    Lod0,
    /// Quest 3 stereo full-body target (`<= 800k` visible triangles total).
    Lod1,
    Ultra,
    Macro,
}

/// Build provenance tracked inside every baked manifest.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BuildProvenance {
    pub dataset_name: String,
    pub dataset_revision: String,
    pub source_url: String,
    pub source_sha256: String,
    pub blender_version: String,
    pub baker_version: String,
    pub license_profile: LicenseProfile,
}

/// Metadata for one compressed `.glb` shard file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ShardMeta {
    pub file: String,
    pub byte_size: u64,
    pub sha256: String,
    pub triangle_count: u32,
    pub vertex_count: u32,
}

/// Anatomical system definition (maps to one `THREE.BatchedMesh` per system/material group).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SystemDef {
    pub id: String,
    pub name_la: String,
    pub name_pl: String,
    pub name_en: String,
    pub default_color: String,
    pub spread_slot: i32,
    pub shards: BTreeMap<LodLevel, ShardMeta>,
}

/// Attribution record referenced by baked anatomical structures.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AttributionRecord {
    pub id: String,
    pub title: String,
    pub license_tag: String,
    pub source_url: String,
    pub notes: String,
}

/// Exact surface-hugging 3D quiz pin anchor precomputed on the final decoded LOD mesh.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PinAnchor {
    pub position: [f32; 3],
    pub normal: [f32; 3],
    pub view_dir: [f32; 3],
    pub clearance: f32,
    pub candidate_id: u8,
}

/// One logical anatomical structure aligned with a deterministic `BatchedMesh` slot.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StructureRecord {
    pub id: u32,
    pub ta2_code: Option<String>,
    pub za_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub identity_conflict: Option<IdentityConflict>,
    pub laterality: Laterality,
    pub system_id: String,
    pub region_id: RegionId,
    pub parent_id: Option<u32>,
    pub name_la: String,
    pub name_pl: String,
    pub name_en: String,
    pub description: Option<String>,
    pub shard_id: String,
    pub batch_index: u32,
    pub bbox_min: [f32; 3],
    pub bbox_max: [f32; 3],
    pub centroid: [f32; 3],
    pub explode_global: [f32; 3],
    pub explode_local: [f32; 3],
    pub layer_depth: u8,
    /// Separate dissection layer (`0..=6`, deep to superficial) independent from `layer_depth`.
    #[serde(default)]
    pub dissection_layer: u8,
    /// Dominant `TissueKind` (`0..=24`) computed by surface area before LOD simplification.
    #[serde(default)]
    pub primary_tissue: u8,
    /// Unit principal axis from PCA (approximation for muscle/elongated fiber orientation).
    #[serde(default)]
    pub fiber_axis: [f32; 3],
    /// Up to 3 surface pin anchors per LOD (`lod0` / `lod1`) lying directly on final triangles.
    #[serde(default)]
    pub pin_anchors: BTreeMap<LodLevel, Vec<PinAnchor>>,
    pub license_tag: String,
    pub attribution_id: String,
}

impl StructureRecord {
    /// Conservative global-axis check. The source side is never rewritten.
    pub fn side_conflict(&self) -> bool {
        match self.laterality {
            Laterality::Left => self.bbox_max[0] < 0.,
            Laterality::Right => self.bbox_min[0] > 0.,
            _ => false,
        }
    }
}

/// Study overlays are loaded with a single inspector record, outside the initial API manifest.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct StudyInfo {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wikipedia: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub landmarks: Vec<Landmark>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub nerves: Vec<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<Attachment>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Landmark {
    pub label: String,
    pub line: String,
    pub name_en: String,
    pub name_pl: Option<String>,
    pub point: [f32; 3],
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Attachment {
    pub source: String,
    pub bone: u32,
    pub origin: bool,
    /// Atlas coordinates in tenths of a millimetre.
    pub positions: Vec<i16>,
    pub indices: Vec<u32>,
}

/// Root baked atlas manifest loaded into memory by `av-server` and served to `web/`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AtlasManifest {
    pub schema_version: u32,
    pub provenance: BuildProvenance,
    pub systems: Vec<SystemDef>,
    /// Optional, non-selectable exterior view. Lazy-loaded independently of LOD.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub surface: Option<ShardMeta>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub study: BTreeMap<u32, StudyInfo>,
    pub structures: Vec<StructureRecord>,
    pub attributions: Vec<AttributionRecord>,
}

impl AtlasManifest {
    pub fn all_shards(&self) -> impl Iterator<Item = &ShardMeta> {
        self.systems
            .iter()
            .flat_map(|s| s.shards.values())
            .chain(&self.surface)
    }

    /// Parse a baked manifest from UTF-8 JSON.
    pub fn from_json_str(raw: &str) -> anyhow::Result<Self> {
        let manifest: Self = serde_json::from_str(raw)?;
        anyhow::ensure!(
            (1..=SCHEMA_VERSION).contains(&manifest.schema_version),
            "Unsupported manifest schema {}",
            manifest.schema_version
        );
        Ok(manifest)
    }

    /// Serialize a baked manifest to pretty-printed JSON.
    pub fn to_json_pretty(&self) -> anyhow::Result<String> {
        Ok(serde_json::to_string_pretty(self)?)
    }
}

/// Entry describing a raw mesh that failed to join to a TA2 terminology row.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OrphanEntry {
    pub za_name: String,
    pub normalized_key: String,
    pub reason: String,
}

/// Entry describing a structure excluded by license policy (`--publishable`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExcludedEntry {
    pub za_name: String,
    pub license_tag: String,
    pub reason: String,
}

/// Per-system geometry metrics recorded in `build_report.json`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SystemBakeStats {
    pub system_id: String,
    pub structure_count: usize,
    pub raw_triangles: u64,
    pub lod0_triangles: u64,
    pub lod1_triangles: u64,
    pub lod0_bytes: u64,
    pub lod1_bytes: u64,
    #[serde(default)]
    pub degenerate_removed_lod0: u64,
    #[serde(default)]
    pub degenerate_removed_lod1: u64,
}

/// Deterministic summary of tissue material classification and geometry cleanup during baking.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TissueBakeReport {
    pub objects_with_material_slots: usize,
    pub multi_slot_objects: usize,
    pub multi_tissue_objects: usize,
    pub unknown_material_triangles: u64,
    pub total_classified_triangles: u64,
    pub unknown_material_samples: BTreeMap<String, Vec<String>>,
    pub degenerate_removed_lod0: u64,
    pub degenerate_removed_lod1: u64,
}

/// Source metadata for auxiliary geometry kept outside the selectable catalog.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SurfaceInput {
    pub collection: String,
    pub license_tag: String,
    pub ta2_code: Option<String>,
    /// A shared attachment can supply multiple muscle heads on the same side.
    pub muscles: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub surface_channel: Option<u8>,
}

/// Offline diagnostics on the unsimplified fitted geometry. Distances
/// use integer micrometres so the build report remains comparable.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct RegistrationAudit {
    pub envelope_samples: usize,
    pub outside_samples: BTreeMap<String, usize>,
    pub bone_crossings: BTreeMap<String, Vec<String>>,
    pub joint_vertex_gap_um: BTreeMap<String, u32>,
    /// Reviewed muscle-to-tendon spans without a separately identified donor transition.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub unsupported_transition_gap_um: BTreeMap<String, u32>,
    pub pair_height_delta_um: BTreeMap<String, u32>,
    pub reversed_pairs: Vec<String>,
}

/// Deterministic build report emitted by `av-bake` alongside `manifest.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BakeReport {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub registration: Option<RegistrationAudit>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub omitted: Vec<String>,
    pub schema_version: u32,
    pub license_profile: LicenseProfile,
    #[serde(default)]
    pub extraction_sha256: String,
    #[serde(default)]
    pub ta2_sha256: String,
    pub input_objects: usize,
    #[serde(default)]
    pub surface_inputs: BTreeMap<String, SurfaceInput>,
    pub matched_structures: usize,
    pub unmatched_retained: usize,
    pub filtered_counts: FilteredCounts,
    pub orphans: Vec<OrphanEntry>,
    /// Source labels whose geometry lies entirely across the sagittal plane.
    #[serde(default)]
    pub laterality_mismatches: Vec<String>,
    pub excluded: Vec<ExcludedEntry>,
    pub system_stats: Vec<SystemBakeStats>,
    pub total_raw_triangles: u64,
    pub total_lod0_triangles: u64,
    pub total_lod1_triangles: u64,
    pub total_lod0_bytes: u64,
    pub total_lod1_bytes: u64,
    #[serde(default)]
    pub tissue_report: TissueBakeReport,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn manifest_round_trips_json() {
        let manifest = AtlasManifest {
            schema_version: SCHEMA_VERSION,
            provenance: BuildProvenance {
                dataset_name: "synthetic-test".to_string(),
                dataset_revision: "fixture-v1".to_string(),
                source_url: "https://example.invalid/z-anatomy".to_string(),
                source_sha256: "0".repeat(64),
                blender_version: "3.6.0".to_string(),
                baker_version: env!("CARGO_PKG_VERSION").to_string(),
                license_profile: LicenseProfile::Publishable,
            },
            systems: vec![],
            structures: vec![],
            surface: None,
            study: Default::default(),
            attributions: vec![],
        };
        let raw = manifest.to_json_pretty().expect("serialize manifest");
        let back = AtlasManifest::from_json_str(&raw).expect("deserialize manifest");
        assert_eq!(back, manifest);
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
    }
}
