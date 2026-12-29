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

use av_core::terminology::{Ta2Row, fold_search_text, lookup_embedded_polish};
use glam::Vec3;

// Project onto a triangle's plane when inside it, otherwise onto its nearest edge.
fn nearest(p: Vec3, a: Vec3, b: Vec3, c: Vec3) -> Vec3 {
    let n = (b - a).cross(c - a);
    let edges = [(a, b), (b, c), (c, a)];
    if n.length_squared() > 0.
        && edges
            .iter()
            .all(|&(u, v)| (v - u).cross(p - u).dot(n) >= 0.)
    {
        return p - n * ((p - a).dot(n) / n.length_squared());
    }
    let mut best = a;
    for (u, v) in edges {
        let d = v - u;
        if d.length_squared() > 0. {
            let q = u + d * ((p - u).dot(d) / d.length_squared()).clamp(0., 1.);
            if q.distance_squared(p) < best.distance_squared(p) {
                best = q;
            }
        }
    }
    best
}

pub fn landmarks(
    manifest: &mut AtlasManifest,
    raw: &RawSceneMeta,
    meshes: &HashMap<String, crate::ExtractedGlbMesh>,
    rows: &[Ta2Row],
) {
    let parts: HashMap<_, _> = manifest
        .structures
        .iter()
        .map(|s| (&s.za_name, s))
        .collect();
    let terms: HashMap<_, _> = rows
        .iter()
        .map(|r| (fold_search_text(&r.name_en), r))
        .collect();
    for line in &raw.leaders {
        let Some(part) = parts.get(&line.owner) else {
            continue;
        };
        let Some(name) = line
            .label
            .strip_suffix(".s")
            .or_else(|| line.label.strip_suffix(".t"))
        else {
            continue;
        };
        if name == part.name_en || name.is_empty() {
            continue;
        }
        let origin = Vec3::from(line.origin);
        let Some(tip) = line
            .points
            .iter()
            .copied()
            .map(Vec3::from)
            .filter(|v| v.is_finite())
            .max_by(|a, b| {
                a.distance_squared(origin)
                    .total_cmp(&b.distance_squared(origin))
            })
        else {
            continue;
        };
        let mesh = &meshes[&line.owner].mesh;
        let pos = |i: u32| Vec3::from(mesh.positions[i as usize]);
        let mut best = None;
        let mut limit = 0.006_f32.powi(2);
        for f in mesh.indices.as_chunks::<3>().0 {
            let q = nearest(tip, pos(f[0]), pos(f[1]), pos(f[2]));
            let dist = tip.distance_squared(q);
            if dist < limit {
                limit = dist;
                best = Some(q);
            }
        }
        let Some(q) = best else { continue };
        let code = terms
            .get(&fold_search_text(name))
            .map(|r| r.ta2_code.as_str());
        let marks = &mut manifest.study.entry(part.id).or_default().landmarks;
        if !marks.iter().any(|m| m.label == line.label) {
            marks.push(av_core::schema::Landmark {
                label: line.label.clone(),
                line: line.line.clone(),
                name_en: name.to_owned(),
                name_pl: lookup_embedded_polish(code, name).map(str::to_owned),
                point: q.to_array(),
            });
        }
    }
}

#[test]
fn leaders_project_to_faces_edges_and_collapsed_segments() {
    let near = |p| nearest(p, Vec3::ZERO, Vec3::X, Vec3::Y);
    assert_eq!(near(Vec3::new(0.25, 0.5, 0.01)), Vec3::new(0.25, 0.5, 0.));
    assert_eq!(near(Vec3::ONE), Vec3::new(0.5, 0.5, 0.));
    assert_eq!(nearest(Vec3::ONE, Vec3::ZERO, Vec3::ZERO, Vec3::X), Vec3::X);
}

// Publish one explicit reference per source entry. The embedded prose stays offline.
fn wikipedia(body: &str) -> Option<String> {
    body.split_whitespace().find_map(|token| {
        let path = token
            .strip_prefix("https://")
            .or_else(|| token.strip_prefix("http://"))?;
        let (language, article) = path.split_once(".wikipedia.org/wiki/")?;
        if !matches!(language, "en" | "fr" | "pl")
            || article.is_empty()
            || article.contains([':', '?', '\\', '<', '>', '"'])
            || article.starts_with(['/', '.'])
        {
            return None;
        }
        Some(format!("https://{path}"))
    })
}

pub fn links(manifest: &mut AtlasManifest, raw: &RawSceneMeta) {
    for s in &manifest.structures {
        let name = s
            .za_name
            .strip_suffix(".l")
            .or_else(|| s.za_name.strip_suffix(".r"))
            .unwrap_or(&s.za_name);
        if let Some(url) = raw.texts.get(name).and_then(|body| wikipedia(body)) {
            manifest.study.entry(s.id).or_default().wikipedia = Some(url);
        }
    }
}

#[test]
fn keep_only_article_links_from_known_wikipedia_hosts() {
    assert_eq!(
        wikipedia("Body\nhttp://en.wikipedia.org/wiki/Test_(example)").as_deref(),
        Some("https://en.wikipedia.org/wiki/Test_(example)")
    );
    for token in [
        "javascript:alert(1)",
        "https://en.wikipedia.org@example.com/wiki/X",
        "https://en.wikipedia.org/wiki/Special:Random",
        "https://example.com/wiki/X",
    ] {
        assert!(wikipedia(token).is_none());
    }
}
