//! Verify contacts in the actual packed reconstruction, independent of the baker's fit audit.
//! Run from the workspace with AV_FITTED_DIR=assets/fitted cargo test --release -p av-bake --test fitted_geometry -- --ignored --nocapture
mod support;

use av_core::schema::{AtlasManifest, LodLevel, sha256_hex};
use serde_json::Value;
use std::{collections::HashMap, env, fs, path::Path};
use support::Mesh;

fn stream<'a>(json: &Value, bin: &'a [u8], accessor: &Value, mode: &str) -> (&'a [u8], usize) {
    let a = &json["accessors"][accessor.as_u64().unwrap() as usize];
    let view = &json["bufferViews"][a["bufferView"].as_u64().unwrap() as usize];
    let ext = &view["extensions"]["EXT_meshopt_compression"];
    assert_eq!(ext["mode"], mode);
    assert_eq!(ext["count"], a["count"]);
    if mode == "ATTRIBUTES" {
        let stride = match a["componentType"].as_u64() {
            Some(5122) => 8,
            Some(5120) => 4,
            other => panic!("Unexpected vertex type {other:?}"),
        };
        assert_eq!(ext["byteStride"], stride);
    } else {
        assert_eq!(mode, "TRIANGLES");
        assert_eq!(a["count"].as_u64().unwrap() % 3, 0);
        assert!(matches!(a["componentType"].as_u64(), Some(5123 | 5125)));
    }
    let start = ext["byteOffset"].as_u64().unwrap() as usize;
    let len = ext["byteLength"].as_u64().unwrap() as usize;
    (
        &bin[start..start + len],
        a["count"].as_u64().unwrap() as usize,
    )
}

fn decode(
    dir: &Path,
    manifest: &AtlasManifest,
    lod: LodLevel,
    checks: &[Pair],
) -> HashMap<String, Mesh> {
    let mut meshes = HashMap::new();
    for system in &manifest.systems {
        let shard = &system.shards[&lod];
        let bytes = fs::read(dir.join(&shard.file)).unwrap();
        assert_eq!(sha256_hex(&bytes), shard.sha256, "{}", shard.file);
        let glb = gltf::binary::Glb::from_slice(&bytes).unwrap();
        let json: Value = serde_json::from_slice(&glb.json).unwrap();
        let scale = serde_json::from_value(json["nodes"][0]["scale"].clone()).unwrap();
        let bin = glb.bin.as_deref().unwrap();
        for node in json["nodes"].as_array().unwrap().iter().skip(1) {
            let name = node["extras"]["za_name"].as_str().unwrap();
            if !checks.iter().any(|Pair(a, b, _)| name == a || name == b) {
                continue;
            }
            let mesh = &json["meshes"][node["mesh"].as_u64().unwrap() as usize];
            let prim = &mesh["primitives"][0];
            let (src, count) = stream(&json, bin, &prim["attributes"]["POSITION"], "ATTRIBUTES");
            let positions = meshopt::decode_vertex_buffer::<[i16; 4]>(src, count).unwrap();
            let (src, count) = stream(&json, bin, &prim["attributes"]["NORMAL"], "ATTRIBUTES");
            let normals = meshopt::decode_vertex_buffer::<[i8; 4]>(src, count).unwrap();
            let (src, count) = stream(&json, bin, &prim["indices"], "TRIANGLES");
            let indices = meshopt::decode_index_buffer::<u32>(src, count).unwrap();
            let decoded = Mesh::from_quantized(&positions, &normals, &indices, scale);
            assert!(
                meshes.insert(name.to_owned(), decoded).is_none(),
                "Repeated {name}"
            );
        }
    }
    meshes
}

enum Check {
    Rim(usize),
    Contact,
    Separate,
    Joint,
    Clearance,
    Report,
}

struct Pair(String, String, Check);

fn pairs() -> Vec<Pair> {
    use Check::*;
    let mut pairs = Vec::new();
    for (side, letter, title) in [("left", "l", "Left"), ("right", "r", "Right")] {
        let upper = letter.to_uppercase();
        let mut pair = |a: &str, b: &str, check| pairs.push(Pair(a.into(), b.into(), check));
        let iliac = format!("Common iliac artery.{letter}");
        let external = format!("External iliac artery.{letter}");
        let vein = format!("External iliac vein.{letter}");
        let brachio = format!("{title} brachiocephalic vein");
        pair(
            "VH_F_descending_aorta_b",
            &iliac,
            Rim(if letter == "l" { 22 } else { 20 }),
        );
        pair(&iliac, &external, Rim(8));
        pair(&external, &format!("Femoral artery.{letter}"), Rim(8));
        pair(
            &format!("VH_F_{side}_common_iliac_vein"),
            &vein,
            Rim(if letter == "l" { 16 } else { 20 }),
        );
        pair(&vein, &format!("Femoral vein.{letter}"), Rim(8));
        pair(
            "VH_F_superior_vena_cava",
            &brachio,
            Rim(if letter == "l" { 25 } else { 28 }),
        );
        pair(&brachio, &format!("{title} subclavian vein"), Contact);
        let jugular = format!("Internal jugular vein.{letter}");
        pair(&brachio, &jugular, Rim(8));
        pair(&jugular, &format!("Clavicle.{letter}"), Separate);
        let proximal = if side == "left" {
            "VH_F_left_common_carotid_artery_b"
        } else {
            "VH_F_brachiocephalic_artery_b"
        };
        pair(&brachio, proximal, Separate);
        pair(&jugular, proximal, Separate);
        pair(&external, &vein, Separate);
        if side == "left" {
            pair("VH_F_internal_iliac_vein_L", &vein, Rim(2));
            pair(&brachio, "VH_F_manubrium", Separate);
        }

        for (branch, distal) in [
            ("common carotid", "Internal carotid"),
            ("subclavian", "Axillary"),
        ] {
            let proximal = if side == "left" {
                format!("VH_F_left_{}_artery", branch.replace(' ', "_"))
            } else {
                "VH_F_brachiocephalic_artery".to_owned()
            };
            let donor = format!("{title} {branch} artery");
            pair(&format!("{proximal}_a"), &donor, Separate);
            pair(&format!("{proximal}_b"), &donor, Contact);
            pair(&donor, &format!("{distal} artery.{letter}"), Contact);
        }

        let talus = format!("Talus.{letter}");
        pair(&talus, &format!("VH_F_tibia_{upper}"), Joint);
        pair(&talus, &format!("VH_F_fibula_{upper}"), Joint);
        for (structure, bone) in [
            ("Great saphenous vein", "tibia"),
            ("Small saphenous vein", "fibula"),
            ("Saphenous nerve", "tibia"),
            ("Sural nerve", "fibula"),
            ("Fibular artery", "fibula"),
            ("Fibular veins", "fibula"),
        ] {
            pair(
                &format!("{structure}.{letter}"),
                &format!("VH_F_{bone}_{upper}"),
                Clearance,
            );
        }
        pair(&format!("Clavicle.{letter}"), "VH_F_manubrium", Joint);
        pair(&format!("Sciatic nerve.{letter}"), "VH_F_sacrum", Clearance);
        for vertebra in [2, 3] {
            pair(
                &format!("Femoral nerve.{letter}"),
                &format!("VH_F_lumbar_vertebra_{vertebra}"),
                Clearance,
            );
        }
        for (head, vastus) in [("Medial", "Medialis"), ("Lateral", "Lateralis")] {
            pair(
                &format!("VHF:{side}-Gastrocnemius{head}"),
                &format!("Calcaneal tendon.{letter}"),
                Contact,
            );
            pair(
                &format!("VHF:{side}-Vastus{vastus}"),
                &format!("VH_F_tendon_of_quadriceps_femoris_{upper}"),
                Report,
            );
        }
    }
    pairs
}

#[test]
#[ignore = "requires a full female reconstruction including Z-Anatomy donors"]
fn fitted_geometry() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .join(env::var_os("AV_FITTED_DIR").expect("Set AV_FITTED_DIR"));
    let manifest =
        AtlasManifest::from_json_str(&fs::read_to_string(dir.join("manifest.json")).unwrap())
            .unwrap();
    let checks = pairs();
    let mut failures = Vec::new();
    for lod in [LodLevel::Lod0, LodLevel::Lod1] {
        let meshes = decode(&dir, &manifest, lod, &checks);
        for Pair(a, b, check) in &checks {
            let source = meshes
                .get(a)
                .unwrap_or_else(|| panic!("Missing {a} at {lod:?}"));
            let shell = meshes
                .get(b)
                .unwrap_or_else(|| panic!("Missing {b} at {lod:?}"));
            let gap = source.distance(shell);
            let mut line = format!("{lod:?} {a} / {b} gap={gap:.4} mm");
            let ok = match check {
                Check::Rim(expected) => {
                    let shared = source.shared_edges(shell);
                    line += &format!(" opposite edges with matching normals={shared}/{expected}");
                    shared == *expected
                }
                Check::Contact => gap <= 0.5,
                Check::Separate => gap > 0.5,
                Check::Report => true,
                Check::Joint | Check::Clearance => {
                    let p = source.penetration(shell);
                    line += &format!(" inside={} depth={:.4} mm", p.inside, p.depth);
                    if let Some(point) = p.point {
                        line += &format!(" at {point:.3}");
                    }
                    if shell.irregular_edges != 0 || p.uncertain != 0 {
                        line += &format!(
                            " UNCERTAIN irregular_edges={} parity_disagreements={}",
                            shell.irregular_edges, p.uncertain
                        );
                    }
                    p.inside == 0 && gap > 0.0 && (matches!(check, Check::Clearance) || gap < 5.0)
                }
            };
            println!("{line}");
            if !ok {
                failures.push(line);
            }
        }
    }
    assert!(
        failures.is_empty(),
        "Geometry regressions:\n{}",
        failures.join("\n")
    );
}
