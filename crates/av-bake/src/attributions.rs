//! Attribution record registry and `ATTRIBUTIONS.md` generator.

use av_core::schema::{AttributionRecord, BakeReport, LicenseProfile};
use std::collections::BTreeSet;

/// Canonical attribution metadata for Z-Anatomy and bundled third-party components.
pub fn attributions_for_ids(used_ids: &BTreeSet<String>) -> Vec<AttributionRecord> {
    let catalog = [
        AttributionRecord {
            id: "z-anatomy-bodyparts3d".to_string(),
            title: "Z-Anatomy (derived from BodyParts3D, DBCLS)".to_string(),
            license_tag: "CC-BY-SA-4.0".to_string(),
            source_url: "https://github.com/Z-Anatomy/Models-of-human-anatomy".to_string(),
            notes: "Derived from BodyParts3D (The Database Center for Life Science, CC-BY-SA 2.1 Japan) and adapted by Z-Anatomy under CC-BY-SA 4.0.".to_string(),
        },
        AttributionRecord {
            id: "dundee-cranial-nerves".to_string(),
            title: "Cranial Nerves and Foramina — University of Dundee, CAHID".to_string(),
            license_tag: "CC-BY-4.0".to_string(),
            source_url: "https://github.com/Z-Anatomy/Models-of-human-anatomy".to_string(),
            notes: "Included in Z-Anatomy under CC-BY 4.0.".to_string(),
        },
        AttributionRecord {
            id: "dundee-inner-ear-nc".to_string(),
            title: "Anatomy of the Inner Ear — University of Dundee School of Medicine".to_string(),
            license_tag: "CC-BY-NC-SA-4.0".to_string(),
            source_url: "https://github.com/Z-Anatomy/Models-of-human-anatomy".to_string(),
            notes: "Non-Commercial license; excluded automatically in --publishable builds.".to_string(),
        },
        AttributionRecord {
            id: "lissie-cowley-kidney-nc".to_string(),
            title: "Kidney — Lissie Cowley".to_string(),
            license_tag: "CC-BY-NC-4.0".to_string(),
            source_url: "https://github.com/Z-Anatomy/Models-of-human-anatomy".to_string(),
            notes: "Non-Commercial license; excluded automatically in --publishable builds.".to_string(),
        },
        AttributionRecord {
            id: "uw-white-matter-unlicensed".to_string(),
            title: "White matter — University of Washington".to_string(),
            license_tag: "UNSPECIFIED-THIRD-PARTY".to_string(),
            source_url: "https://github.com/Z-Anatomy/Models-of-human-anatomy".to_string(),
            notes: "No explicit open license statement in upstream Z-Anatomy attribution; excluded in --publishable builds.".to_string(),
        },
    ];

    catalog
        .into_iter()
        .filter(|rec| used_ids.contains(&rec.id))
        .collect()
}

/// Render a human-readable `ATTRIBUTIONS.md` documenting included datasets and any
/// structures excluded under `--publishable`.
pub fn render_attributions_md(attributions: &[AttributionRecord], report: &BakeReport) -> String {
    let mut md = String::new();
    md.push_str("# Third-Party Anatomical Data Attributions\n\n");
    md.push_str(&format!(
        "- **License Profile:** `{:?}`\n",
        report.license_profile
    ));
    md.push_str(&format!(
        "- **Included Structures:** {}\n",
        report.matched_structures + report.unmatched_retained
    ));
    md.push_str(&format!(
        "- **Excluded by License Policy:** {}\n\n",
        report.excluded.len()
    ));

    md.push_str("## Included Sources\n\n");
    for a in attributions {
        md.push_str(&format!(
            "- **{}** (`{}`) — {}\n  - Source: {}\n",
            a.title, a.license_tag, a.notes, a.source_url
        ));
    }

    if report.license_profile == LicenseProfile::Publishable && !report.excluded.is_empty() {
        md.push_str("\n## Excluded Sub-models (`--publishable` mode)\n\n");
        md.push_str("The following upstream objects were excluded to avoid Non-Commercial restrictions or missing open-license declarations:\n\n");
        for ex in &report.excluded {
            md.push_str(&format!(
                "- `{}` (`{}`): {}\n",
                ex.za_name, ex.license_tag, ex.reason
            ));
        }
    }

    md.push_str("\n---\nGenerated automatically by `av-bake`. Source code in this repository is CC0-1.0; third-party anatomical assets retain their respective licenses above.\n");
    md
}
