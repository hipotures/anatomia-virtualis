# Experimental female reconstruction

Keep a separate output directory for this educational composite. The HRA
reference remains independently usable. A fitted mesh represents an estimate.
Do not infer contact, tendon insertion or joint motion from its alignment.

## Pelvis and lower limbs

```bash
./scripts/fetch-female.sh
./scripts/fetch-female-fit.sh
cargo run --release -p av-bake -- --hra-female data/hra/3d-vh-f-united.glb \
  --fit-sources data/female-fit --ta2-csv data/z-anatomy/TA2.csv \
  --out-dir assets/fitted --publishable
node scripts/verify_fit.mjs
```

All additional inputs are pinned by SHA-256 in the baker. The four shared
ilium meshes must agree in bounding coordinates within 0.1 mm before adding
eight pubic and ischial components from [HuBMAP HRA 1.5](https://doi.org/10.48539/HBM352.BTSQ.586)
by Kristen Browne and Heidi Schlehlein. The existing HRA 1.10 rectus femoris
pair takes precedence over the same pair in the supplementary set.

The [University of Denver lower-extremity set](https://digitalcommons.du.edu/visiblehuman/1/)
by Andreassen et al. uses NLM Visible Human Female data. We use 74 of its 76
muscle components from the [Human Atlas adaptation by slorksmo](https://github.com/slorksmo/Human-Atlas/blob/831234cef6e6e75977f3cc9dc810ecd370e6a5c9/public/ATTRIBUTION.md).
Both supplements are [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
The adaptation reports **17.4–36.1 mm** disagreement in bone alignment across
groups. We undo its stage translation using eight matching HRA bone bounds.
A residual under 0.1 mm checks the coordinate conversion only. Retained
concept IDs, including spelling variants, identify the source meshes.

## Donor registration

Append `--fit-z assets/raw` to the fitted bake after the standard raw v4
extraction. The baker checks the donor rest pose before using the field in
`registration.rs`. Its stations were fitted to cross sections of these two
specific models. They interpolate centerlines, transverse and sagittal
scales and limb orientation in millimetres. They do not predict variation
across a population. Vertex positions, normals, bounding boxes and pin
anchors are recomputed offline.

The skull, ribs, upper limbs and feet use adapted Z-Anatomy geometry.
Vertebrae, sternum, pelvis, native leg bones and overlapping laryngeal
cartilage are retained from HRA. Donor names keep their source attribution
and share-alike terms. `omitted` lists unused donor objects and `excluded`
records license exclusions. The composite has a distinct source identity
derived from the pinned files, donor digests and registration revision.

Muscles, selected joints and limb, neck and head vessels, nerves, brain
structures and peripheral lymph nodes use the same deformation field as
the donor skeleton. The baker excludes duplicate TA2 concepts, ocular
muscles, donor pelvic groups and sex-specific anatomy. Major organs use
HRA. The vascular and neural trees are partial and may have gaps near
the transitions. The donor's retained muscle attachment patches follow
their parent bones. Only the original source relationships are shown.
No nerve or attachment relationships are inferred for Denver muscles.

## Rendering budget

Full reconstructions use an 8.7% target for LOD1, preserving the shared
small-part floor, material boundaries and LOD0 settings. Baking fails above
800,000 LOD1 triangles across the internal systems. The opaque contour is
a separate on-demand view. To check both decoded levels, run
`AV_BAKED_DIR=assets/fitted node scripts/verify_m7.mjs` after the full bake.
The triangle limit is independent of the physical Quest frame-time test.
