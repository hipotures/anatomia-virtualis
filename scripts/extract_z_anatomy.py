#!/usr/bin/env python3
"""Minimal headless Blender extractor for Z-Anatomy (.blend -> raw_geometry.glb + raw_scene_meta.json).

Python is strictly limited to dumping raw world-space geometry, object metadata,
and embedded text tables out of Startup.blend using low-memory `libraries.load`.
All TA2 linking, license filtering, LOD simplification, Meshopt compression, and
explosion math live in Rust (`av-core` / `av-bake`).

Usage:
    blender --background --factory-startup --threads 1 --python scripts/extract_z_anatomy.py -- \
      --blend data/z-anatomy/unpacked/Z-Anatomy/Startup.blend --out-dir ./assets/raw
"""

from __future__ import annotations

import argparse
import json
import os
import resource
import struct
import sys
from pathlib import Path

SCHEMA_VERSION = 4
UNASSIGNED_MATERIAL_SLOT = 65535

PRIMARY_SYSTEM_COLLECTIONS = (
    "1: Skeletal system",
    "3: Joints",
    "4: Muscular system",
    "5: Cardiovascular system",
    "6: Lymphoid organs",
    "7: Nervous system & Sense organs",
    "8: Visceral systems",
)

SURFACE_INPUTS = (
    "2: Muscular insertions",
    "9: Regions of human body",
)
AUXILIARY_COLLECTIONS = ("Reference lines, reference planes, movements",)


def parse_args() -> argparse.Namespace:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description="Dump Z-Anatomy meshes and metadata from .blend")
    parser.add_argument("--blend", required=True, help="Path to Z-Anatomy Startup.blend")
    parser.add_argument("--out-dir", required=True, help="Output directory for raw dump")
    parser.add_argument("--subsurf-object", action="append", default=[],
                        help="Evaluate one existing subdivision level on this exact object for a separate macro dump")
    return parser.parse_args(argv)


def is_label_object(name: str) -> bool:
    lower = name.strip().lower()
    return lower.endswith(".j") or lower.endswith(".g")


def compute_world_matrix(obj, cache):
    """Compute world matrix walking parent chain without activating full scene depsgraph."""
    if obj.name in cache:
        return cache[obj.name]
    if obj.parent is None:
        mat = obj.matrix_basis.copy()
    else:
        pmat = compute_world_matrix(obj.parent, cache)
        mat = pmat @ obj.matrix_parent_inverse @ obj.matrix_basis
    cache[obj.name] = mat
    return mat


def pad4(buf: bytearray, pad_byte: bytes = b"\x00") -> None:
    rem = len(buf) % 4
    if rem:
        buf.extend(pad_byte * (4 - rem))


def write_glb(out_path: Path, gltf_root: dict, bin_blob: bytearray) -> None:
    json_bytes = bytearray(json.dumps(gltf_root, separators=(",", ":")).encode("utf-8"))
    pad4(json_bytes, b" ")
    pad4(bin_blob, b"\x00")
    total_len = 12 + 8 + len(json_bytes) + 8 + len(bin_blob)
    with out_path.open("wb") as f:
        f.write(struct.pack("<4sII", b"glTF", 2, total_len))
        f.write(struct.pack("<I4s", len(json_bytes), b"JSON"))
        f.write(json_bytes)
        f.write(struct.pack("<I4s", len(bin_blob), b"BIN\x00"))
        f.write(bin_blob)


def run_extract(blend_path: Path, out_dir: Path, subsurf_objects: set[str]) -> None:
    import bpy  # type: ignore
    from mathutils import Matrix  # type: ignore

    out_dir.mkdir(parents=True, exist_ok=True)
    # Load objects, collections, materials, and Translations table without evaluating SUBSURF modifiers.
    with bpy.data.libraries.load(str(blend_path), link=False) as (df, dt):
        dt.objects = list(df.objects)
        dt.collections = list(df.collections)
        dt.materials = list(df.materials)
        dt.texts = list(df.texts)

    if "Translations" in bpy.data.texts:
        (out_dir / "translations.csv").write_text(
            bpy.data.texts["Translations"].as_string(), encoding="utf-8"
        )

    # Map every object name to all collections containing it.
    obj_collections: dict[str, list[str]] = {}
    for col in bpy.data.collections:
        for ob in col.objects:
            obj_collections.setdefault(ob.name, []).append(col.name)

    # Convert Blender Z-up right-handed to glTF Y-up right-handed: (x, y, z) -> (x, z, -y)
    zup_to_yup = Matrix(
        (
            (1.0, 0.0, 0.0, 0.0),
            (0.0, 0.0, 1.0, 0.0),
            (0.0, -1.0, 0.0, 0.0),
            (0.0, 0.0, 0.0, 1.0),
        )
    )

    world_cache: dict[str, Matrix] = {}
    # Dump the source leader vertices and parent text origins in atlas space.
    # Endpoint selection and surface validation belong to av-bake.
    leaders = []
    lines = [obj for obj in bpy.data.objects if obj.type == "MESH" and obj.name.endswith((".i", ".j"))]
    for line in lines:
        bpy.context.scene.collection.objects.link(line)
    graph = bpy.context.evaluated_depsgraph_get()
    for line in sorted(lines, key=lambda ob: ob.name):
        label = line.parent
        if not label or label.type != "FONT" or not label.parent:
            continue
        evaluated = line.evaluated_get(graph)
        matrix = zup_to_yup @ evaluated.matrix_world
        caption = zup_to_yup @ label.evaluated_get(graph).matrix_world
        leaders.append({
            "line": line.name, "label": label.name, "owner": label.parent.name,
            "origin": list(caption.translation),
            "points": [list(matrix @ vertex.co) for vertex in evaluated.data.vertices],
        })
    for line in lines:
        bpy.context.scene.collection.objects.unlink(line)
    filtered = {"labels_jg": 0, "degenerate_markers": 0, "non_mesh": 0, "auxiliary_overlays": 0}
    objects_meta: list[dict] = []

    bin_blob = bytearray()
    buffer_views: list[dict] = []
    accessors: list[dict] = []
    meshes_json: list[dict] = []
    nodes_json: list[dict] = []

    scene = bpy.context.scene
    temp_col = bpy.data.collections.new("_av_extract_tmp")
    scene.collection.children.link(temp_col)

    def extract_mesh_data(obj, world_mat: Matrix, base_mesh: bool):
        """Return evaluated (positions_f32, normals_f32, indices_u32) in glTF Y-up space."""
        # Strip SUBSURF modifiers to avoid exponential poly/RAM blowup.
        for mod in list(obj.modifiers):
            if mod.type == "SUBSURF":
                if obj.name in subsurf_objects:
                    mod.levels = 1
                    mod.show_viewport = True
                else:
                    obj.modifiers.remove(mod)

        needs_eval = not base_mesh and (obj.type == "CURVE" or len(obj.modifiers) > 0)
        if obj.type == "CURVE" and obj.data:
            obj.data.resolution_u = min(obj.data.resolution_u, 6)
            obj.data.bevel_resolution = min(obj.data.bevel_resolution, 2)

        temp_mesh = None
        if needs_eval:
            orig_parent = obj.parent
            orig_basis = obj.matrix_basis.copy()
            obj.parent = None
            obj.matrix_world = world_mat
            temp_col.objects.link(obj)
            # In Blender 3.6 the six ethmoid Boolean cutters refer to index 0
            # with no slots. Expose that empty slot during evaluation so the
            # modifier copies a defined index. Never assign a material here.
            empty_slots = []
            try:
                if obj.name == "Ethmoid bone":
                    for mod in obj.modifiers:
                        if mod.type != "BOOLEAN" or mod.material_mode != "INDEX" or not mod.object:
                            continue
                        operand = mod.object.data
                        if not operand.materials:
                            operand.materials.append(None)
                            empty_slots.append(operand)
                depsgraph = bpy.context.evaluated_depsgraph_get()
                eval_obj = obj.evaluated_get(depsgraph)
                temp_mesh = bpy.data.meshes.new_from_object(eval_obj)
            finally:
                for operand in empty_slots:
                    operand.materials.clear()
            temp_col.objects.unlink(obj)
            obj.parent = orig_parent
            obj.matrix_basis = orig_basis
            mesh = temp_mesh
            xform = zup_to_yup @ world_mat
        else:
            mesh = obj.data.copy()
            temp_mesh = mesh
            xform = zup_to_yup @ world_mat

        try:
            mesh.transform(xform)
            mesh.calc_normals()
            mesh.calc_loop_triangles()
            if len(mesh.loop_triangles) == 0:
                return None

            v_count = len(mesh.vertices)
            pos_flat = [0.0] * (v_count * 3)
            mesh.vertices.foreach_get("co", pos_flat)
            nrm_flat = [0.0] * (v_count * 3)
            mesh.vertices.foreach_get("normal", nrm_flat)

            tri_count = len(mesh.loop_triangles)
            idx_flat = [0] * (tri_count * 3)
            mesh.loop_triangles.foreach_get("vertices", idx_flat)

            # Dump raw per-object material slot names & per-triangle material indices (raw v2).
            # Zero classification or vertex splitting in Python; av-bake handles all tissue logic in Rust.
            slot_names = [(m.name if m is not None else "") for m in mesh.materials]
            raw_tri_mats = [0] * tri_count
            if len(slot_names) > 0:
                faces = [0] * len(mesh.polygons)
                mesh.polygons.foreach_get("material_index", faces)
                mesh.loop_triangles.foreach_get("polygon_index", raw_tri_mats)
                raw_tri_mats = [faces[i] for i in raw_tri_mats]
                slot_len = len(slot_names)
                tri_mats = [
                    m if (0 <= m < slot_len and slot_names[m] != "") else UNASSIGNED_MATERIAL_SLOT
                    for m in raw_tri_mats
                ]
            else:
                tri_mats = [UNASSIGNED_MATERIAL_SLOT] * tri_count

            return v_count, pos_flat, nrm_flat, idx_flat, slot_names, tri_mats
        finally:
            if temp_mesh is not None:
                bpy.data.meshes.remove(temp_mesh, do_unlink=True)

    for obj in sorted(bpy.data.objects, key=lambda o: o.name):
        if obj.type not in ("MESH", "CURVE"):
            filtered["non_mesh"] += 1
            continue
        if is_label_object(obj.name):
            filtered["labels_jg"] += 1
            continue

        cols = sorted(set(obj_collections.get(obj.name, [])))
        root_sys = next((c for c in PRIMARY_SYSTEM_COLLECTIONS if c in cols), None)
        if root_sys is None and obj.type == "MESH":
            root_sys = next((c for c in SURFACE_INPUTS if c in cols), None)
        if root_sys is None:
            if any(c in AUXILIARY_COLLECTIONS for c in cols):
                filtered["auxiliary_overlays"] += 1
            else:
                filtered["non_mesh"] += 1
            continue

        # A quad, edge chain or empty generator can become a real anatomical
        # surface. Keep rejecting ordinary label leaders before evaluation.
        if obj.type == "MESH" and (not obj.data or (
            len(obj.data.polygons) <= 1
            and not any(m.type in {"SOLIDIFY", "SKIN", "NODES"} for m in obj.modifiers)
        )):
            filtered["degenerate_markers"] += 1
            continue
        if obj.type == "CURVE" and (
            not obj.data
            or (
                obj.data.bevel_depth <= 0.0
                and obj.data.bevel_object is None
                and obj.data.extrude <= 0.0
            )
        ):
            filtered["degenerate_markers"] += 1
            continue

        world_mat = compute_world_matrix(obj, world_cache)
        extracted = extract_mesh_data(obj, world_mat, root_sys in SURFACE_INPUTS)
        if extracted is None:
            filtered["degenerate_markers"] += 1
            continue

        v_count, pos_flat, nrm_flat, idx_flat, slot_names, tri_mats = extracted
        xs = pos_flat[0::3]
        ys = pos_flat[1::3]
        zs = pos_flat[2::3]
        bbox_min = [float(min(xs)), float(min(ys)), float(min(zs))]
        bbox_max = [float(max(xs)), float(max(ys)), float(max(zs))]

        pad4(bin_blob)
        pos_off = len(bin_blob)
        bin_blob.extend(struct.pack(f"<{len(pos_flat)}f", *pos_flat))
        pos_len = len(bin_blob) - pos_off

        nrm_off = len(bin_blob)
        bin_blob.extend(struct.pack(f"<{len(nrm_flat)}f", *nrm_flat))
        nrm_len = len(bin_blob) - nrm_off

        idx_off = len(bin_blob)
        if v_count <= 65535:
            bin_blob.extend(struct.pack(f"<{len(idx_flat)}H", *idx_flat))
            idx_comp = 5123  # UNSIGNED_SHORT
        else:
            bin_blob.extend(struct.pack(f"<{len(idx_flat)}I", *idx_flat))
            idx_comp = 5125  # UNSIGNED_INT
        idx_len = len(bin_blob) - idx_off
        pad4(bin_blob)

        tri_mat_off = len(bin_blob)
        bin_blob.extend(struct.pack(f"<{len(tri_mats)}H", *tri_mats))
        tri_mat_len = len(bin_blob) - tri_mat_off
        pad4(bin_blob)

        pos_bv = len(buffer_views)
        buffer_views.append({"buffer": 0, "byteOffset": pos_off, "byteLength": pos_len, "target": 34962})
        nrm_bv = len(buffer_views)
        buffer_views.append({"buffer": 0, "byteOffset": nrm_off, "byteLength": nrm_len, "target": 34962})
        idx_bv = len(buffer_views)
        buffer_views.append({"buffer": 0, "byteOffset": idx_off, "byteLength": idx_len, "target": 34963})
        tri_mat_bv = len(buffer_views)
        buffer_views.append({"buffer": 0, "byteOffset": tri_mat_off, "byteLength": tri_mat_len})

        pos_acc = len(accessors)
        accessors.append(
            {
                "bufferView": pos_bv,
                "componentType": 5126,
                "count": v_count,
                "type": "VEC3",
                "min": bbox_min,
                "max": bbox_max,
            }
        )
        nrm_acc = len(accessors)
        accessors.append({"bufferView": nrm_bv, "componentType": 5126, "count": v_count, "type": "VEC3"})
        idx_acc = len(accessors)
        accessors.append(
            {"bufferView": idx_bv, "componentType": idx_comp, "count": len(idx_flat), "type": "SCALAR"}
        )

        mesh_idx = len(meshes_json)
        meshes_json.append(
            {
                "name": obj.name,
                "primitives": [
                    {
                        "attributes": {"POSITION": pos_acc, "NORMAL": nrm_acc},
                        "indices": idx_acc,
                        "extras": {
                            "av_tri_material_view": tri_mat_bv,
                            "av_tri_material_count": len(tri_mats),
                            "av_material_slots": slot_names,
                        },
                    }
                ],
            }
        )
        za_data_name = obj.data.name if obj.data else obj.name
        node_idx = len(nodes_json)
        nodes_json.append(
            {
                "name": obj.name,
                "mesh": mesh_idx,
                "extras": {
                    "za_name": obj.name,
                    "av_reflected": world_mat.to_3x3().determinant() < 0,
                    "za_data_name": za_data_name,
                    "za_collections": cols,
                    "root_system_collection": root_sys,
                },
            }
        )

        used_slot_count = len({m for m in tri_mats if m != UNASSIGNED_MATERIAL_SLOT})
        objects_meta.append(
            {
                "node_name": obj.name,
                "za_name": obj.name,
                "za_data_name": za_data_name,
                "za_collections": cols,
                "root_system_collection": root_sys,
                "parent_za_name": obj.parent.name if obj.parent else None,
                "object_type": obj.type,
                "polygon_count": len(idx_flat) // 3,
                "material_slots": slot_names,
                "used_material_slots": used_slot_count,
                "bbox_min": [round(x, 6) for x in bbox_min],
                "bbox_max": [round(x, 6) for x in bbox_max],
            }
        )

    gltf_root = {
        "asset": {"version": "2.0", "generator": "anatomia-virtualis extract_z_anatomy.py"},
        "scene": 0,
        "scenes": [{"nodes": list(range(len(nodes_json)))}],
        "nodes": nodes_json,
        "meshes": meshes_json,
        "accessors": accessors,
        "bufferViews": buffer_views,
        "buffers": [{"byteLength": len(bin_blob)}],
    }
    write_glb(out_dir / "raw_geometry.glb", gltf_root, bin_blob)

    meta_payload = {
        "leaders": leaders,
        "texts": {t.name: t.as_string() for t in bpy.data.texts if t.name != "Translations"},
        "schema_version": SCHEMA_VERSION,
        "blender_version": bpy.app.version_string,
        "source_blend": blend_path.name,
        "filtered_counts": filtered,
        "objects": objects_meta,
    }
    (out_dir / "raw_scene_meta.json").write_text(json.dumps(meta_payload, indent=2), encoding="utf-8")

    rss_mb = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024.0
    total_tris = sum(o["polygon_count"] for o in objects_meta)
    print(
        f"EXTRACTED objects={len(objects_meta)} total_tris={total_tris} "
        f"glb_mb={len(bin_blob)/1048576:.1f} filtered={filtered} max_rss_mb={rss_mb:.1f}"
    )


if __name__ == "__main__":
    args = parse_args()
    run_extract(Path(args.blend), Path(args.out_dir), set(args.subsurf_object))
