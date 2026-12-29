//! Deterministic anatomical tissue classification (`TissueKind`, stable `u8` IDs `0..=24`)
//! and dissection-layer assignment mapped from real Z-Anatomy `Startup.blend` material names.

use serde::{Deserialize, Serialize};

/// Stable visual tissue class encoded into the `_AV_TISSUE.r` GPU vertex channel (`0..=24`).
///
/// Value `0` (`Unknown`) preserves the owning system's default color and is reported
/// deterministically in `build_report.json` so unmatched Blender materials are never hidden.
#[derive(
    Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize,
)]
#[repr(u8)]
pub enum TissueKind {
    #[default]
    Unknown = 0,
    Muscle = 1,
    Tendon = 2,
    Ligament = 3,
    Fascia = 4,
    Bursa = 5,
    ArticularCapsule = 6,
    Bone = 7,
    Cartilage = 8,
    ToothEnamel = 9,
    ToothRootDentine = 10,
    Artery = 11,
    Vein = 12,
    PulmonaryArtery = 13,
    PulmonaryVein = 14,
    Lymph = 15,
    Nerve = 16,
    BrainCortex = 17,
    BrainInner = 18,
    Cerebellum = 19,
    OrganParenchyma = 20,
    LungBronchi = 21,
    MucosaDigestive = 22,
    Fat = 23,
    EyeCorneaIris = 24,
}

impl TissueKind {
    pub const COUNT: usize = 25;

    pub fn from_id(id: u8) -> Self {
        match id {
            1 => Self::Muscle,
            2 => Self::Tendon,
            3 => Self::Ligament,
            4 => Self::Fascia,
            5 => Self::Bursa,
            6 => Self::ArticularCapsule,
            7 => Self::Bone,
            8 => Self::Cartilage,
            9 => Self::ToothEnamel,
            10 => Self::ToothRootDentine,
            11 => Self::Artery,
            12 => Self::Vein,
            13 => Self::PulmonaryArtery,
            14 => Self::PulmonaryVein,
            15 => Self::Lymph,
            16 => Self::Nerve,
            17 => Self::BrainCortex,
            18 => Self::BrainInner,
            19 => Self::Cerebellum,
            20 => Self::OrganParenchyma,
            21 => Self::LungBronchi,
            22 => Self::MucosaDigestive,
            23 => Self::Fat,
            24 => Self::EyeCorneaIris,
            _ => Self::Unknown,
        }
    }

    pub fn slug(self) -> &'static str {
        match self {
            Self::Unknown => "unknown",
            Self::Muscle => "muscle",
            Self::Tendon => "tendon",
            Self::Ligament => "ligament",
            Self::Fascia => "fascia",
            Self::Bursa => "bursa",
            Self::ArticularCapsule => "articular_capsule",
            Self::Bone => "bone",
            Self::Cartilage => "cartilage",
            Self::ToothEnamel => "tooth_enamel",
            Self::ToothRootDentine => "tooth_root_dentine",
            Self::Artery => "artery",
            Self::Vein => "vein",
            Self::PulmonaryArtery => "pulmonary_artery",
            Self::PulmonaryVein => "pulmonary_vein",
            Self::Lymph => "lymph",
            Self::Nerve => "nerve",
            Self::BrainCortex => "brain_cortex",
            Self::BrainInner => "brain_inner",
            Self::Cerebellum => "cerebellum",
            Self::OrganParenchyma => "organ_parenchyma",
            Self::LungBronchi => "lung_bronchi",
            Self::MucosaDigestive => "mucosa_digestive",
            Self::Fat => "fat",
            Self::EyeCorneaIris => "eye_cornea_iris",
        }
    }
}

/// Strip Blender numeric duplicate suffixes (`.001`, `.002`) without stripping meaningful
/// hyphenated Z-Anatomy tags like `Bone-1` or `Brain-Inner`.
fn normalize_material_name(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some((base, suffix)) = trimmed.rsplit_once('.')
        && suffix.len() == 3
        && suffix.bytes().all(|b| b.is_ascii_digit())
    {
        return base.trim().to_ascii_lowercase();
    }
    trimmed.to_ascii_lowercase()
}

/// Classify a raw Z-Anatomy Blender material name into a visual `TissueKind`.
///
/// Exact material names and pulmonary exceptions take strict precedence over generic rules;
/// functional muscle action materials (`Biarticular`, `Adductor`, `Abductor`, `Flexion`,
/// `Extension`, etc.) are classified as `Muscle` in muscular context. Unmatched names
/// intentionally return `TissueKind::Unknown` so the baker reports them transparently.
pub fn classify_blender_material(mat_name: &str, system_id: &str, za_name: &str) -> TissueKind {
    let m = normalize_material_name(mat_name);
    if m.is_empty() || m == "material" {
        return TissueKind::Unknown;
    }

    // 1. Pulmonary circulation must precede generic Artery / Vein checks.
    if m == "pulmonary artery" || m.starts_with("pulmonary artery") {
        return TissueKind::PulmonaryArtery;
    }
    if m == "pulmonary vein" || m.starts_with("pulmonary vein") {
        return TissueKind::PulmonaryVein;
    }

    // 2. Exact & strongly typed anatomical tissue materials in Z-Anatomy Startup.blend.
    match m.as_str() {
        "muscle" if system_id == "muscular" => return TissueKind::Muscle,
        "tendon" => return TissueKind::Tendon,
        "ligament" | "origin-ligament" => return TissueKind::Ligament,
        "fascia" => return TissueKind::Fascia,
        "bursa" => return TissueKind::Bursa,
        "articular capsule" => return TissueKind::ArticularCapsule,
        "cartilage" => return TissueKind::Cartilage,
        "artery" => return TissueKind::Artery,
        "vein" => return TissueKind::Vein,
        "teeth" | "tooth" => return TissueKind::ToothEnamel,
        "teeth-roots" | "dentine" => return TissueKind::ToothRootDentine,
        "cerebellum" => return TissueKind::Cerebellum,
        "brain-inner" | "white matter" | "lcr" => return TissueKind::BrainInner,
        "brain" | "frontal lobe" | "temporal lobe" | "occipital lobe" | "parietal lobe"
        | "limbic lobe" | "insula" | "interlobar sulci" => return TissueKind::BrainCortex,
        "fat" => return TissueKind::Fat,
        "cornea" | "iris" | "eye" | "black" => return TissueKind::EyeCorneaIris,
        "mucosa" | "mucosa of stomach" | "intestine" => return TissueKind::MucosaDigestive,
        "organ" | "gland" | "gallbladder" | "ductus" | "peritoneum" => {
            return TissueKind::OrganParenchyma;
        }
        "nail" => return TissueKind::Cartilage,
        _ => {}
    }

    // 3. Controlled numbered families observed in Startup.blend (`Bone-1..8`, `Nerve-1..8`, etc.).
    if m == "bone" || m.starts_with("bone-") || m == "suture" || m.starts_with("suture-") {
        return TissueKind::Bone;
    }
    if m == "nerve" || m.starts_with("nerve-") {
        return TissueKind::Nerve;
    }
    if m == "nucleus" || m.starts_with("nucleus ") {
        return TissueKind::BrainInner;
    }
    if m == "lymph" || m.starts_with("lymph-") {
        return TissueKind::Lymph;
    }
    if m.starts_with("lung") || m.starts_with("bronchi") {
        return TissueKind::LungBronchi;
    }
    if m.starts_with("organ-") {
        return TissueKind::OrganParenchyma;
    }

    // 4. Z-Anatomy functional muscle-action material groups (used on muscle bellies).
    let is_functional_muscle = matches!(
        m.as_str(),
        "abductor"
            | "adductor"
            | "biarticular"
            | "depressor"
            | "diaphragm"
            | "extension"
            | "extension hand/foot"
            | "extensor extremities"
            | "external rotation"
            | "flexion"
            | "flexion fingers"
            | "flexion hand/foot"
            | "ingestion"
            | "internal rotator"
            | "levator"
            | "masticator"
            | "orbicularis/constrictor"
            | "phonation"
            | "superficial"
            | "trapezius"
    ) || m.starts_with("origin-")
        || m.starts_with("end-")
        || m == "muscular origin";

    if is_functional_muscle {
        // Zonular fibres of eye lens use Blender's Orbicularis/Constrictor slot -> Ligament.
        if m == "orbicularis/constrictor" && za_name.to_ascii_lowercase().contains("zonular") {
            return TissueKind::Ligament;
        }
        // Cardiac chambers (atria & ventricles) in Z-Anatomy use the Trapezius muscle shader -> Muscle.
        if system_id == "muscular"
            || system_id == "visceral"
            || (system_id == "vascular" && m == "trapezius")
            || za_name.to_ascii_lowercase().contains("muscle")
            || za_name.to_ascii_lowercase().contains("diaphragm")
        {
            return TissueKind::Muscle;
        }
    }

    TissueKind::Unknown
}

/// Separate dissection-layer index (`0..=6`) independent from legacy `layer_depth`
/// so `av-core::explosion` and existing quiz pin visibility logic remain stable.
///
/// Ordering (deep -> superficial):
/// - `0`: Skeleton & teeth (`Bone`, `Tooth*`)
/// - `1`: Joints, cartilage, ligaments, capsules, bursae
/// - `2`: Viscera & central nervous system (`Organ*`, `Lung*`, `Mucosa*`, `Brain*`, `Cerebellum`)
/// - `3`: Vascular, lymphatic & peripheral nerves
/// - `4`: Deep musculature
/// - `5`: Superficial musculature
/// - `6`: Fascia & adipose tissue
pub fn infer_dissection_layer(system_id: &str, primary_tissue: TissueKind, za_name: &str) -> u8 {
    match primary_tissue {
        TissueKind::Bone | TissueKind::ToothEnamel | TissueKind::ToothRootDentine => 0,
        TissueKind::Cartilage
        | TissueKind::Ligament
        | TissueKind::ArticularCapsule
        | TissueKind::Bursa => 1,
        TissueKind::OrganParenchyma
        | TissueKind::LungBronchi
        | TissueKind::MucosaDigestive
        | TissueKind::BrainCortex
        | TissueKind::BrainInner
        | TissueKind::Cerebellum
        | TissueKind::EyeCorneaIris => 2,
        TissueKind::Artery
        | TissueKind::Vein
        | TissueKind::PulmonaryArtery
        | TissueKind::PulmonaryVein
        | TissueKind::Lymph
        | TissueKind::Nerve => 3,
        TissueKind::Fascia | TissueKind::Fat => 6,
        TissueKind::Muscle | TissueKind::Tendon => {
            let lower = za_name.to_ascii_lowercase();
            let is_deep = lower.contains("profund")
                || lower.contains("deep")
                || lower.contains("intercost")
                || lower.contains("transvers")
                || lower.contains("multifid")
                || lower.contains("obturat")
                || lower.contains("rotator")
                || lower.contains("subscapular")
                || lower.contains("iliopsoas")
                || lower.contains("psoas")
                || lower.contains("popliteus")
                || lower.contains("supinator")
                || lower.contains("pronator quadratus");
            if is_deep { 4 } else { 5 }
        }
        TissueKind::Unknown => match system_id {
            "skeletal" => 0,
            "connective" => 1,
            "visceral" => 2,
            "vascular" | "lymphatic" | "nervous" => 3,
            "muscular" => 5,
            _ => 3,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_audit_reference_structures_accurately() {
        // Femur.l: Bone + Cartilage
        assert_eq!(
            classify_blender_material("Bone-1", "skeletal", "Femur.l"),
            TissueKind::Bone
        );
        assert_eq!(
            classify_blender_material("Cartilage", "skeletal", "Femur.l"),
            TissueKind::Cartilage
        );

        // Long head of biceps brachii.l: Biarticular + Tendon
        assert_eq!(
            classify_blender_material("Biarticular", "muscular", "Long head of biceps brachii.l"),
            TissueKind::Muscle
        );
        assert_eq!(
            classify_blender_material("Tendon", "muscular", "Long head of biceps brachii.l"),
            TissueKind::Tendon
        );

        // Sternocostal head of pectoralis major muscle.l: Adductor + Tendon
        assert_eq!(
            classify_blender_material(
                "Adductor",
                "muscular",
                "Sternocostal head of pectoralis major muscle.l"
            ),
            TissueKind::Muscle
        );

        // Liver: Organ + Ligament
        assert_eq!(
            classify_blender_material("Organ", "visceral", "Liver"),
            TissueKind::OrganParenchyma
        );
        assert_eq!(
            classify_blender_material("Ligament", "visceral", "Liver"),
            TissueKind::Ligament
        );

        // Superficial transverse metacarpal ligament.l is in muscular collection but material is Ligament!
        assert_eq!(
            classify_blender_material(
                "Ligament",
                "muscular",
                "Superficial transverse metacarpal ligament.l"
            ),
            TissueKind::Ligament
        );

        // Pulmonary vessels precede generic artery/vein
        assert_eq!(
            classify_blender_material("Pulmonary artery", "vascular", "Left pulmonary artery"),
            TissueKind::PulmonaryArtery
        );
        assert_eq!(
            classify_blender_material("Pulmonary vein", "vascular", "Right pulmonary vein"),
            TissueKind::PulmonaryVein
        );
        assert_eq!(
            classify_blender_material("Artery.001", "vascular", "Radial artery.l"),
            TissueKind::Artery
        );
        assert_eq!(
            classify_blender_material("Vein", "vascular", "Radial veins.l"),
            TissueKind::Vein
        );

        // Unknown / empty material stays Unknown (never silently guessed)
        assert_eq!(
            classify_blender_material("", "muscular", "Mystery.l"),
            TissueKind::Unknown
        );
        assert_eq!(
            classify_blender_material("UnmappedCustomMat", "muscular", "Mystery.l"),
            TissueKind::Unknown
        );
    }
}
