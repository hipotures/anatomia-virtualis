//! 3D Pin Quiz ("egzamin szpilkowy") generator and evaluator.
//!
//! Supports:
//! - `IdentifyPin`: highlights a 3D pinned structure; user picks from 4 LA/PL/EN choices.
//! - `FindStructure`: prompts a structure name; user laser-picks it in 3D with progressive hints.

use crate::schema::{RegionId, StructureRecord};
use crate::search::{AtlasCatalog, SearchLang};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

/// Supported Pin Quiz interaction loops.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum QuizMode {
    #[default]
    IdentifyPin,
    FindStructure,
}

/// Request parameters for `POST /api/v1/quiz/generate`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct QuizGenerateRequest {
    #[serde(default)]
    pub mode: QuizMode,
    #[serde(default)]
    pub system: Option<String>,
    #[serde(default)]
    pub region: Option<RegionId>,
    #[serde(default)]
    pub lang: SearchLang,
    #[serde(default = "default_question_count")]
    pub count: usize,
    #[serde(default)]
    pub seed: Option<u64>,
}

fn default_question_count() -> usize {
    5
}

/// One multiple-choice option in `IdentifyPin` mode.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct QuizChoice {
    pub structure_id: u32,
    pub ta2_code: Option<String>,
    pub name_la: String,
    pub name_pl: String,
    pub name_en: String,
}

/// One generated Pin Quiz question.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct QuizQuestion {
    pub index: usize,
    pub target_id: u32,
    pub ta2_code: Option<String>,
    pub system_id: String,
    pub region_id: RegionId,
    pub name_la: String,
    pub name_pl: String,
    pub name_en: String,
    pub centroid: [f32; 3],
    pub bbox_max: [f32; 3],
    pub layer_depth: u8,
    /// Choices populated for `IdentifyPin` mode (always 4 when pool permits).
    pub choices: Vec<QuizChoice>,
    /// Progressive hints for `FindStructure` mode (system -> region -> ghost reveal).
    pub hints: Vec<String>,
}

/// Complete quiz payload returned by `/api/v1/quiz/generate`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct QuizSession {
    pub mode: QuizMode,
    pub lang: SearchLang,
    pub seed: u64,
    pub total_candidates: usize,
    pub questions: Vec<QuizQuestion>,
}

fn undisputed(s: &StructureRecord) -> bool {
    s.identity_conflict.is_none() && !s.side_conflict()
}

/// Generate a deterministic (when `seed` is provided) or seeded Pin Quiz set.
pub fn generate_quiz(catalog: &AtlasCatalog, req: &QuizGenerateRequest) -> QuizSession {
    let seed = req.seed.unwrap_or_else(default_time_seed);
    let mut rng = SplitMix64::new(seed);
    let count = req.count.clamp(1, 20);

    let all = &catalog.manifest().structures;
    // Prefer structures with valid TA2 codes for clean multilingual labels.
    let mut pool: Vec<&StructureRecord> = all
        .iter()
        .filter(|s| {
            if let Some(sys) = req.system.as_deref()
                && !sys.is_empty()
                && s.system_id != sys
            {
                return false;
            }
            if let Some(reg) = req.region
                && s.region_id != reg
            {
                return false;
            }
            s.ta2_code.is_some() && undisputed(s)
        })
        .collect();

    let total_candidates = pool.len();
    shuffle(&mut pool, &mut rng);

    // Deduplicate targets by canonical English name so a 5-question quiz doesn't ask
    // both Femur.l and Femur.r in the same round.
    let mut chosen: Vec<&StructureRecord> = Vec::with_capacity(count);
    let mut seen_names: HashSet<String> = HashSet::new();
    for s in &pool {
        let key = s.name_en.to_ascii_lowercase();
        if seen_names.insert(key) {
            chosen.push(s);
            if chosen.len() >= count {
                break;
            }
        }
    }

    let mut questions = Vec::with_capacity(chosen.len());
    for (idx, target) in chosen.iter().enumerate() {
        let choices = if req.mode == QuizMode::IdentifyPin {
            build_choices(target, &pool, all, &mut rng)
        } else {
            Vec::new()
        };

        let hints = vec![
            format!("System: {}", target.system_id),
            format!("Region: {:?}", target.region_id),
            "Ghosting surrounding layers to reveal target".to_string(),
        ];

        questions.push(QuizQuestion {
            index: idx,
            target_id: target.id,
            ta2_code: target.ta2_code.clone(),
            system_id: target.system_id.clone(),
            region_id: target.region_id,
            name_la: target.name_la.clone(),
            name_pl: target.name_pl.clone(),
            name_en: target.name_en.clone(),
            centroid: target.centroid,
            bbox_max: target.bbox_max,
            layer_depth: target.layer_depth,
            choices,
            hints,
        });
    }

    QuizSession {
        mode: req.mode,
        lang: req.lang,
        seed,
        total_candidates,
        questions,
    }
}

/// Evaluate whether `picked_id` correctly answers `question` (accepts exact ID or
/// bilateral twin sharing the same non-empty TA2 code).
pub fn is_correct_pick(catalog: &AtlasCatalog, question: &QuizQuestion, picked_id: u32) -> bool {
    if picked_id == question.target_id {
        return true;
    }
    if let Some(target_ta2) = question.ta2_code.as_deref()
        && let Some(detail) = catalog.structure_detail(picked_id)
        && detail.structure.ta2_code.as_deref() == Some(target_ta2)
    {
        return true;
    }
    false
}

fn build_choices(
    target: &StructureRecord,
    pool: &[&StructureRecord],
    all: &[StructureRecord],
    rng: &mut SplitMix64,
) -> Vec<QuizChoice> {
    let mut choices = vec![to_choice(target)];
    // Match UI.formatName, including its fallback order. The language can
    // change while a question is open. TA2 twins also score as correct.
    let labels = |s: &StructureRecord| {
        let en = if s.name_en.is_empty() {
            &s.name_la
        } else {
            &s.name_en
        };
        let la = if s.name_la.is_empty() { en } else { &s.name_la };
        let pl = if s.name_pl.is_empty() { la } else { &s.name_pl };
        [en, la, pl].map(|name| name.trim().to_lowercase())
    };
    let mut used = vec![labels(target)];
    let mut distinct = |s: &StructureRecord| {
        if s.ta2_code.is_some() && s.ta2_code == target.ta2_code {
            return false;
        }
        let next = labels(s);
        if used
            .iter()
            .any(|other| other.iter().zip(&next).any(|(a, b)| a == b))
        {
            return false;
        }
        used.push(next);
        true
    };

    // First draw distractors from same system / pool
    let mut distractors: Vec<&StructureRecord> = pool
        .iter()
        .copied()
        .filter(|s| s.system_id == target.system_id && s.id != target.id)
        .collect();
    shuffle(&mut distractors, rng);

    for d in distractors {
        if choices.len() >= 4 {
            break;
        }
        if distinct(d) {
            choices.push(to_choice(d));
        }
    }

    // Backfill from full catalog if filtered system had < 4 distinct structures
    if choices.len() < 4 {
        let mut fallback: Vec<&StructureRecord> = all.iter().filter(|s| undisputed(s)).collect();
        shuffle(&mut fallback, rng);
        for d in fallback {
            if choices.len() >= 4 {
                break;
            }
            if distinct(d) {
                choices.push(to_choice(d));
            }
        }
    }

    shuffle(&mut choices, rng);
    choices
}

fn to_choice(s: &StructureRecord) -> QuizChoice {
    QuizChoice {
        structure_id: s.id,
        ta2_code: s.ta2_code.clone(),
        name_la: s.name_la.clone(),
        name_pl: s.name_pl.clone(),
        name_en: s.name_en.clone(),
    }
}

fn default_time_seed() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0x5EED_A7A7)
}

struct SplitMix64 {
    state: u64,
}

impl SplitMix64 {
    fn new(seed: u64) -> Self {
        Self { state: seed }
    }

    fn next_u64(&mut self) -> u64 {
        self.state = self.state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.state;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
}

fn shuffle<T>(slice: &mut [T], rng: &mut SplitMix64) {
    for i in (1..slice.len()).rev() {
        let j = (rng.next_u64() as usize) % (i + 1);
        slice.swap(i, j);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::schema::{
        AtlasManifest, BuildProvenance, Laterality, LicenseProfile, SCHEMA_VERSION,
    };

    fn test_catalog() -> AtlasCatalog {
        let mk = |id, ta2: &str, za: &str, lat, en: &str, la: &str, pl: &str| StructureRecord {
            id,
            ta2_code: Some(ta2.to_string()),
            za_name: za.to_string(),
            identity_conflict: None,
            laterality: lat,
            system_id: "skeletal".to_string(),
            region_id: RegionId::LowerLimb,
            parent_id: None,
            name_la: la.to_string(),
            name_pl: pl.to_string(),
            name_en: en.to_string(),
            description: None,
            shard_id: "skeletal".to_string(),
            batch_index: id,
            bbox_min: [0.0, 0.4, 0.0],
            bbox_max: [0.1, 0.8, 0.1],
            centroid: [0.05, 0.6, 0.05],
            explode_global: [0.1, 0.0, 0.0],
            explode_local: [0.05, 0.0, 0.0],
            layer_depth: 0,
            dissection_layer: 0,
            primary_tissue: 7,
            fiber_axis: [0.0, 1.0, 0.0],
            pin_anchors: Default::default(),
            license_tag: "CC-BY-SA-4.0".to_string(),
            attribution_id: "z-anatomy-bodyparts3d".to_string(),
        };

        AtlasCatalog::new(AtlasManifest {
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
            systems: vec![],
            structures: vec![
                mk(
                    0,
                    "1360",
                    "Femur.l",
                    Laterality::Left,
                    "Femur",
                    "Os femoris",
                    "Kość udowa",
                ),
                mk(
                    1,
                    "1360",
                    "Femur.r",
                    Laterality::Right,
                    "Femur",
                    "Os femoris",
                    "Kość udowa",
                ),
                mk(
                    2,
                    "1129",
                    "Sternum",
                    Laterality::Midline,
                    "Sternum",
                    "Sternum",
                    "Mostek",
                ),
                mk(
                    3,
                    "1407",
                    "Tibia.l",
                    Laterality::Left,
                    "Tibia",
                    "Tibia",
                    "Kość piszczelowa",
                ),
                mk(
                    4,
                    "1430",
                    "Fibula.l",
                    Laterality::Left,
                    "Fibula",
                    "Fibula",
                    "Kość strzałkowa",
                ),
            ],
            surface: None,
            study: Default::default(),
            attributions: vec![],
        })
    }

    #[test]
    fn disputed_identities_are_excluded_even_with_a_code_or_during_backfill() {
        let mut manifest = test_catalog().manifest().clone();
        for (s, name) in manifest.structures[2..].iter_mut().zip([
            "VH_F_left_marginal_branch",
            "VH_F_inferior_mesenteric_vein",
            "VH_F_superior_rectal_vein",
        ]) {
            s.za_name = name.into();
            s.identity_conflict = Some(crate::schema::IdentityConflict {
                label: "Conflicting label".into(),
                ontology_id: "fixture".into(),
                source_organ: "fixture".into(),
            });
        }
        manifest.structures[4].ta2_code = None;
        let catalog = AtlasCatalog::new(manifest);
        for mode in [QuizMode::IdentifyPin, QuizMode::FindStructure] {
            let quiz = generate_quiz(
                &catalog,
                &QuizGenerateRequest {
                    mode,
                    seed: Some(12),
                    ..Default::default()
                },
            );
            assert_eq!(quiz.total_candidates, 2);
            assert_eq!(quiz.questions.len(), 1);
            let question = &quiz.questions[0];
            assert!(question.target_id < 2);
            assert!(question.choices.iter().all(|c| c.structure_id < 2));
        }
    }

    #[test]
    fn disputed_sides_are_neither_targets_nor_fallback_choices() {
        let mut manifest = test_catalog().manifest().clone();
        for s in &mut manifest.structures[2..] {
            s.laterality = Laterality::Left;
            s.bbox_min[0] = -0.2;
            s.bbox_max[0] = -0.1;
        }
        let quiz = generate_quiz(
            &AtlasCatalog::new(manifest),
            &QuizGenerateRequest::default(),
        );
        assert_eq!(quiz.total_candidates, 2);
        assert!(!quiz.questions.is_empty());
        for question in quiz.questions {
            assert!(question.target_id < 2);
            assert!(question.choices.iter().all(|c| c.structure_id < 2));
        }
    }

    #[test]
    fn choices_remain_distinct_when_localized_or_falling_back() {
        let mut parts = test_catalog().manifest().structures.clone();
        parts[2].name_pl = "Shared".into();
        parts[3].name_pl = "SHARED".into();
        parts[4].name_pl.clear();
        parts[4].name_la = "Shared".into();
        let choices = build_choices(
            &parts[2],
            &parts.iter().collect::<Vec<_>>(),
            &parts,
            &mut SplitMix64::new(7),
        );
        assert!(choices.iter().all(|c| ![3, 4].contains(&c.structure_id)));
        assert!(choices.iter().any(|c| c.structure_id == 2));
    }

    #[test]
    fn generates_deterministic_quiz_and_accepts_bilateral_twins() {
        let cat = test_catalog();
        let req = QuizGenerateRequest {
            mode: QuizMode::IdentifyPin,
            system: Some("skeletal".to_string()),
            count: 4,
            seed: Some(42),
            ..Default::default()
        };

        let q1 = generate_quiz(&cat, &req);
        let q2 = generate_quiz(&cat, &req);
        assert_eq!(q1, q2);
        assert_eq!(q1.questions.len(), 4);
        for q in &q1.questions {
            assert_eq!(q.choices.len(), 4);
            assert!(q.choices.iter().any(|c| c.structure_id == q.target_id));
        }

        // Bilateral twin scoring: Femur.l (id=0) and Femur.r (id=1) share TA2 1360.
        let femur_q = q1
            .questions
            .iter()
            .find(|q| q.ta2_code.as_deref() == Some("1360"))
            .expect("femur question");
        assert!(is_correct_pick(&cat, femur_q, 0));
        assert!(is_correct_pick(&cat, femur_q, 1));
        assert!(!is_correct_pick(&cat, femur_q, 2));
    }
}
