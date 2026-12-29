//! Optional study data derived only for members of the filtered catalog.
use av_core::schema::{AtlasManifest, Laterality, RawSceneMeta};
use av_core::tissue::TissueKind;
use std::collections::HashMap;

pub fn muscles(manifest: &mut AtlasManifest, raw: &RawSceneMeta) {
    let source: HashMap<_, _> = raw.objects.iter().map(|o| (&o.za_name, o)).collect();
    let nerves: HashMap<_, _> = manifest
        .structures
        .iter()
        .filter(|s| s.system_id == "nervous")
        .map(|s| (s.za_name.as_str(), s.id))
        .collect();
    for muscle in manifest
        .structures
        .iter()
        .filter(|s| s.system_id == "muscular" && s.primary_tissue == TissueKind::Muscle as u8)
    {
        let obj = source[&muscle.za_name];
        let info = manifest.study.entry(muscle.id).or_default();
        info.action = obj
            .material_slots
            .iter()
            .find(|mat| {
                matches!(
                    mat.as_str(),
                    "Abductor"
                        | "Adductor"
                        | "Extension"
                        | "Flexion"
                        | "External rotation"
                        | "Flexion fingers"
                        | "Internal rotator"
                        | "Levator"
                        | "Orbicularis/Constrictor"
                        | "Depressor"
                        | "Extensor extremities"
                        | "Biarticular"
                        | "Extension hand/foot"
                        | "Ingestion"
                        | "Phonation"
                        | "Flexion hand/foot"
                        | "Masticator"
                )
            })
            .cloned();
        let suffix = match muscle.laterality {
            Laterality::Left => ".l",
            Laterality::Right => ".r",
            _ => continue,
        };
        // Collection membership can include ancestors of an innervating branch.
        for group in &obj.za_collections {
            if group.contains(" nerve")
                && let Some(id) = nerves.get(format!("{group}{suffix}").as_str())
            {
                info.nerves.push(*id);
            }
        }
        info.nerves.sort_unstable();
        info.nerves.dedup();
    }
}
