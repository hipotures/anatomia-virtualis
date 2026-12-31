//! In-memory anatomical catalog and diacritic-insensitive multilingual search index
//! (Latin, Polish, English, and TA2 codes).

use crate::schema::{AtlasManifest, AttributionRecord, RegionId, StructureRecord, SystemDef};
use crate::terminology::fold_search_text;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};

/// Language filter for structure search queries.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SearchLang {
    #[default]
    All,
    La,
    Pl,
    En,
}

impl SearchLang {
    pub fn parse(raw: Option<&str>) -> Self {
        match raw.map(str::trim).map(str::to_ascii_lowercase).as_deref() {
            Some("la" | "latin") => Self::La,
            Some("pl" | "polish" | "polski") => Self::Pl,
            Some("en" | "english") => Self::En,
            _ => Self::All,
        }
    }
}

/// Query parameters for searching structures.
#[derive(Debug, Clone, Default)]
pub struct SearchQuery<'a> {
    pub q: &'a str,
    pub lang: SearchLang,
    pub system: Option<&'a str>,
    pub region: Option<RegionId>,
    pub limit: usize,
}

/// One ranked search hit returned by `/api/v1/structures/search`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SearchHit {
    pub id: u32,
    pub ta2_code: Option<String>,
    pub za_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub identity_conflict: Option<crate::schema::IdentityConflict>,
    pub system_id: String,
    pub region_id: RegionId,
    pub name_la: String,
    pub name_pl: String,
    pub name_en: String,
    pub shard_id: String,
    pub batch_index: u32,
    pub centroid: [f32; 3],
    pub score: u16,
}

/// Precomputed regional camera/focus preset metadata.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RegionPreset {
    pub id: RegionId,
    pub name_la: &'static str,
    pub name_pl: &'static str,
    pub name_en: &'static str,
    pub structure_count: usize,
    pub bbox_min: [f32; 3],
    pub bbox_max: [f32; 3],
    pub centroid: [f32; 3],
}

/// Full detail payload returned by `/api/v1/structures/{id}`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StructureDetail {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub study: Option<crate::schema::StudyInfo>,
    pub structure: StructureRecord,
    pub system: Option<SystemDef>,
    pub attribution: Option<AttributionRecord>,
    pub ancestors: Vec<StructureSummary>,
    pub children: Vec<StructureSummary>,
}

/// Lightweight structure reference used in hierarchy breadcrumbs and child lists.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StructureSummary {
    pub id: u32,
    pub ta2_code: Option<String>,
    pub name_la: String,
    pub name_pl: String,
    pub name_en: String,
    pub system_id: String,
}

struct SearchDoc {
    idx: usize,
    ta2_lower: String,
    folded_la: String,
    folded_pl: String,
    folded_en: String,
    folded_za: String,
}

/// In-memory indexed catalog loaded once at `av-server` startup.
pub struct AtlasCatalog {
    manifest: AtlasManifest,
    id_to_idx: HashMap<u32, usize>,
    children_by_parent: HashMap<u32, Vec<usize>>,
    system_by_id: HashMap<String, usize>,
    attribution_by_id: HashMap<String, usize>,
    docs: Vec<SearchDoc>,
    region_presets: Vec<RegionPreset>,
}

impl AtlasCatalog {
    /// Build an indexed in-memory catalog from a loaded `AtlasManifest`.
    pub fn new(manifest: AtlasManifest) -> Self {
        let mut id_to_idx = HashMap::with_capacity(manifest.structures.len());
        let mut children_by_parent: HashMap<u32, Vec<usize>> = HashMap::new();
        let mut docs = Vec::with_capacity(manifest.structures.len());
        let mut region_accum: BTreeMap<u8, (RegionId, usize, [f32; 3], [f32; 3])> = BTreeMap::new();

        for (idx, s) in manifest.structures.iter().enumerate() {
            id_to_idx.insert(s.id, idx);
            if let Some(pid) = s.parent_id {
                children_by_parent.entry(pid).or_default().push(idx);
            }
            docs.push(SearchDoc {
                idx,
                ta2_lower: s
                    .ta2_code
                    .as_deref()
                    .map(str::to_ascii_lowercase)
                    .unwrap_or_default(),
                folded_la: fold_search_text(&s.name_la),
                folded_pl: fold_search_text(&s.name_pl),
                folded_en: fold_search_text(&s.name_en),
                folded_za: fold_search_text(&s.za_name),
            });

            let rk = region_order_key(s.region_id);
            let entry = region_accum.entry(rk).or_insert((
                s.region_id,
                0,
                [f32::INFINITY; 3],
                [f32::NEG_INFINITY; 3],
            ));
            entry.1 += 1;
            for axis in 0..3 {
                entry.2[axis] = entry.2[axis].min(s.bbox_min[axis]);
                entry.3[axis] = entry.3[axis].max(s.bbox_max[axis]);
            }
        }

        let system_by_id: HashMap<String, usize> = manifest
            .systems
            .iter()
            .enumerate()
            .map(|(i, s)| (s.id.clone(), i))
            .collect();
        let attribution_by_id: HashMap<String, usize> = manifest
            .attributions
            .iter()
            .enumerate()
            .map(|(i, a)| (a.id.clone(), i))
            .collect();

        let region_presets = region_accum
            .into_values()
            .filter(|(rid, count, _, _)| *count > 0 && *rid != RegionId::Unspecified)
            .map(|(rid, count, min, max)| {
                let (la, pl, en) = region_labels(rid);
                RegionPreset {
                    id: rid,
                    name_la: la,
                    name_pl: pl,
                    name_en: en,
                    structure_count: count,
                    bbox_min: min,
                    bbox_max: max,
                    centroid: [
                        0.5 * (min[0] + max[0]),
                        0.5 * (min[1] + max[1]),
                        0.5 * (min[2] + max[2]),
                    ],
                }
            })
            .collect();

        Self {
            manifest,
            id_to_idx,
            children_by_parent,
            system_by_id,
            attribution_by_id,
            docs,
            region_presets,
        }
    }

    pub fn manifest(&self) -> &AtlasManifest {
        &self.manifest
    }

    pub fn systems(&self) -> &[SystemDef] {
        &self.manifest.systems
    }

    pub fn region_presets(&self) -> &[RegionPreset] {
        &self.region_presets
    }

    /// Look up one structure with its owning system, attribution, ancestors, and direct children.
    pub fn structure_detail(&self, id: u32) -> Option<StructureDetail> {
        let &idx = self.id_to_idx.get(&id)?;
        let structure = self.manifest.structures[idx].clone();

        let system = self
            .system_by_id
            .get(&structure.system_id)
            .map(|&si| self.manifest.systems[si].clone());
        let attribution = self
            .attribution_by_id
            .get(&structure.attribution_id)
            .map(|&ai| self.manifest.attributions[ai].clone());

        let mut ancestors = Vec::new();
        let mut cursor = structure.parent_id;
        let mut guard = 0usize;
        while let Some(pid) = cursor {
            guard += 1;
            if guard > 32 {
                break;
            }
            let Some(&pidx) = self.id_to_idx.get(&pid) else {
                break;
            };
            let parent = &self.manifest.structures[pidx];
            ancestors.push(to_summary(parent));
            cursor = parent.parent_id;
        }
        ancestors.reverse();

        let children = self
            .children_by_parent
            .get(&id)
            .map(|list| {
                list.iter()
                    .map(|&ci| to_summary(&self.manifest.structures[ci]))
                    .collect()
            })
            .unwrap_or_default();

        Some(StructureDetail {
            study: self.manifest.study.get(&id).cloned(),
            structure,
            system,
            attribution,
            ancestors,
            children,
        })
    }

    /// Perform diacritic-insensitive prefix/substring/TA2-code search across LA/PL/EN.
    pub fn search(&self, query: &SearchQuery<'_>) -> Vec<SearchHit> {
        let limit = query.limit.clamp(1, 200);
        let needle = fold_search_text(query.q);
        let word_prefix = format!(" {needle}");
        let tokens: Vec<&str> = needle.split_whitespace().collect();
        let genitive = match query.lang {
            SearchLang::Pl | SearchLang::All => polish_organ_genitive(&needle),
            _ => None,
        };

        let mut scored: Vec<(u16, usize)> = Vec::new();

        for doc in &self.docs {
            let s = &self.manifest.structures[doc.idx];
            if let Some(sys) = query.system
                && !sys.is_empty()
                && s.system_id != sys
            {
                continue;
            }
            if let Some(reg) = query.region
                && s.region_id != reg
            {
                continue;
            }

            let score = if needle.is_empty() {
                10
            } else {
                score_doc(doc, &needle, &word_prefix, &tokens, query.lang)
            };

            if score > 0 {
                scored.push((score, doc.idx));
            } else if let Some(form) = genitive
                && doc.folded_pl.split_whitespace().any(|word| word == form)
            {
                scored.push((300, doc.idx));
            }
        }

        scored.sort_by(|a, b| {
            b.0.cmp(&a.0).then_with(|| {
                let sa = &self.manifest.structures[a.1];
                let sb = &self.manifest.structures[b.1];
                sa.name_en.len().cmp(&sb.name_en.len()).then(a.1.cmp(&b.1))
            })
        });
        scored.truncate(limit);

        scored
            .into_iter()
            .map(|(score, idx)| {
                let s = &self.manifest.structures[idx];
                SearchHit {
                    id: s.id,
                    ta2_code: s.ta2_code.clone(),
                    za_name: s.za_name.clone(),
                    identity_conflict: s.identity_conflict.clone(),
                    system_id: s.system_id.clone(),
                    region_id: s.region_id,
                    name_la: s.name_la.clone(),
                    name_pl: s.name_pl.clone(),
                    name_en: s.name_en.clone(),
                    shard_id: s.shard_id.clone(),
                    batch_index: s.batch_index,
                    centroid: s.centroid,
                    score,
                }
            })
            .collect()
    }
}

// The pinned atlas often names the parts of an organ without a mesh for
// the whole organ. Limit expansion to known words after diacritic folding.
fn polish_organ_genitive(needle: &str) -> Option<&'static str> {
    Some(match needle {
        "trzustka" => "trzustki",
        "watroba" => "watroby",
        "nerka" => "nerki",
        "pluco" => "pluca",
        "serce" => "serca",
        "sledziona" => "sledziony",
        "zoladek" => "zoladka",
        "jelito" => "jelita",
        "okreznica" => "okreznicy",
        "dwunastnica" => "dwunastnicy",
        "macica" => "macicy",
        "oko" => "oka",
        "siatkowka" => "siatkowki",
        _ => return None,
    })
}

fn score_doc(
    doc: &SearchDoc,
    needle: &str,
    word_prefix: &str,
    tokens: &[&str],
    lang: SearchLang,
) -> u16 {
    let mut best = 0u16;

    if !doc.ta2_lower.is_empty() {
        if doc.ta2_lower == needle {
            return 1000;
        }
        if doc.ta2_lower.starts_with(needle) {
            best = best.max(700);
        }
    }

    let fields: [&str; 4] = match lang {
        SearchLang::La => [&doc.folded_la, "", "", ""],
        SearchLang::Pl => [&doc.folded_pl, "", "", ""],
        SearchLang::En => [&doc.folded_en, &doc.folded_za, "", ""],
        SearchLang::All => [
            &doc.folded_en,
            &doc.folded_la,
            &doc.folded_pl,
            &doc.folded_za,
        ],
    };

    for field in fields {
        if field.is_empty() {
            continue;
        }
        if field == needle {
            best = best.max(950);
        } else if field.starts_with(needle) {
            best = best.max(800);
        } else if field.contains(word_prefix) {
            best = best.max(650);
        } else if field.contains(needle) {
            best = best.max(500);
        } else if tokens.len() > 1 && tokens.iter().all(|tok| field.contains(tok)) {
            best = best.max(400);
        }
    }

    best
}

fn to_summary(s: &StructureRecord) -> StructureSummary {
    StructureSummary {
        id: s.id,
        ta2_code: s.ta2_code.clone(),
        name_la: s.name_la.clone(),
        name_pl: s.name_pl.clone(),
        name_en: s.name_en.clone(),
        system_id: s.system_id.clone(),
    }
}

fn region_order_key(r: RegionId) -> u8 {
    match r {
        RegionId::Head => 0,
        RegionId::Neck => 1,
        RegionId::Thorax => 2,
        RegionId::Abdomen => 3,
        RegionId::Pelvis => 4,
        RegionId::UpperLimb => 5,
        RegionId::LowerLimb => 6,
        RegionId::Unspecified => 7,
    }
}

fn region_labels(r: RegionId) -> (&'static str, &'static str, &'static str) {
    match r {
        RegionId::Head => ("Caput", "Głowa", "Head"),
        RegionId::Neck => ("Collum", "Szyja", "Neck"),
        RegionId::Thorax => ("Thorax", "Klatka piersiowa", "Thorax"),
        RegionId::Abdomen => ("Abdomen", "Brzuch", "Abdomen"),
        RegionId::Pelvis => ("Pelvis", "Miednica", "Pelvis"),
        RegionId::UpperLimb => ("Membrum superius", "Kończyna górna", "Upper limb"),
        RegionId::LowerLimb => ("Membrum inferius", "Kończyna dolna", "Lower limb"),
        RegionId::Unspecified => ("Corpus", "Całe ciało", "Full body"),
    }
}

/// Parse a `RegionId` slug from query strings (`head`, `thorax`, `upper_limb`, etc.).
pub fn parse_region_slug(raw: Option<&str>) -> Option<RegionId> {
    match raw.map(str::trim).map(str::to_ascii_lowercase).as_deref() {
        Some("head") => Some(RegionId::Head),
        Some("neck") => Some(RegionId::Neck),
        Some("thorax") => Some(RegionId::Thorax),
        Some("abdomen") => Some(RegionId::Abdomen),
        Some("pelvis") => Some(RegionId::Pelvis),
        Some("upper_limb" | "upper-limb") => Some(RegionId::UpperLimb),
        Some("lower_limb" | "lower-limb") => Some(RegionId::LowerLimb),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::schema::{BuildProvenance, Laterality, LicenseProfile, SCHEMA_VERSION};

    fn sample_catalog() -> AtlasCatalog {
        let make_struct = |id,
                           ta2: &str,
                           za: &str,
                           sys: &str,
                           reg: RegionId,
                           parent: Option<u32>,
                           la: &str,
                           pl: &str,
                           en: &str| {
            StructureRecord {
                id,
                ta2_code: Some(ta2.to_string()),
                za_name: za.to_string(),
                identity_conflict: None,
                laterality: Laterality::Midline,
                system_id: sys.to_string(),
                region_id: reg,
                parent_id: parent,
                name_la: la.to_string(),
                name_pl: pl.to_string(),
                name_en: en.to_string(),
                description: None,
                shard_id: sys.to_string(),
                batch_index: id,
                bbox_min: [0.0, 1.0, 0.0],
                bbox_max: [0.1, 1.2, 0.1],
                centroid: [0.05, 1.1, 0.05],
                explode_global: [0.0, 0.0, 0.2],
                explode_local: [0.0, 0.0, 0.1],
                layer_depth: 1,
                dissection_layer: 1,
                primary_tissue: 0,
                fiber_axis: [0.0, 1.0, 0.0],
                pin_anchors: Default::default(),
                license_tag: "CC-BY-SA-4.0".to_string(),
                attribution_id: "z-anatomy-bodyparts3d".to_string(),
            }
        };

        let manifest = AtlasManifest {
            schema_version: SCHEMA_VERSION,
            provenance: BuildProvenance {
                dataset_name: "synthetic".to_string(),
                dataset_revision: "v1".to_string(),
                source_url: "https://example.invalid".to_string(),
                source_sha256: "0".repeat(64),
                blender_version: "3.6.23".to_string(),
                baker_version: "0.1.0".to_string(),
                license_profile: LicenseProfile::Publishable,
            },
            systems: vec![SystemDef {
                id: "skeletal".to_string(),
                name_la: "Systema skeletale".to_string(),
                name_pl: "Układ kostny".to_string(),
                name_en: "Skeletal system".to_string(),
                default_color: "#d8d1be".to_string(),
                spread_slot: 0,
                shards: BTreeMap::new(),
            }],
            structures: vec![
                make_struct(
                    0,
                    "1129",
                    "Sternum",
                    "skeletal",
                    RegionId::Thorax,
                    None,
                    "Sternum",
                    "Mostek",
                    "Sternum",
                ),
                make_struct(
                    1,
                    "1360",
                    "Femur.l",
                    "skeletal",
                    RegionId::LowerLimb,
                    None,
                    "Os femoris",
                    "Kość udowa",
                    "Femur",
                ),
                make_struct(
                    2,
                    "3955",
                    "Heart",
                    "visceral",
                    RegionId::Thorax,
                    Some(0),
                    "Cor",
                    "Serce",
                    "Heart",
                ),
            ],
            surface: None,
            study: Default::default(),
            attributions: vec![AttributionRecord {
                id: "z-anatomy-bodyparts3d".to_string(),
                title: "Z-Anatomy".to_string(),
                license_tag: "CC-BY-SA-4.0".to_string(),
                source_url: "https://example.invalid".to_string(),
                notes: "test".to_string(),
            }],
        };

        AtlasCatalog::new(manifest)
    }

    #[test]
    fn searches_polish_diacritics_latin_english_and_ta2_codes() {
        let cat = sample_catalog();

        // Diacritic-insensitive Polish search
        let pl_hits = cat.search(&SearchQuery {
            q: "kosc udowa",
            lang: SearchLang::Pl,
            limit: 10,
            ..Default::default()
        });
        assert_eq!(pl_hits.len(), 1);
        assert_eq!(pl_hits[0].id, 1);
        let word = cat.search(&SearchQuery {
            q: "udow",
            lang: SearchLang::Pl,
            ..Default::default()
        });
        assert_eq!(word[0].score, 650);
        let infix = cat.search(&SearchQuery {
            q: "dow",
            lang: SearchLang::Pl,
            ..Default::default()
        });
        assert_eq!(infix[0].score, 500);

        // Exact TA2 code lookup
        let code_hits = cat.search(&SearchQuery {
            q: "1129",
            limit: 10,
            ..Default::default()
        });
        assert_eq!(code_hits.len(), 1);
        assert_eq!(code_hits[0].name_pl, "Mostek");

        // System filter
        let visceral_hits = cat.search(&SearchQuery {
            q: "cor",
            system: Some("visceral"),
            limit: 10,
            ..Default::default()
        });
        assert_eq!(visceral_hits.len(), 1);
        assert_eq!(visceral_hits[0].name_en, "Heart");

        let wrong_sys = cat.search(&SearchQuery {
            q: "cor",
            system: Some("skeletal"),
            limit: 10,
            ..Default::default()
        });
        assert!(wrong_sys.is_empty());
    }

    #[test]
    fn polish_organ_queries_include_parts_after_literal_hits() {
        let mut manifest = sample_catalog().manifest;
        manifest.structures[0].name_pl = "Głowa trzustki".into();
        manifest.structures[1].name_pl = "Trzustka".into();
        manifest.structures[2].name_pl = "Płat wątroby".into();
        let cat = AtlasCatalog::new(manifest);
        let hits = |q: &str, lang| {
            cat.search(&SearchQuery {
                q,
                lang,
                limit: 10,
                ..Default::default()
            })
        };
        let pancreas = hits("trzustka", SearchLang::All);
        assert_eq!(pancreas.len(), 2);
        assert_eq!(pancreas[0].name_pl, "Trzustka");
        assert_eq!(pancreas[1].name_pl, "Głowa trzustki");
        assert_eq!(hits("watroba", SearchLang::Pl)[0].name_pl, "Płat wątroby");
        assert!(hits("wątroba", SearchLang::En).is_empty());
        assert!(hits("trzustka", SearchLang::La).is_empty());
        assert!(hits("wątroba lewa", SearchLang::Pl).is_empty());
        assert!(hits("oko", SearchLang::Pl).is_empty());
    }

    #[test]
    fn returns_hierarchy_ancestors_and_children() {
        let cat = sample_catalog();
        let child = cat.structure_detail(2).expect("heart detail");
        assert_eq!(child.ancestors.len(), 1);
        assert_eq!(child.ancestors[0].id, 0);
        assert!(child.children.is_empty());

        let parent = cat.structure_detail(0).expect("sternum detail");
        assert!(parent.ancestors.is_empty());
        assert_eq!(parent.children.len(), 1);
        assert_eq!(parent.children[0].id, 2);
    }
}
