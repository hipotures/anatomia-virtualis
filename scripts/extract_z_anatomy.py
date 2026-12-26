#!/usr/bin/env python3
"""Minimal headless Blender extractor for Z-Anatomy (.blend -> raw_geometry.glb + raw_scene_meta.json).

Python is strictly limited to dumping raw geometry and Blender metadata out of
Startup.blend. All TA2 linking, license filtering, LOD simplification, Meshopt
compression, and explosion math live in Rust (`av-core` / `av-bake`).

Usage:
    blender --background path/to/Startup.blend --python scripts/extract_z_anatomy.py -- --out-dir ./assets/raw

Status: M0 bootstrap skeleton; verify against real Z-Anatomy Startup.blend and
installed Blender version (3.6 LTS vs 4.x) before finalizing export flags.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

SCHEMA_VERSION = 1


def parse_args() -> argparse.Namespace:
    argv = sys.argv
    if "--" in argv:
        argv = argv[argv.index("--") + 1 :]
    else:
        argv = []
    parser = argparse.ArgumentParser(description="Dump Z-Anatomy meshes and metadata from .blend")
    parser.add_argument("--out-dir", required=True, help="Output directory for raw_geometry.glb and raw_scene_meta.json")
    return parser.parse_args(argv)


def is_label_object(name: str) -> bool:
    lower = name.strip().lower()
    return lower.endswith(".j") or lower.endswith(".g")


def run_blender_extract(out_dir: Path) -> None:
    import bpy  # type: ignore
    from mathutils import Vector  # type: ignore

    out_dir.mkdir(parents=True, exist_ok=True)

    filtered = {"labels_jg": 0, "degenerate_markers": 0, "non_mesh": 0}
    objects_meta = []
    keep_objects = []

    for obj in list(bpy.data.objects):
        if obj.type != "MESH":
            filtered["non_mesh"] += 1
            continue
        if is_label_object(obj.name):
            filtered["labels_jg"] += 1
            continue
        poly_count = len(obj.data.polygons) if obj.data else 0
        if poly_count <= 1:
            filtered["degenerate_markers"] += 1
            continue

        # Record provenance before unparenting / glTF export name normalization.
        collections = [c.name for c in obj.users_collection]
        parent_name = obj.parent.name if obj.parent else None

        # Unparent while preserving world-space transform so runtime scene graph stays flat.
        world_matrix = obj.matrix_world.copy()
        obj.parent = None
        obj.matrix_world = world_matrix

        # Make shared mesh data single-user so bilateral (.l/.r) nodes stay distinct.
        if obj.data and obj.data.users > 1:
            obj.data = obj.data.copy()

        obj["za_name"] = obj.name
        obj["za_collections"] = collections

        world_corners = [obj.matrix_world @ Vector(corner) for corner in obj.bound_box]
        bbox_min = [min(v[i] for v in world_corners) for i in range(3)]
        bbox_max = [max(v[i] for v in world_corners) for i in range(3)]

        objects_meta.append(
            {
                "node_name": obj.name,
                "za_name": obj.name,
                "za_collections": collections,
                "parent_za_name": parent_name,
                "polygon_count": poly_count,
                "bbox_min": [round(x, 6) for x in bbox_min],
                "bbox_max": [round(x, 6) for x in bbox_max],
            }
        )
        keep_objects.append(obj)

    bpy.ops.object.select_all(action="DESELECT")
    for obj in keep_objects:
        obj.select_set(True)

    glb_path = out_dir / "raw_geometry.glb"
    bpy.ops.export_scene.gltf(
        filepath=str(glb_path),
        export_format="GLB",
        use_selection=True,
        export_extras=True,
        export_apply=True,
        export_yup=True,
        export_normals=True,
        export_texcoords=False,
        export_materials="PLACEHOLDER",
    )

    meta_payload = {
        "schema_version": SCHEMA_VERSION,
        "blender_version": bpy.app.version_string,
        "source_blend": os.path.basename(bpy.data.filepath) or "Startup.blend",
        "filtered_counts": filtered,
        "objects": objects_meta,
    }
    meta_path = out_dir / "raw_scene_meta.json"
    meta_path.write_text(json.dumps(meta_payload, indent=2), encoding="utf-8")


if __name__ == "__main__":
    args = parse_args()
    run_blender_extract(Path(args.out_dir))
