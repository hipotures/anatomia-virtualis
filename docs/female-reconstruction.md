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
From fit.3 the two medial gastrocnemius meshes also receive a correction
of up to 26 mm laterally and 10 mm anteriorly on the posterior surface.
The lateral shift tapers towards the knee. Bounds and normals are recomputed.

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
muscles, most donor pelvic groups and sex-specific anatomy. Major organs use
HRA. The vascular and neural trees are partial and may have gaps near
the transitions. The donor's retained muscle attachment patches follow
their parent bones. Only the original source relationships are shown.
No nerve or attachment relationships are inferred for Denver muscles.

Revision `+za.10` also admits eight named vascular segments. The common
and external iliac arteries join the descending aorta to the femoral
arteries on each side. The external iliac veins stop at the existing HRA
common iliac veins. The brachiocephalic veins run from the subclavian
confluences to the superior vena cava. The baker registers the original
donor rings along measured guides and removes the overlapping portions of
the external iliac veins. Unverified internal iliac artery branches remain
in the omission report. These meshes meet as separate selectable parts.
Surface contact does not establish a continuous lumen or blood flow.
The baker matches the outside boundaries of six HRA outlets, retaining
their exact vertex positions. The femoral, iliac and internal jugular
continuations share donor rings. Each matched pair shares shading normals.
The two subclavian veins still enter from the side with independent rims.

At the neck, HRA retains both proximal left common carotid and subclavian
segments, regardless of TA2 availability. The donor continues from the
upper segment to the distal fork or axillary artery. On the right the
retained brachiocephalic segment determines both donor takeoffs. These
local corrections apply only to the fitted reconstruction.

The hindfoot and selected dorsal branches follow a lateral correction.
The shift fades earlier in soft tissue near the fixed malleoli, preserving
the courses of the saphenous veins. The sole and forefoot return to the
original placement. The medial
clavicles and the proximal femoral, genitofemoral and sciatic nerve runs
have side-specific corrections against the retained bones. These are
rest-pose adjustments and do not simulate movement.

The proximal sheet of each Z-Anatomy calcaneal tendon is registered to
the two distal calf contours in Denver. The heel attachment and muscle
bellies are unchanged by this step. This is a geometric approximation.
At the knee, Denver lacks separate distal sheets for vastus lateralis
and medialis. The Z-Anatomy material patches belong to other complete
muscle meshes and do not supply standalone replacements. The baker keeps
the HRA quadriceps tendon and Denver muscle surfaces intact. It reports
the four unsupported spans in `registration.unsupported_transition_gap_um`
as sampled vertex distances. Do not interpret these as tendon lengths.

## Rendering budget

Full reconstructions use an 8.7% baseline target for LOD1. The narrow
linea alba retains a 45% target to avoid openings at the medial edges
of the donor aponeuroses. Recognized bevel curves retain whole cross
sections along their length. Guided vessels retain their bends and
the baker locks selected HRA borders. Baking fails above
800,000 LOD1 triangles across the internal systems. The opaque contour is
a separate on-demand view. To check both decoded levels, run
`AV_BAKED_DIR=assets/fitted node scripts/verify_m7.mjs` after the full bake.
The triangle limit is independent of the physical Quest frame-time test.
See the [decoded geometry checks](geometry-fixes-2027-01-01.md) for the
comparison against `+za.7` and remaining gaps.

## Registration diagnostics

Full bakes include a deterministic `registration` object in `build_report.json`.
Diagnostics run in Rust before simplification, without browser overhead.

- `outside_samples` counts every eighth vertex of each imported Denver
  or Z-Anatomy structure that falls outside the HRA envelope. Two oblique
  ray parity tests use a third direction for disagreements. Holes, seams
  and points close to the skin can affect these counts.
- `bone_crossings` tests HRA skeletal surfaces, intervertebral discs and
  menisci against edges of every fourth triangle on imported parts.
  Hits within 0.15 mm of either endpoint are ignored. The discs and
  menisci remain in the audit when displayed on the joints layer. Some
  hits may be normal attachment contacts. A missing entry cannot prove
  clearance.
- `joint_vertex_gap_um` is the minimum distance between sampled vertices
  on nine pairs, using up to 1,024 and 4,096 vertices per side. These
  unsigned values in micrometres cannot measure penetration depth.
- `pair_height_delta_um` compares left and right bounding-box centers.
  `reversed_pairs` flags centers in unexpected horizontal order. Asymmetric
  paths can trigger this heuristic. The separate `laterality_mismatches`
  test uses the global X origin, which can differ from the local midline.

In revision `united-female/v1.10+fit.3+za.7`, 3,205 of 241,279 samples
fell outside the envelope across 168 structures. The previous fit.2+za.5
measured 4,863. The revised wrist, finger and calf stations reduced outside
samples on the proper palmar digital arteries from 446 to 349, palmar
digital veins from 362 to 201 and medial gastrocnemius from 251 to 48.
The candidate bone crossing pairs were unchanged. Review digital vessels,
forearm tissues and calf muscles in particular. The first pass had 13,590
outside samples out of 241,289. The wrist, fingers, forefoot, medial leg
and abdominal wall now use additional cross sections. The lumbar fit
widens and shifts the posterior wall around the fixed HRA vertebrae
and kidney capsules. M7 tests the anterior wall and omentum at 7,676 matched XY positions on
both levels. It checks four posterior bands
for gross protrusions at LOD0. The two lateral temporomandibular
ligaments with conflicting source sides are listed in `omitted`.

Revision `+za.7` had 1,191 candidate crossings on 370 structures. The nine sampled
distances range from 0.311 to 4.716 mm. Of 920 paired names, the vagus
nerve has a reversed center order. The global side test flags 23 labels.
These are review items. Clinical alignment and full vascular and neural
continuity have not been established.

## Local preview

For all three views, first bake the [two independent catalogs](study-tools.md#hra-united-female)
and run both fetch scripts above. Point `--fit-z` at the directory containing
the v4 `raw_scene_meta.json`, `raw_geometry.glb` and `translations.csv`.

```bash
cargo run --release -p av-bake -- --hra-female data/hra/3d-vh-f-united.glb \
  --fit-sources data/female-fit --fit-z assets/raw \
  --ta2-csv data/z-anatomy/TA2.csv --out-dir assets/fitted --publishable
node scripts/verify_fit.mjs
AV_BAKED_DIR=assets/fitted node scripts/verify_m7.mjs
AV_FITTED_DIR=assets/fitted cargo test --release -p av-bake --test fitted_geometry -- --ignored --nocapture
cargo run --release -p av-server -- --bind 127.0.0.1:18664 \
  --baked-dir assets/baked --female-dir assets/female --fitted-dir assets/fitted
```

Open [the reconstruction](http://127.0.0.1:18664/?atlas=fitted) or choose
**Systems → Female · reconstruction** before entering XR. The inspector
distinguishes HRA, registered Denver and donor anatomy. Each switch loads
a separate scene, API, quiz session namespace and preparation store.
The server advertises `fitted_available` when `--fitted-dir` or
`AV_FITTED_DIR` is set. The optional reconstruction is outside the default
OCI image. You can serve it from a separate read-only mount.

With all three catalogs running and Playwright installed, use
`AV_TEST_URL=http://127.0.0.1:18664 AV_FITTED_DIR=assets/fitted node scripts/verify_study_browser.mjs`.
