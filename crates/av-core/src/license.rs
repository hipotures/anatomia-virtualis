//! Explicit licensing and provenance classifier for Z-Anatomy sub-models.
//!
//! Enforces `--publishable` mode by deterministically identifying and excluding
//! third-party sub-models with Non-Commercial (NC) terms or missing open-license
//! declarations, verified against real `Startup.blend` collections and names.

use crate::schema::LicenseProfile;
use crate::terminology::{fold_search_text, normalize_za_name};

/// License classification for a single anatomical mesh.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LicenseClassification {
    pub license_tag: &'static str,
    pub attribution_id: &'static str,
    pub publishable: bool,
    pub exclusion_reason: Option<&'static str>,
}

/// Classify a Z-Anatomy mesh using its original Blender name and collection path.
///
/// Verified against `Z-Anatomy/Readme.md` and `Startup.blend`:
/// - Inner ear sub-model (University of Dundee School of Medicine): `CC-BY-NC-SA-4.0` (excluded in `--publishable`)
/// - Kidney sub-model (Lissie Cowley): `CC-BY-NC-4.0` (excluded in `--publishable`)
/// - University of Washington "White matter" tracts: missing explicit open license (excluded in `--publishable`)
/// - Cranial Nerves and Foramina (University of Dundee, CAHID): `CC-BY-4.0` (publishable)
/// - Default Z-Anatomy / BodyParts3D geometry: `CC-BY-SA-4.0` (publishable)
pub fn classify_z_anatomy_license(
    za_name: &str,
    za_collections: &[String],
) -> LicenseClassification {
    let norm_name = normalize_za_name(za_name).canonical_key;
    let folded_cols: Vec<String> = za_collections.iter().map(|c| fold_search_text(c)).collect();

    if matches_inner_ear(&norm_name, &folded_cols) {
        return LicenseClassification {
            license_tag: "CC-BY-NC-SA-4.0",
            attribution_id: "dundee-inner-ear-nc",
            publishable: false,
            exclusion_reason: Some(
                "Non-Commercial clause (University of Dundee Inner Ear: CC-BY-NC-SA-4.0)",
            ),
        };
    }

    if matches_kidney(&norm_name, &folded_cols) {
        return LicenseClassification {
            license_tag: "CC-BY-NC-4.0",
            attribution_id: "lissie-cowley-kidney-nc",
            publishable: false,
            exclusion_reason: Some("Non-Commercial clause (Lissie Cowley Kidney: CC-BY-NC-4.0)"),
        };
    }

    if matches_uw_white_matter(&norm_name, &folded_cols) {
        return LicenseClassification {
            license_tag: "UNSPECIFIED-THIRD-PARTY",
            attribution_id: "uw-white-matter-unlicensed",
            publishable: false,
            exclusion_reason: Some(
                "Missing explicit open license (University of Washington white matter model)",
            ),
        };
    }

    if folded_cols.iter().any(|c| c == "cranial nerves") {
        return LicenseClassification {
            license_tag: "CC-BY-4.0",
            attribution_id: "dundee-cranial-nerves",
            publishable: true,
            exclusion_reason: None,
        };
    }

    LicenseClassification {
        license_tag: "CC-BY-SA-4.0",
        attribution_id: "z-anatomy-bodyparts3d",
        publishable: true,
        exclusion_reason: None,
    }
}

/// Returns `true` if a classified structure is allowed under the requested `LicenseProfile`.
pub fn is_allowed_under_profile(
    classification: &LicenseClassification,
    profile: LicenseProfile,
) -> bool {
    match profile {
        LicenseProfile::All => true,
        LicenseProfile::Publishable => classification.publishable,
    }
}

fn matches_inner_ear(norm_name: &str, cols: &[String]) -> bool {
    // Do not exclude cranial nerves or brainstem nuclei that merely mention cochlear/vestibular.
    if norm_name.contains("nerve") || norm_name.contains("nucle") {
        return false;
    }
    let col_match = cols
        .iter()
        .any(|c| c == "inner ear" || c == "cochlea" || c == "vestibule");
    let name_match = matches!(
        norm_name,
        "cochlea" | "vestibule" | "inner ear" | "bony labyrinth" | "membranous labyrinth"
    ) || norm_name.contains("semicircular canal")
        || norm_name.contains("semicircular duct")
        || norm_name.contains("vestibule of ear")
        || norm_name.contains("auris interna");
    col_match || name_match
}

fn matches_kidney(norm_name: &str, _cols: &[String]) -> bool {
    // Do not exclude adrenal (suprarenal) glands or systemic aorta/vena-cava trunks.
    if norm_name.contains("suprarenal") {
        return false;
    }
    matches!(norm_name, "kidney" | "ren" | "renal pelvis")
        || norm_name.contains("intrarenal")
        || norm_name.contains("renal pyramid")
        || norm_name.contains("renal cortex")
        || norm_name.contains("renal calyx")
        || norm_name.contains("renal papilla")
}

fn matches_uw_white_matter(norm_name: &str, cols: &[String]) -> bool {
    let col_match = cols.iter().any(|c| {
        c.contains("white matter")
            || c == "commissural fibres of telencephalon"
            || c == "projection fibres of telencephalon"
            || c == "association fibres of telencephalon"
    });
    let name_match = [
        "white matter",
        "corpus callosum",
        "corona radiata",
        "arcuate fasciculus",
        "uncinate fasciculus",
        "superior longitudinal fasciculus",
        "inferior longitudinal fasciculus",
        "corticospinal tract",
        "fornix of brain",
        "posterior commissure",
        "anterior commissure",
        "stria medullaris thalami",
        "stria terminalis",
    ]
    .iter()
    .any(|needle| norm_name.contains(needle));
    col_match || name_match
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn excludes_nc_and_unlicensed_models_in_publishable_mode() {
        let femur = classify_z_anatomy_license("Femur.l", &["1: Skeletal system".to_string()]);
        assert!(is_allowed_under_profile(
            &femur,
            LicenseProfile::Publishable
        ));
        assert_eq!(femur.license_tag, "CC-BY-SA-4.0");

        let ear = classify_z_anatomy_license(
            "Cochlea.r",
            &[
                "7: Nervous system & Sense organs".to_string(),
                "Cochlea".to_string(),
                "Sense organs".to_string(),
            ],
        );
        assert!(!is_allowed_under_profile(&ear, LicenseProfile::Publishable));
        assert!(is_allowed_under_profile(&ear, LicenseProfile::All));

        // Cranial nerves mentioning vestibular/cochlear must NOT be falsely excluded.
        let cn8 = classify_z_anatomy_license(
            "Vestibular nerve.l",
            &[
                "7: Nervous system & Sense organs".to_string(),
                "Cranial nerves".to_string(),
            ],
        );
        assert!(is_allowed_under_profile(&cn8, LicenseProfile::Publishable));
        assert_eq!(cn8.license_tag, "CC-BY-4.0");

        let kidney = classify_z_anatomy_license("Kidney.l", &["Urinary system".to_string()]);
        assert!(!is_allowed_under_profile(
            &kidney,
            LicenseProfile::Publishable
        ));

        let adrenal =
            classify_z_anatomy_license("Suprarenal gland.l", &["Endocrine glands".to_string()]);
        assert!(is_allowed_under_profile(
            &adrenal,
            LicenseProfile::Publishable
        ));

        let wm = classify_z_anatomy_license(
            "Corpus callosum",
            &["White matter of telencephalon".to_string()],
        );
        assert!(!is_allowed_under_profile(&wm, LicenseProfile::Publishable));
    }
}
