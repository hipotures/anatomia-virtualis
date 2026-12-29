//! Side-aware links for Z-Anatomy attachment overlays. The Blender parent is
//! commonly the bone carrying the patch, so it cannot identify the muscle.
use av_core::schema::{StructureRecord, SurfaceInput};
use std::collections::BTreeMap;

pub const PATCHES: &str = "2: Muscular insertions";
pub const REGIONS: &str = "9: Regions of human body";

pub fn patch(name: &str) -> Option<(String, bool)> {
    let (base, suffix) = name.rsplit_once('.')?;
    let (suffix, side) = match suffix.as_bytes().last()? {
        b'l' => (&suffix[..suffix.len() - 1], ".l"),
        b'r' => (&suffix[..suffix.len() - 1], ".r"),
        _ => (suffix, ""),
    };
    let origin = match suffix.as_bytes().first()? {
        b'o' => true,
        b'e' => false,
        _ => return None,
    };
    suffix[1..]
        .bytes()
        .all(|c| c.is_ascii_digit())
        .then(|| (format!("{base}{side}"), origin))
}

fn owner(name: &str) -> String {
    let name = name.to_ascii_lowercase();
    let (body, side) = name.rsplit_once('.').unwrap_or((&name, ""));
    let body = body.trim_matches(['(', ')']);
    let body = [" head of ", " part of "]
        .iter()
        .find_map(|sep| body.split_once(sep).map(|p| p.1))
        .unwrap_or(body);
    format!("{}.{side}", body.strip_suffix(" muscle").unwrap_or(body))
}

pub fn link(inputs: &mut BTreeMap<String, SurfaceInput>, structures: &[StructureRecord]) {
    let mut groups = BTreeMap::<_, Vec<_>>::new();
    for s in structures.iter().filter(|s| s.system_id == "muscular") {
        groups.entry(owner(&s.za_name)).or_default().push(s);
    }
    for (name, input) in inputs {
        if input.collection != PATCHES {
            continue;
        }
        input.ta2_code = None;
        let Some((target, _)) = patch(name) else {
            continue;
        };
        let Some(group) = groups.get(&owner(&target)) else {
            continue;
        };
        if let Some(s) = group.iter().find(|s| s.za_name == target) {
            input.muscles.push(s.za_name.clone());
            input.ta2_code.clone_from(&s.ta2_code);
        } else if !target.contains(" part of ") && !target.contains(" head of ") {
            input.muscles = group.iter().map(|s| s.za_name.clone()).collect();
            input.muscles.sort();
        }
    }
}

pub fn overlays(
    manifest: &mut av_core::schema::AtlasManifest,
    inputs: &BTreeMap<String, SurfaceInput>,
    raw: &av_core::schema::RawSceneMeta,
    geometry: &std::collections::HashMap<String, crate::ExtractedGlbMesh>,
) -> anyhow::Result<()> {
    let parts: BTreeMap<_, _> = manifest
        .structures
        .iter()
        .map(|s| (&s.za_name, s))
        .collect();
    for obj in &raw.objects {
        let Some(input) = inputs.get(&obj.za_name) else {
            continue;
        };
        if input.collection != PATCHES || input.muscles.is_empty() {
            continue;
        }
        let Some(bone) = obj
            .parent_za_name
            .as_ref()
            .and_then(|k| parts.get(k))
            .filter(|s| s.system_id == "skeletal")
        else {
            continue;
        };
        let Some((_, origin)) = patch(&obj.za_name) else {
            continue;
        };
        let mesh = &geometry[&obj.za_name].mesh;
        let mut positions = Vec::with_capacity(mesh.positions.len() * 3);
        for &v in mesh.positions.iter().flatten() {
            let q = (v * 10_000.).round();
            anyhow::ensure!(
                (i16::MIN as f32..=i16::MAX as f32).contains(&q),
                "Attachment outside atlas range: {}",
                obj.za_name
            );
            positions.push(q as i16);
        }
        for name in &input.muscles {
            let Some(muscle) = parts.get(name) else {
                continue;
            };
            manifest
                .study
                .entry(muscle.id)
                .or_default()
                .attachments
                .push(av_core::schema::Attachment {
                    source: obj.za_name.clone(),
                    bone: bone.id,
                    origin,
                    positions: positions.clone(),
                    indices: mesh.indices.clone(),
                });
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn side_and_attachment_suffix_are_independent() {
        assert_eq!(
            patch("Deltoid muscle.e2l"),
            Some(("Deltoid muscle.l".into(), false))
        );
        assert_eq!(patch("Trunk.o"), Some(("Trunk".into(), true)));
        assert_eq!(patch("Trunk.l"), None);
        assert_eq!(patch("Trunk.extra"), None);
        assert_eq!(
            owner("Long head of biceps brachii.l"),
            owner("Biceps brachii muscle.l")
        );
        assert_ne!(
            owner("Deltoid muscle.r"),
            owner("Acromial part of deltoid muscle.l")
        );
        assert_ne!(
            owner("Bursa of deltoid muscle.l"),
            owner("Deltoid muscle.l")
        );
    }
}
