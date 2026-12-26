//! Geometry simplification, vertex/index cache optimization, quantization
//! (`KHR_mesh_quantization`), and compressed `.glb` shard emission (`EXT_meshopt_compression`).

use anyhow::{Context, Result};
use av_core::schema::{LodLevel, ShardMeta, sha256_hex};
use meshopt::{SimplifyOptions, VertexDataAdapter};
use serde_json::{Value, json};
use std::borrow::Cow;

/// Fixed world-space quantization scale (`0.1 mm` per `i16` unit; covers `±3.2767 m`).
pub const QUANTIZATION_SCALE: f32 = 1.0e-4;

/// Simple indexed triangle mesh buffer used between glTF ingestion and Meshopt processing.
#[derive(Debug, Clone, PartialEq)]
pub struct IndexedMesh {
    pub positions: Vec<[f32; 3]>,
    pub normals: Vec<[f32; 3]>,
    pub indices: Vec<u32>,
}

/// One structure ready to be packed into a system `.glb` shard.
pub struct ShardMeshEntry<'a> {
    pub structure_id: u32,
    pub batch_index: u32,
    pub za_name: &'a str,
    pub mesh: &'a IndexedMesh,
}

/// Output bytes and verified summary statistics for one baked `.glb` shard.
pub struct BuiltShard {
    pub glb_bytes: Vec<u8>,
    pub meta: ShardMeta,
}

/// Bounding-box-aware Meshopt simplification preserving small/thin structures (nerves,
/// vessels, auditory ossicles) while targeting desktop `LOD0` and Quest 3 `LOD1` budgets.
pub fn simplify_for_lod(mesh: &IndexedMesh, lod: LodLevel) -> IndexedMesh {
    let raw_tris = mesh.indices.len() / 3;
    if raw_tris == 0 || mesh.positions.is_empty() {
        return mesh.clone();
    }

    let (min_tris_floor, ratio, abs_error_min, diag_error_frac) = match lod {
        // High detail for desktop & Focus Drill-down
        LodLevel::Lod0 => (48usize, 0.45f32, 0.0012f32, 0.006f32),
        // Quest 3 stereo full-body budget (<= 800k visible tris across all systems)
        LodLevel::Lod1 => (24usize, 0.11f32, 0.0030f32, 0.018f32),
    };

    let (target_tris, max_error) = if raw_tris <= min_tris_floor {
        (raw_tris, 0.0)
    } else {
        let diag = mesh_bbox_diagonal(&mesh.positions);
        let scaled = ((raw_tris as f32) * ratio).round() as usize;
        let clamped_tris = scaled.max(min_tris_floor).min(raw_tris);
        let err = abs_error_min.max(diag * diag_error_frac);
        (clamped_tris, err)
    };

    let mut working_indices = if target_tris < raw_tris {
        let pos_bytes = positions_to_ne_bytes(&mesh.positions);
        if let Ok(adapter) = VertexDataAdapter::new(&pos_bytes, 12, 0) {
            let simplified = meshopt::simplify(
                &mesh.indices,
                &adapter,
                target_tris * 3,
                max_error,
                SimplifyOptions::ErrorAbsolute,
                None,
            );
            // Never allow a structure to collapse completely.
            if simplified.len() >= 3 {
                simplified
            } else {
                mesh.indices.clone()
            }
        } else {
            mesh.indices.clone()
        }
    } else {
        mesh.indices.clone()
    };

    // Vertex cache optimization followed by compact vertex-fetch reorder (drops unused vertices).
    working_indices = meshopt::optimize_vertex_cache(&working_indices, mesh.positions.len());

    #[derive(Clone, Copy, Default)]
    struct PnVertex {
        pos: [f32; 3],
        nrm: [f32; 3],
    }

    let combined: Vec<PnVertex> = mesh
        .positions
        .iter()
        .zip(mesh.normals.iter())
        .map(|(&pos, &nrm)| PnVertex { pos, nrm })
        .collect();
    let compacted = meshopt::optimize_vertex_fetch(&mut working_indices, &combined);

    let mut positions = Vec::with_capacity(compacted.len());
    let mut normals = Vec::with_capacity(compacted.len());
    for v in compacted {
        positions.push(v.pos);
        normals.push(v.nrm);
    }

    IndexedMesh {
        positions,
        normals,
        indices: working_indices,
    }
}

/// Build one `EXT_meshopt_compression` + `KHR_mesh_quantization` `.glb` shard
/// containing all structures belonging to one anatomical system at `lod`.
pub fn build_system_shard_glb(
    file_name: &str,
    entries: &[ShardMeshEntry<'_>],
    lod: LodLevel,
) -> Result<BuiltShard> {
    let mut compressed_bin: Vec<u8> = Vec::new();
    let mut fallback_byte_len: usize = 0;

    let mut buffer_views: Vec<Value> = Vec::new();
    let mut accessors: Vec<Value> = Vec::new();
    let mut meshes_json: Vec<Value> = Vec::new();
    let mut nodes_json: Vec<Value> = Vec::new();

    // Node 0: root node carrying the uniform `KHR_mesh_quantization` scale (`0.0001 m`).
    let child_indices: Vec<usize> = (1..=entries.len()).collect();
    nodes_json.push(json!({
        "name": "av_shard_root",
        "scale": [QUANTIZATION_SCALE, QUANTIZATION_SCALE, QUANTIZATION_SCALE],
        "children": child_indices,
    }));

    let mut total_triangles: u32 = 0;
    let mut total_vertices: u32 = 0;

    for entry in entries {
        let simp = simplify_for_lod(entry.mesh, lod);
        let v_count = simp.positions.len();
        let i_count = simp.indices.len();
        total_vertices = total_vertices.saturating_add(v_count as u32);
        total_triangles = total_triangles.saturating_add((i_count / 3) as u32);

        let mut q_positions: Vec<[i16; 4]> = Vec::with_capacity(v_count);
        let mut q_min = [i16::MAX; 3];
        let mut q_max = [i16::MIN; 3];
        for p in &simp.positions {
            let qx = quantize_pos(p[0]);
            let qy = quantize_pos(p[1]);
            let qz = quantize_pos(p[2]);
            q_min[0] = q_min[0].min(qx);
            q_min[1] = q_min[1].min(qy);
            q_min[2] = q_min[2].min(qz);
            q_max[0] = q_max[0].max(qx);
            q_max[1] = q_max[1].max(qy);
            q_max[2] = q_max[2].max(qz);
            q_positions.push([qx, qy, qz, 0]);
        }
        if v_count == 0 {
            q_min = [0; 3];
            q_max = [0; 3];
        }

        let q_normals: Vec<[i8; 4]> = simp
            .normals
            .iter()
            .map(|n| {
                [
                    quantize_snorm8(n[0]),
                    quantize_snorm8(n[1]),
                    quantize_snorm8(n[2]),
                    0,
                ]
            })
            .collect();

        // Use vertex format version 0 (`0xa0`) for strict Khronos EXT_meshopt_compression
        // compatibility across all browser MeshoptDecoder WASM builds.
        let enc_pos = meshopt::encode_vertex_buffer_level(&q_positions, 2, Some(0))
            .context("meshopt encode quantized positions failed")?;
        let enc_nrm = meshopt::encode_vertex_buffer_level(&q_normals, 2, Some(0))
            .context("meshopt encode quantized normals failed")?;
        let enc_idx = meshopt::encode_index_buffer(&simp.indices, v_count)
            .context("meshopt encode indices failed")?;

        // 1) Quantized POSITION bufferView (`SHORT`, VEC3, byteStride=8)
        let pos_comp_off = append_aligned4(&mut compressed_bin, &enc_pos);
        let pos_uncomp_len = v_count * 8;
        let pos_bv = buffer_views.len();
        buffer_views.push(json!({
            "buffer": 1,
            "byteOffset": fallback_byte_len,
            "byteLength": pos_uncomp_len,
            "byteStride": 8,
            "target": 34962,
            "extensions": {
                "EXT_meshopt_compression": {
                    "buffer": 0,
                    "byteOffset": pos_comp_off,
                    "byteLength": enc_pos.len(),
                    "byteStride": 8,
                    "count": v_count,
                    "mode": "ATTRIBUTES",
                    "filter": "NONE"
                }
            }
        }));
        fallback_byte_len = align4(fallback_byte_len + pos_uncomp_len);

        // 2) Quantized NORMAL bufferView (`BYTE` normalized, VEC3, byteStride=4)
        let nrm_comp_off = append_aligned4(&mut compressed_bin, &enc_nrm);
        let nrm_uncomp_len = v_count * 4;
        let nrm_bv = buffer_views.len();
        buffer_views.push(json!({
            "buffer": 1,
            "byteOffset": fallback_byte_len,
            "byteLength": nrm_uncomp_len,
            "byteStride": 4,
            "target": 34962,
            "extensions": {
                "EXT_meshopt_compression": {
                    "buffer": 0,
                    "byteOffset": nrm_comp_off,
                    "byteLength": enc_nrm.len(),
                    "byteStride": 4,
                    "count": v_count,
                    "mode": "ATTRIBUTES",
                    "filter": "NONE"
                }
            }
        }));
        fallback_byte_len = align4(fallback_byte_len + nrm_uncomp_len);

        // 3) Triangle INDICES bufferView (`UNSIGNED_SHORT` or `UNSIGNED_INT`)
        let (idx_comp_type, idx_stride) = if v_count <= 65535 {
            (5123u32, 2usize)
        } else {
            (5125u32, 4usize)
        };
        let idx_comp_off = append_aligned4(&mut compressed_bin, &enc_idx);
        let idx_uncomp_len = i_count * idx_stride;
        let idx_bv = buffer_views.len();
        buffer_views.push(json!({
            "buffer": 1,
            "byteOffset": fallback_byte_len,
            "byteLength": idx_uncomp_len,
            "target": 34963,
            "extensions": {
                "EXT_meshopt_compression": {
                    "buffer": 0,
                    "byteOffset": idx_comp_off,
                    "byteLength": enc_idx.len(),
                    "byteStride": idx_stride,
                    "count": i_count,
                    "mode": "TRIANGLES"
                }
            }
        }));
        fallback_byte_len = align4(fallback_byte_len + idx_uncomp_len);

        let pos_acc = accessors.len();
        accessors.push(json!({
            "bufferView": pos_bv,
            "componentType": 5122,
            "count": v_count,
            "type": "VEC3",
            "min": [q_min[0], q_min[1], q_min[2]],
            "max": [q_max[0], q_max[1], q_max[2]]
        }));
        let nrm_acc = accessors.len();
        accessors.push(json!({
            "bufferView": nrm_bv,
            "componentType": 5120,
            "normalized": true,
            "count": v_count,
            "type": "VEC3"
        }));
        let idx_acc = accessors.len();
        accessors.push(json!({
            "bufferView": idx_bv,
            "componentType": idx_comp_type,
            "count": i_count,
            "type": "SCALAR"
        }));

        let mesh_idx = meshes_json.len();
        meshes_json.push(json!({
            "name": entry.za_name,
            "primitives": [{
                "attributes": {
                    "POSITION": pos_acc,
                    "NORMAL": nrm_acc
                },
                "indices": idx_acc,
                "mode": 4
            }]
        }));

        nodes_json.push(json!({
            "name": entry.za_name,
            "mesh": mesh_idx,
            "extras": {
                "structure_id": entry.structure_id,
                "batch_index": entry.batch_index,
                "za_name": entry.za_name
            }
        }));
    }

    pad_vec4(&mut compressed_bin, 0);
    if fallback_byte_len == 0 {
        fallback_byte_len = 4;
    }

    let root = json!({
        "asset": {
            "version": "2.0",
            "generator": format!("anatomia-virtualis av-bake {}", env!("CARGO_PKG_VERSION"))
        },
        "extensionsUsed": ["EXT_meshopt_compression", "KHR_mesh_quantization"],
        "extensionsRequired": ["EXT_meshopt_compression", "KHR_mesh_quantization"],
        "scene": 0,
        "scenes": [{ "nodes": [0] }],
        "nodes": nodes_json,
        "meshes": meshes_json,
        "accessors": accessors,
        "bufferViews": buffer_views,
        "buffers": [
            { "byteLength": compressed_bin.len() },
            {
                "byteLength": fallback_byte_len,
                "extensions": {
                    "EXT_meshopt_compression": { "fallback": true }
                }
            }
        ]
    });

    let mut json_bytes = serde_json::to_vec(&root)?;
    pad_vec4(&mut json_bytes, b' ');

    let glb = gltf::binary::Glb {
        header: gltf::binary::Header {
            magic: *b"glTF",
            version: 2,
            length: 0,
        },
        json: Cow::Owned(json_bytes),
        bin: Some(Cow::Owned(compressed_bin)),
    };
    let glb_bytes = glb
        .to_vec()
        .context("failed to serialize compressed shard glb")?;
    let sha256 = sha256_hex(&glb_bytes);

    Ok(BuiltShard {
        meta: ShardMeta {
            file: file_name.to_string(),
            byte_size: glb_bytes.len() as u64,
            sha256,
            triangle_count: total_triangles,
            vertex_count: total_vertices,
        },
        glb_bytes,
    })
}

fn quantize_pos(meters: f32) -> i16 {
    let scaled = (meters / QUANTIZATION_SCALE).round();
    scaled.clamp(f32::from(i16::MIN), f32::from(i16::MAX)) as i16
}

fn quantize_snorm8(v: f32) -> i8 {
    let scaled = (v.clamp(-1.0, 1.0) * 127.0).round();
    scaled.clamp(-127.0, 127.0) as i8
}

fn mesh_bbox_diagonal(positions: &[[f32; 3]]) -> f32 {
    let mut min = [f32::INFINITY; 3];
    let mut max = [f32::NEG_INFINITY; 3];
    for p in positions {
        for i in 0..3 {
            min[i] = min[i].min(p[i]);
            max[i] = max[i].max(p[i]);
        }
    }
    let dx = max[0] - min[0];
    let dy = max[1] - min[1];
    let dz = max[2] - min[2];
    (dx * dx + dy * dy + dz * dz).sqrt()
}

fn positions_to_ne_bytes(positions: &[[f32; 3]]) -> Vec<u8> {
    let mut out = Vec::with_capacity(positions.len() * 12);
    for p in positions {
        for &c in p {
            out.extend_from_slice(&c.to_ne_bytes());
        }
    }
    out
}

fn align4(n: usize) -> usize {
    (n + 3) & !3
}

fn pad_vec4(buf: &mut Vec<u8>, byte: u8) {
    while !buf.len().is_multiple_of(4) {
        buf.push(byte);
    }
}

fn append_aligned4(buf: &mut Vec<u8>, data: &[u8]) -> usize {
    pad_vec4(buf, 0);
    let off = buf.len();
    buf.extend_from_slice(data);
    off
}
