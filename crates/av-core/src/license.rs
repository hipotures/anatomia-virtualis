//! Explicit licensing and provenance classifier for Z-Anatomy sub-models.
//!
//! Enforces `--publishable` mode by deterministically identifying and excluding
//! third-party sub-models with Non-Commercial (NC) terms or missing open-license
//! declarations.

use crate::schema::LicenseProfile;
use crate::terminology::fold_search_text;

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
/// Known Z-Anatomy third-party exceptions documented in `docs/architecture.md`:
/// - Inner ear sub-model (`CC-BY-NC-SA-4.0`)
/// - Kidney sub-model (`CC-BY-NC-4.0`)
/// - University of Washington white matter brain tracts (missing explicit open license)
/// - Default Z-Anatomy / BodyParts3D geometry (`CC-BY-SA-4.0`, publishable)
pub fn classify_z_anatomy_license(
    za_name: &str,
    za_collections: &[String],
) -> LicenseClassification {
    let haystack = build_haystack(za_name, za_collections);

    if matches_inner_ear(&haystack) {
        return LicenseClassification {
            license_tag: "CC-BY-NC-SA-4.0",
            attribution_id: "z-anatomy-inner-ear-nc",
            publishable: false,
            exclusion_reason: Some(
                "Non-Commercial clause (inner ear attribution: CC-BY-NC-SA-4.0)",
            ),
        };
    }

    if matches_kidney(&haystack) {
        return LicenseClassification {
            license_tag: "CC-BY-NC-4.0",
            attribution_id: "z-anatomy-kidney-nc",
            publishable: false,
            exclusion_reason: Some("Non-Commercial clause (kidney attribution: CC-BY-NC-4.0)"),
        };
    }

    if matches_uw_white_matter(&haystack) {
        return LicenseClassification {
            license_tag: "UNSPECIFIED-THIRD-PARTY",
            attribution_id: "uw-white-matter-unlicensed",
            publishable: false,
            exclusion_reason: Some(
                "Missing explicit open license (University of Washington white matter model)",
            ),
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

fn build_haystack(za_name: &str, za_collections: &[String]) -> String {
    let mut parts = Vec::with_capacity(za_collections.len() + 1);
    parts.push(fold_search_text(za_name));
    for col in za_collections {
        parts.push(fold_search_text(col));
    }
    parts.join(" | ")
}

fn matches_inner_ear(haystack: &str) -> bool {
    [
        "inner ear",
        "bony labyrinth",
        "membranous labyrinth",
        "cochlea",
        "semicircular canal",
        "semicircular duct",
        "vestibule of ear",
        "auris interna",
    ]
    .iter()
    .any(|needle| haystack.contains(needle))
}

fn matches_kidney(haystack: &str) -> bool {
    [
        "kidney",
        "renal pyramid",
        "renal cortex",
        "renal pelvis",
        "renal calyx",
        "ren.",
        "ren ",
    ]
    .iter()
    .any(|needle| haystack.contains(needle))
        || haystack == "ren"
}

fn matches_uw_white_matter(haystack: &str) -> bool {
    [
        "white matter",
        "corpus callosum",
        "corona radiata",
        "arcuate fasciculus",
        "uncinate fasciculus",
        "superior longitudinal fasciculus",
        "inferior longitudinal fasciculus",
        "corticospinal tract",
        "fornix of brain",
    ]
    .iter()
    .any(|needle| haystack.contains(needle))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn excludes_nc_and_unlicensed_models_in_publishable_mode() {
        let femur = classify_z_anatomy_license("Femur.l", &["Skeletal system".to_string()]);
        assert!(is_allowed_under_profile(
            &femur,
            LicenseProfile::Publishable
        ));
        assert_eq!(femur.license_tag, "CC-BY-SA-4.0");

        let ear = classify_z_anatomy_license("Cochlea.r", &["Inner ear".to_string()]);
        assert!(!is_allowed_under_profile(&ear, LicenseProfile::Publishable));
        assert!(is_allowed_under_profile(&ear, LicenseProfile::All));

        let kidney = classify_z_anatomy_license("Kidney.l", &["Urinary system".to_string()]);
        assert!(!is_allowed_under_profile(
            &kidney,
            LicenseProfile::Publishable
        ));

        let wm = classify_z_anatomy_license(
            "Arcuate fasciculus.l",
            &["White matter tracts".to_string()],
        );
        assert!(!is_allowed_under_profile(&wm, LicenseProfile::Publishable));
    }
}
