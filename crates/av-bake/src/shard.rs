//! Geometry tissue seam splitting, boundary-preserving Meshopt simplification,
//! offline self-cavity AO / discrete curvature / PCA fiber axis computation,
//! `i64` post-quantization degenerate triangle removal, per-LOD surface pin anchor
//! generation, and compressed `.glb` shard emission (`EXT_meshopt_compression` +
//! `KHR_mesh_quantization` + `_AV_TISSUE`).

use anyhow::{Context, Result};
use av_core::schema::{LodLevel, PinAnchor, ShardMeta, sha256_hex};
use av_core::tissue::TissueKind;
use meshopt::{SimplifyOptions, VertexDataAdapter};
use serde_json::{Value, json};
use std::borrow::Cow;
use std::collections::{BTreeMap, HashMap};

mod tubes;

const DEFAULT_LOD1_RATIO: f32 = 0.11;

/// Fixed world-space quantization scale (`0.1 mm` per `i16` unit; covers `±3.2767 m`).
pub const QUANTIZATION_SCALE: f32 = 1.0e-4;

/// Simple indexed triangle mesh buffer used between glTF ingestion and Meshopt processing.
#[derive(Debug, Clone, PartialEq)]
pub struct IndexedMesh {
    pub positions: Vec<[f32; 3]>,
    pub normals: Vec<[f32; 3]>,
    pub indices: Vec<u32>,
    /// Optional per-triangle `TissueKind` (`u8` `0..=24`, length == `indices.len() / 3`).
    pub tri_tissue_ids: Vec<u8>,
    /// Optional per-vertex packed `_AV_TISSUE` (`[tissue_id, ao, curvature, long_coord]`).
    pub vertex_tissue: Vec<[u8; 4]>,
    /// Optional snorm8 surface tangent and smoothed tendon fraction.
    pub flow: Vec<[i8; 4]>,
}

impl IndexedMesh {
    pub fn from_pos_nrm_idx(
        positions: Vec<[f32; 3]>,
        normals: Vec<[f32; 3]>,
        indices: Vec<u32>,
    ) -> Self {
        Self {
            positions,
            normals,
            indices,
            tri_tissue_ids: Vec::new(),
            vertex_tissue: Vec::new(),
            flow: Vec::new(),
        }
    }
}

/// Summary of pre-simplification surface analysis for one structure.
#[derive(Debug, Clone, Copy)]
pub struct MeshAnalysis {
    pub primary_tissue: TissueKind,
    pub fiber_axis: [f32; 3],
    pub distinct_tissues: usize,
}

/// One structure ready to be packed into a system `.glb` shard.
pub struct ShardMeshEntry<'a> {
    pub structure_id: u32,
    pub batch_index: u32,
    pub za_name: &'a str,
    pub mesh: &'a IndexedMesh,
}

/// Output bytes, verified summary statistics, and per-structure surface pin anchors
/// for one baked `.glb` shard.
pub struct BuiltShard {
    pub glb_bytes: Vec<u8>,
    pub meta: ShardMeta,
    pub degenerate_removed: u64,
    pub pin_anchors: HashMap<u32, Vec<PinAnchor>>,
}

/// Compute PCA principal axis, local 1-ring self-cavity AO, discrete mean curvature,
/// and normalized longitudinal fiber coordinate on the unsplit topology BEFORE material
/// seam splitting so seams never introduce artificial open-border AO/curvature artifacts.
pub fn analyze_and_populate_surface_attributes(mesh: &mut IndexedMesh) -> MeshAnalysis {
    let v_count = mesh.positions.len();
    let tri_count = mesh.indices.len() / 3;

    // 1. Primary tissue by triangle surface area (deterministic tie-break by smaller TissueKind).
    let mut area_by_tissue: BTreeMap<u8, f64> = BTreeMap::new();
    for t in 0..tri_count {
        let i0 = mesh.indices[t * 3] as usize;
        let i1 = mesh.indices[t * 3 + 1] as usize;
        let i2 = mesh.indices[t * 3 + 2] as usize;
        if i0 >= v_count || i1 >= v_count || i2 >= v_count {
            continue;
        }
        let tid = mesh.tri_tissue_ids.get(t).copied().unwrap_or(0);
        let area = triangle_area_f64(mesh.positions[i0], mesh.positions[i1], mesh.positions[i2]);
        *area_by_tissue.entry(tid).or_insert(0.0) += area;
    }

    let mut primary_id = 0u8;
    let mut best_area = -1.0f64;
    for (&tid, &area) in &area_by_tissue {
        if area > best_area {
            best_area = area;
            primary_id = tid;
        }
    }
    let distinct_tissues = area_by_tissue.len().max(1);

    // 2. PCA principal axis & longitudinal projection range.
    let (fiber_axis, min_proj, max_proj) = compute_pca_axis(&mesh.positions);
    let proj_span = (max_proj - min_proj).max(1e-5);

    // 3. 1-ring neighbor accumulation for discrete mean curvature & local self-cavity AO.
    let mut nb_sum = vec![[0.0f64; 3]; v_count];
    let mut nb_len_sum = vec![0.0f64; v_count];
    let mut nb_count = vec![0u32; v_count];

    for t in 0..tri_count {
        let a = mesh.indices[t * 3] as usize;
        let b = mesh.indices[t * 3 + 1] as usize;
        let c = mesh.indices[t * 3 + 2] as usize;
        if a >= v_count || b >= v_count || c >= v_count {
            continue;
        }
        let edges = [(a, b), (b, c), (c, a)];
        for (u, v) in edges {
            let pu = mesh.positions[u];
            let pv = mesh.positions[v];
            let dx = f64::from(pv[0] - pu[0]);
            let dy = f64::from(pv[1] - pu[1]);
            let dz = f64::from(pv[2] - pu[2]);
            let len = (dx * dx + dy * dy + dz * dz).sqrt();

            nb_sum[u][0] += f64::from(pv[0]);
            nb_sum[u][1] += f64::from(pv[1]);
            nb_sum[u][2] += f64::from(pv[2]);
            nb_len_sum[u] += len;
            nb_count[u] += 1;

            nb_sum[v][0] += f64::from(pu[0]);
            nb_sum[v][1] += f64::from(pu[1]);
            nb_sum[v][2] += f64::from(pu[2]);
            nb_len_sum[v] += len;
            nb_count[v] += 1;
        }
    }

    let mut v_tissue = vec![[primary_id, 255u8, 128u8, 128u8]; v_count];
    for v in 0..v_count {
        let p = mesh.positions[v];
        let n = mesh.normals.get(v).copied().unwrap_or([0.0, 1.0, 0.0]);
        let proj = p[0] * fiber_axis[0] + p[1] * fiber_axis[1] + p[2] * fiber_axis[2];
        let long_u8 = (((proj - min_proj) / proj_span).clamp(0.0, 1.0) * 255.0).round() as u8;

        let (ao_u8, curv_u8) = if nb_count[v] > 0 {
            let inv_c = 1.0 / f64::from(nb_count[v]);
            let avg_x = nb_sum[v][0] * inv_c;
            let avg_y = nb_sum[v][1] * inv_c;
            let avg_z = nb_sum[v][2] * inv_c;
            let avg_edge = (nb_len_sum[v] * inv_c).max(1e-4);

            // Positive signed_lap = convex ridge (vertex sits outside neighbors along +normal);
            // Negative signed_lap = concave groove/cavity (neighbors rise above vertex along +normal).
            let dx = f64::from(p[0]) - avg_x;
            let dy = f64::from(p[1]) - avg_y;
            let dz = f64::from(p[2]) - avg_z;
            let signed_lap =
                (dx * f64::from(n[0]) + dy * f64::from(n[1]) + dz * f64::from(n[2])) / avg_edge;

            let curv_norm = ((signed_lap * 1.8).tanh() * 0.5 + 0.5).clamp(0.0, 1.0);
            let curv = (curv_norm * 255.0).round() as u8;

            // Local cavity AO: flat/convex surfaces stay bright (~0.94..1.0), concave folds darken cleanly.
            let cavity = (-signed_lap).max(0.0);
            let ao_val = (1.0 - (cavity * 0.85).tanh() * 0.52).clamp(0.35, 1.0);
            let ao = (ao_val * 255.0).round() as u8;
            (ao, curv)
        } else {
            (255u8, 128u8)
        };

        v_tissue[v] = [primary_id, ao_u8, curv_u8, long_u8];
    }

    mesh.vertex_tissue = v_tissue;
    MeshAnalysis {
        primary_tissue: TissueKind::from_id(primary_id),
        fiber_axis,
        distinct_tissues,
    }
}

/// Bounding-box-aware Meshopt simplification preserving small/thin structures AND
/// multi-tissue material seams (splits into per-tissue buckets simplified with `LockBorder`
/// so muscle/tendon and bone/cartilage boundaries stay crisp with zero tissue bleed).
pub fn simplify_for_lod(mesh: &IndexedMesh, lod: LodLevel) -> IndexedMesh {
    reduce(mesh, lod, DEFAULT_LOD1_RATIO, false)
}

fn reduce(mesh: &IndexedMesh, lod: LodLevel, lod1_ratio: f32, lock_rims: bool) -> IndexedMesh {
    let raw_tris = mesh.indices.len() / 3;
    if raw_tris == 0 || mesh.positions.is_empty() {
        return mesh.clone();
    }

    let (min_tris_floor, ratio, abs_error_min, diag_error_frac) = match lod {
        LodLevel::Ultra | LodLevel::Macro => (1, 1.0, 0.0, 0.0),
        // High detail for desktop & Focus Drill-down
        LodLevel::Lod0 => (48usize, 0.45f32, 0.0012f32, 0.006f32),
        // Quest 3 stereo full-body budget (<= 800k visible tris across all systems)
        LodLevel::Lod1 => (24usize, lod1_ratio, 0.0030f32, 0.018f32),
    };

    if matches!(lod, LodLevel::Lod0 | LodLevel::Lod1)
        && let Some(reduced) = tubes::reduce(
            mesh,
            lod,
            ((raw_tris as f32 * ratio).round() as usize).max(min_tris_floor),
        )
    {
        return reduced;
    }

    // Keep reduction targets tied to the source rather than the denser work mesh.
    let refined = crate::subdivision::refine(mesh, lod);
    let mesh = refined.as_ref().unwrap_or(mesh);
    let ratio = ratio * raw_tris as f32 / (mesh.indices.len() / 3) as f32;
    let raw_tris = mesh.indices.len() / 3;
    let has_tri_tissues = mesh.tri_tissue_ids.len() == raw_tris;
    let mut buckets: BTreeMap<u8, Vec<u32>> = BTreeMap::new();
    if has_tri_tissues {
        for t in 0..raw_tris {
            let tid = mesh.tri_tissue_ids[t];
            let entry = buckets.entry(tid).or_default();
            entry.push(mesh.indices[t * 3]);
            entry.push(mesh.indices[t * 3 + 1]);
            entry.push(mesh.indices[t * 3 + 2]);
        }
    } else {
        let default_tid = mesh.vertex_tissue.first().map(|v| v[0]).unwrap_or(0);
        buckets.insert(default_tid, mesh.indices.clone());
    }

    let diag = mesh_bbox_diagonal(&mesh.positions);
    let max_error = abs_error_min.max(diag * diag_error_frac);
    let multi_tissue = buckets.len() > 1;
    let bucket_count = buckets.len().max(1);

    let mut merged_flow = Vec::new();
    let mut merged_positions: Vec<[f32; 3]> = Vec::new();
    let mut merged_normals: Vec<[f32; 3]> = Vec::new();
    let mut merged_tissue: Vec<[u8; 4]> = Vec::new();
    let mut merged_indices: Vec<u32> = Vec::new();
    let mut merged_tri_tissues: Vec<u8> = Vec::new();

    for (tid, bucket_indices) in buckets {
        let bucket_tris = bucket_indices.len() / 3;
        if bucket_tris == 0 {
            continue;
        }

        // Compact only vertices used by this tissue bucket so seams are cleanly split per tissue.
        let mut remap: HashMap<u32, u32> = HashMap::new();
        let mut sub_pos: Vec<[f32; 3]> = Vec::new();
        let mut sub_nrm: Vec<[f32; 3]> = Vec::new();
        let mut sub_tis: Vec<[u8; 4]> = Vec::new();
        let mut sub_idx: Vec<u32> = Vec::with_capacity(bucket_indices.len());

        for orig_vi in bucket_indices {
            let new_vi = *remap.entry(orig_vi).or_insert_with(|| {
                let id = sub_pos.len() as u32;
                let idx = orig_vi as usize;
                sub_pos.push(mesh.positions.get(idx).copied().unwrap_or([0.0; 3]));
                sub_nrm.push(mesh.normals.get(idx).copied().unwrap_or([0.0, 1.0, 0.0]));
                let mut vt = mesh
                    .vertex_tissue
                    .get(idx)
                    .copied()
                    .unwrap_or([tid, 255, 128, 128]);
                vt[0] = tid;
                sub_tis.push(vt);
                if let Some(&v) = mesh.flow.get(idx) {
                    merged_flow.push(v);
                }
                id
            });
            sub_idx.push(new_vi);
        }

        // Proportional floor per bucket so multi-tissue meshes don't multiply LOD1 triangle counts.
        let bucket_floor = if multi_tissue {
            (min_tris_floor / bucket_count).max(6).min(bucket_tris)
        } else {
            min_tris_floor.min(bucket_tris)
        };
        let target_tris = if bucket_tris <= bucket_floor {
            bucket_tris
        } else {
            ((bucket_tris as f32) * ratio)
                .round()
                .max(bucket_floor as f32)
                .min(bucket_tris as f32) as usize
        };

        let opts = if multi_tissue || lock_rims {
            SimplifyOptions::ErrorAbsolute | SimplifyOptions::LockBorder
        } else {
            SimplifyOptions::ErrorAbsolute
        };

        let simplified_idx = if target_tris < bucket_tris {
            let pos_bytes = positions_to_ne_bytes(&sub_pos);
            if let Ok(adapter) = VertexDataAdapter::new(&pos_bytes, 12, 0) {
                let s =
                    meshopt::simplify(&sub_idx, &adapter, target_tris * 3, max_error, opts, None);
                if s.len() >= 3 { s } else { sub_idx }
            } else {
                sub_idx
            }
        } else {
            sub_idx
        };

        let base_vertex = merged_positions.len() as u32;
        merged_positions.extend_from_slice(&sub_pos);
        merged_normals.extend_from_slice(&sub_nrm);
        merged_tissue.extend_from_slice(&sub_tis);
        let out_tris = simplified_idx.len() / 3;
        for vi in simplified_idx {
            merged_indices.push(base_vertex + vi);
        }
        merged_tri_tissues.extend(std::iter::repeat_n(tid, out_tris));
    }

    compact_and_optimize_mesh(
        merged_positions,
        merged_normals,
        merged_tissue,
        merged_flow,
        merged_indices,
        merged_tri_tissues,
    )
}

/// Build one `EXT_meshopt_compression` + `KHR_mesh_quantization` `.glb` shard
/// containing all structures belonging to one anatomical system at `lod`,
/// emitting `_AV_TISSUE`, filtering post-quantization degenerate triangles via `i64`
/// cross products, and computing exact surface `pin_anchors` on the final triangles.
pub fn build_system_shard_glb(
    file_name: &str,
    entries: &[ShardMeshEntry<'_>],
    lod: LodLevel,
) -> Result<BuiltShard> {
    build_with_ratio(file_name, entries, lod, |_| DEFAULT_LOD1_RATIO)
}

// Keep the full-detail target and the small-part floor identical for all catalogs.
pub(crate) fn build_fitted_lod1(
    file_name: &str,
    entries: &[ShardMeshEntry<'_>],
) -> Result<BuiltShard> {
    build_with_ratio(file_name, entries, LodLevel::Lod1, |name| {
        // The narrow anterior seam loses up to 11 mm of depth at 8.7%.
        // Keep the detail target for this one strip on the fitted body.
        if name == "Linea alba" { 0.45 } else { 0.087 }
    })
}

fn build_with_ratio(
    file_name: &str,
    entries: &[ShardMeshEntry<'_>],
    lod: LodLevel,
    lod1_ratio: impl Fn(&str) -> f32,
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
    let mut total_degenerate_removed: u64 = 0;
    let mut pin_anchors_map: HashMap<u32, Vec<PinAnchor>> = HashMap::with_capacity(entries.len());

    for entry in entries {
        // The guided vessels need their exact rims and bends even during focus transitions.
        let simp = if crate::registration::preserve(entry.za_name) {
            Cow::Borrowed(entry.mesh)
        } else {
            Cow::Owned(reduce(
                entry.mesh,
                lod,
                lod1_ratio(entry.za_name),
                crate::registration::rims::locked(entry.za_name),
            ))
        };
        let (final_mesh, degen_removed) = filter_post_quantization_degenerates(&simp, entry.mesh)
            .with_context(|| {
            format!(
                "All triangles collapsed after quantization for {} ({lod:?})",
                entry.za_name
            )
        })?;
        total_degenerate_removed += degen_removed;

        let v_count = final_mesh.positions.len();
        let i_count = final_mesh.indices.len();
        total_vertices = total_vertices.saturating_add(v_count as u32);
        total_triangles = total_triangles.saturating_add((i_count / 3) as u32);

        let mut q_positions: Vec<[i16; 4]> = Vec::with_capacity(v_count);
        let mut dequant_positions: Vec<[f32; 3]> = Vec::with_capacity(v_count);
        let mut q_min = [i16::MAX; 3];
        let mut q_max = [i16::MIN; 3];
        for p in &final_mesh.positions {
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
            dequant_positions.push([
                f32::from(qx) * QUANTIZATION_SCALE,
                f32::from(qy) * QUANTIZATION_SCALE,
                f32::from(qz) * QUANTIZATION_SCALE,
            ]);
        }
        if v_count == 0 {
            q_min = [0; 3];
            q_max = [0; 3];
        }

        let q_normals: Vec<[i8; 4]> = final_mesh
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

        let q_tissue: Vec<[u8; 4]> = if final_mesh.vertex_tissue.len() == v_count {
            final_mesh.vertex_tissue.clone()
        } else {
            vec![[0, 255, 128, 128]; v_count]
        };

        // Compute up to 3 exact surface pin anchors directly on the final dequantized triangles.
        let anchors =
            compute_surface_pin_anchors(&dequant_positions, &final_mesh.indices, &q_tissue);
        pin_anchors_map.insert(entry.structure_id, anchors);

        // Use vertex format version 0 (`0xa0`) for strict Khronos EXT_meshopt_compression
        // compatibility across all browser MeshoptDecoder WASM builds.
        let enc_pos = meshopt::encode_vertex_buffer_level(&q_positions, 2, Some(0))
            .context("meshopt encode quantized positions failed")?;
        let enc_nrm = meshopt::encode_vertex_buffer_level(&q_normals, 2, Some(0))
            .context("meshopt encode quantized normals failed")?;
        let enc_tis = meshopt::encode_vertex_buffer_level(&q_tissue, 2, Some(0))
            .context("meshopt encode _AV_TISSUE failed")?;
        let enc_idx = meshopt::encode_index_buffer(&final_mesh.indices, v_count)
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

        // 3) Packed _AV_TISSUE bufferView (`UNSIGNED_BYTE` normalized, VEC4, byteStride=4)
        let tis_comp_off = append_aligned4(&mut compressed_bin, &enc_tis);
        let tis_uncomp_len = v_count * 4;
        let tis_bv = buffer_views.len();
        buffer_views.push(json!({
            "buffer": 1,
            "byteOffset": fallback_byte_len,
            "byteLength": tis_uncomp_len,
            "byteStride": 4,
            "target": 34962,
            "extensions": {
                "EXT_meshopt_compression": {
                    "buffer": 0,
                    "byteOffset": tis_comp_off,
                    "byteLength": enc_tis.len(),
                    "byteStride": 4,
                    "count": v_count,
                    "mode": "ATTRIBUTES",
                    "filter": "NONE"
                }
            }
        }));
        fallback_byte_len = align4(fallback_byte_len + tis_uncomp_len);

        // 4) Triangle INDICES bufferView (`UNSIGNED_SHORT` or `UNSIGNED_INT`)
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
        let tis_acc = accessors.len();
        accessors.push(json!({
            "bufferView": tis_bv,
            "componentType": 5121,
            "normalized": true,
            "count": v_count,
            "type": "VEC4"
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
                    "NORMAL": nrm_acc,
                    "_AV_TISSUE": tis_acc
                },
                "indices": idx_acc,
                "mode": 4
            }]
        }));

        if !final_mesh.flow.is_empty() {
            anyhow::ensure!(
                final_mesh.flow.len() == v_count,
                "Mismatched flow vertex count"
            );
            let data = meshopt::encode_vertex_buffer_level(&final_mesh.flow, 2, Some(0))
                .context("meshopt encode _AV_FLOW failed")?;
            let off = append_aligned4(&mut compressed_bin, &data);
            // Same packed stride and fallback layout as the tissue stream.
            let mut view = buffer_views[tis_bv].clone();
            view["byteOffset"] = json!(fallback_byte_len);
            let ext = &mut view["extensions"]["EXT_meshopt_compression"];
            ext["byteOffset"] = json!(off);
            ext["byteLength"] = json!(data.len());
            fallback_byte_len += tis_uncomp_len;
            meshes_json[mesh_idx]["primitives"][0]["attributes"]["_AV_FLOW"] =
                json!(accessors.len());
            accessors.push(json!({"bufferView":buffer_views.len(),"componentType":5120,"normalized":true,"count":v_count,"type":"VEC4"}));
            buffer_views.push(view);
        }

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

    let mut root = json!({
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

    // Workspace feature unification can enable serde_json/preserve_order.
    root.sort_all_objects();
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
        degenerate_removed: total_degenerate_removed,
        pin_anchors: pin_anchors_map,
    })
}

/// Remove post-quantization zero-area / collinear triangles using overflow-safe `i64`
/// cross products, never silently wiping out a structure (falls back to raw mesh if needed).
fn filter_post_quantization_degenerates(
    simplified: &IndexedMesh,
    raw_fallback: &IndexedMesh,
) -> Option<(IndexedMesh, u64)> {
    let (filtered, removed) = filter_single_mesh_degenerates(simplified);
    if !filtered.indices.is_empty() {
        return Some((filtered, removed));
    }
    let (raw_filtered, raw_removed) = filter_single_mesh_degenerates(raw_fallback);
    if !raw_filtered.indices.is_empty() {
        return Some((raw_filtered, removed + raw_removed));
    }
    None
}

fn filter_single_mesh_degenerates(mesh: &IndexedMesh) -> (IndexedMesh, u64) {
    let v_count = mesh.positions.len();
    let tri_count = mesh.indices.len() / 3;
    let q_pos: Vec<[i64; 3]> = mesh
        .positions
        .iter()
        .map(|p| {
            [
                i64::from(quantize_pos(p[0])),
                i64::from(quantize_pos(p[1])),
                i64::from(quantize_pos(p[2])),
            ]
        })
        .collect();

    let mut clean_indices = Vec::with_capacity(mesh.indices.len());
    let mut clean_tri_tissues = Vec::with_capacity(tri_count);
    let mut removed = 0u64;

    for t in 0..tri_count {
        let i0 = mesh.indices[t * 3] as usize;
        let i1 = mesh.indices[t * 3 + 1] as usize;
        let i2 = mesh.indices[t * 3 + 2] as usize;
        if i0 >= v_count || i1 >= v_count || i2 >= v_count || i0 == i1 || i1 == i2 || i2 == i0 {
            removed += 1;
            continue;
        }
        let a = q_pos[i0];
        let b = q_pos[i1];
        let c = q_pos[i2];
        if a == b || b == c || c == a {
            removed += 1;
            continue;
        }
        let e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        let e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        let cx = e1[1] * e2[2] - e1[2] * e2[1];
        let cy = e1[2] * e2[0] - e1[0] * e2[2];
        let cz = e1[0] * e2[1] - e1[1] * e2[0];
        if cx == 0 && cy == 0 && cz == 0 {
            removed += 1;
            continue;
        }
        clean_indices.push(i0 as u32);
        clean_indices.push(i1 as u32);
        clean_indices.push(i2 as u32);
        if let Some(&tid) = mesh.tri_tissue_ids.get(t) {
            clean_tri_tissues.push(tid);
        }
    }

    if removed == 0 {
        return (mesh.clone(), 0);
    }

    let v_tis = if mesh.vertex_tissue.len() == v_count {
        mesh.vertex_tissue.clone()
    } else {
        vec![[0, 255, 128, 128]; v_count]
    };
    let compacted = compact_and_optimize_mesh(
        mesh.positions.clone(),
        mesh.normals.clone(),
        v_tis,
        mesh.flow.clone(),
        clean_indices,
        clean_tri_tissues,
    );
    (compacted, removed)
}

fn compact_and_optimize_mesh(
    positions: Vec<[f32; 3]>,
    normals: Vec<[f32; 3]>,
    vertex_tissue: Vec<[u8; 4]>,
    flow: Vec<[i8; 4]>,
    indices: Vec<u32>,
    tri_tissue_ids: Vec<u8>,
) -> IndexedMesh {
    if indices.is_empty() || positions.is_empty() {
        return IndexedMesh {
            positions: Vec::new(),
            normals: Vec::new(),
            indices: Vec::new(),
            tri_tissue_ids: Vec::new(),
            vertex_tissue: Vec::new(),
            flow: Vec::new(),
        };
    }

    let mut working_indices = meshopt::optimize_vertex_cache(&indices, positions.len());

    #[derive(Clone, Copy, Default)]
    struct PntVertex {
        pos: [f32; 3],
        nrm: [f32; 3],
        tis: [u8; 4],
        flow: [i8; 4],
    }

    let combined: Vec<PntVertex> = positions
        .iter()
        .enumerate()
        .map(|(i, &pos)| PntVertex {
            pos,
            nrm: normals.get(i).copied().unwrap_or([0.0, 1.0, 0.0]),
            flow: flow.get(i).copied().unwrap_or_default(),
            tis: vertex_tissue.get(i).copied().unwrap_or([0, 255, 128, 128]),
        })
        .collect();
    let compacted = meshopt::optimize_vertex_fetch(&mut working_indices, &combined);

    let mut out_pos = Vec::with_capacity(compacted.len());
    let mut out_nrm = Vec::with_capacity(compacted.len());
    let mut out_tis = Vec::with_capacity(compacted.len());
    let mut out_flow = Vec::new();
    for v in compacted {
        if !flow.is_empty() {
            out_flow.push(v.flow)
        }
        out_pos.push(v.pos);
        out_nrm.push(v.nrm);
        out_tis.push(v.tis);
    }

    IndexedMesh {
        positions: out_pos,
        normals: out_nrm,
        indices: working_indices,
        tri_tissue_ids,
        vertex_tissue: out_tis,
        flow: out_flow,
    }
}

/// Select up to 3 exact surface pin anchor candidates directly on final LOD triangles:
/// - candidate 0: best anterior-facing (`+Z`) outer surface triangle
/// - candidate 1: best posterior-facing (`-Z`) outer surface triangle
/// - candidate 2: best superior/lateral (`+Y` / `±X`) outer surface triangle
///
/// Every anchor lies at exact distance `0.00 mm` on its triangle centroid.
fn compute_surface_pin_anchors(
    positions: &[[f32; 3]],
    indices: &[u32],
    vertex_tissue: &[[u8; 4]],
) -> Vec<PinAnchor> {
    let tri_count = indices.len() / 3;
    if tri_count == 0 || positions.is_empty() {
        return Vec::new();
    }

    let dirs: [[f32; 3]; 3] = [
        [0.0, 0.15, 0.988],  // anterior (+Z)
        [0.0, 0.15, -0.988], // posterior (-Z)
        [0.55, 0.72, 0.42],  // oblique superior-lateral
    ];

    let mut best: [Option<(f64, PinAnchor)>; 3] = [None, None, None];
    let mut fallback_any: Option<(f64, PinAnchor)> = None;

    for t in 0..tri_count {
        let i0 = indices[t * 3] as usize;
        let i1 = indices[t * 3 + 1] as usize;
        let i2 = indices[t * 3 + 2] as usize;
        let p0 = positions[i0];
        let p1 = positions[i1];
        let p2 = positions[i2];

        let e1 = [
            f64::from(p1[0] - p0[0]),
            f64::from(p1[1] - p0[1]),
            f64::from(p1[2] - p0[2]),
        ];
        let e2 = [
            f64::from(p2[0] - p0[0]),
            f64::from(p2[1] - p0[1]),
            f64::from(p2[2] - p0[2]),
        ];
        let cx = e1[1] * e2[2] - e1[2] * e2[1];
        let cy = e1[2] * e2[0] - e1[0] * e2[2];
        let cz = e1[0] * e2[1] - e1[1] * e2[0];
        let mag = (cx * cx + cy * cy + cz * cz).sqrt();
        if mag < 1e-11 {
            continue;
        }
        let inv_mag = 1.0 / mag;
        let nrm = [
            (cx * inv_mag) as f32,
            (cy * inv_mag) as f32,
            (cz * inv_mag) as f32,
        ];
        let area = 0.5 * mag;
        let area_weight = area.sqrt().min(0.05);

        let centroid = [
            (p0[0] + p1[0] + p2[0]) / 3.0,
            (p0[1] + p1[1] + p2[1]) / 3.0,
            (p0[2] + p1[2] + p2[2]) / 3.0,
        ];
        let ao = (f64::from(vertex_tissue[i0][1])
            + f64::from(vertex_tissue[i1][1])
            + f64::from(vertex_tissue[i2][1]))
            / (3.0 * 255.0);

        let base_score = (0.35 + 0.65 * ao) * (0.002 + area_weight);
        if fallback_any.as_ref().is_none_or(|(s, _)| base_score > *s) {
            fallback_any = Some((
                base_score,
                PinAnchor {
                    position: round3(centroid),
                    normal: round3(nrm),
                    view_dir: round3(nrm),
                    clearance: area_weight as f32,
                    candidate_id: 0,
                },
            ));
        }

        for (cid, d) in dirs.iter().enumerate() {
            let facing = f64::from(nrm[0] * d[0] + nrm[1] * d[1] + nrm[2] * d[2]);
            if facing <= 0.15 {
                continue;
            }
            let score = facing * base_score;
            if best[cid].as_ref().is_none_or(|(s, _)| score > *s) {
                best[cid] = Some((
                    score,
                    PinAnchor {
                        position: round3(centroid),
                        normal: round3(nrm),
                        view_dir: round3(*d),
                        clearance: area_weight as f32,
                        candidate_id: cid as u8,
                    },
                ));
            }
        }
    }

    let mut out = Vec::with_capacity(3);
    for (_, cand) in best.into_iter().flatten() {
        out.push(cand);
    }
    if out.is_empty()
        && let Some((_, fb)) = fallback_any
    {
        out.push(fb);
    }
    out
}

fn round3(v: [f32; 3]) -> [f32; 3] {
    [
        (v[0] * 10000.0).round() / 10000.0,
        (v[1] * 10000.0).round() / 10000.0,
        (v[2] * 10000.0).round() / 10000.0,
    ]
}

fn compute_pca_axis(positions: &[[f32; 3]]) -> ([f32; 3], f32, f32) {
    if positions.is_empty() {
        return ([0.0, 1.0, 0.0], 0.0, 1.0);
    }
    let inv_n = 1.0 / (positions.len() as f64);
    let mut mean = [0.0f64; 3];
    for p in positions {
        mean[0] += f64::from(p[0]);
        mean[1] += f64::from(p[1]);
        mean[2] += f64::from(p[2]);
    }
    mean[0] *= inv_n;
    mean[1] *= inv_n;
    mean[2] *= inv_n;

    let mut cxx = 0.0f64;
    let mut cxy = 0.0f64;
    let mut cxz = 0.0f64;
    let mut cyy = 0.0f64;
    let mut cyz = 0.0f64;
    let mut czz = 0.0f64;
    for p in positions {
        let dx = f64::from(p[0]) - mean[0];
        let dy = f64::from(p[1]) - mean[1];
        let dz = f64::from(p[2]) - mean[2];
        cxx += dx * dx;
        cxy += dx * dy;
        cxz += dx * dz;
        cyy += dy * dy;
        cyz += dy * dz;
        czz += dz * dz;
    }

    // Power iteration for dominant eigenvector of symmetric 3x3 covariance matrix.
    let mut v = [0.27f64, 0.91f64, 0.31f64];
    for _ in 0..16 {
        let nx = cxx * v[0] + cxy * v[1] + cxz * v[2];
        let ny = cxy * v[0] + cyy * v[1] + cyz * v[2];
        let nz = cxz * v[0] + cyz * v[1] + czz * v[2];
        let norm = (nx * nx + ny * ny + nz * nz).sqrt();
        if norm < 1e-12 {
            v = [0.0, 1.0, 0.0];
            break;
        }
        v = [nx / norm, ny / norm, nz / norm];
    }

    // Deterministic sign orientation (prefer superior +Y, then +X, then +Z).
    if v[1] < -1e-4 || (v[1].abs() <= 1e-4 && (v[0] < -1e-4 || (v[0].abs() <= 1e-4 && v[2] < 0.0)))
    {
        v = [-v[0], -v[1], -v[2]];
    }
    let axis = [v[0] as f32, v[1] as f32, v[2] as f32];

    let mut min_p = f32::INFINITY;
    let mut max_p = f32::NEG_INFINITY;
    for p in positions {
        let d = p[0] * axis[0] + p[1] * axis[1] + p[2] * axis[2];
        min_p = min_p.min(d);
        max_p = max_p.max(d);
    }
    (round3(axis), min_p, max_p)
}

fn triangle_area_f64(a: [f32; 3], b: [f32; 3], c: [f32; 3]) -> f64 {
    let e1 = [
        f64::from(b[0] - a[0]),
        f64::from(b[1] - a[1]),
        f64::from(b[2] - a[2]),
    ];
    let e2 = [
        f64::from(c[0] - a[0]),
        f64::from(c[1] - a[1]),
        f64::from(c[2] - a[2]),
    ];
    let cx = e1[1] * e2[2] - e1[2] * e2[1];
    let cy = e1[2] * e2[0] - e1[0] * e2[2];
    let cz = e1[0] * e2[1] - e1[1] * e2[0];
    0.5 * (cx * cx + cy * cy + cz * cz).sqrt()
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
