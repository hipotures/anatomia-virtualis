# Experimental study tools

In Lab and Theatrum, Spread temporarily clears the central furniture and dims the room. The lab monitor is hidden and recumbent models move to the centre. Carousel wraps around the selected system to keep the outer systems inside the room. Closing Spread restores the furniture, lighting and table placement. Studio and passthrough keep the open layout.

The standard atlas supports search, side comparison, measurements, a hidden-structure list and two clipping planes. The section worker draws closed outlines with an even-odd fill and marks open contours in amber. Fill colours approximate the dominant tissue. Measurements describe the displayed model and may change with manipulation. Neither the sections nor the measurements are suitable for clinical use.

Named preparations use browser local storage. Export a JSON copy to transfer a scene. Version 1 resolves structures by original Blender name and includes notes, camera, selected structures, visibility and dissection settings. Rejoin a split body and switch from freehand clipping to an anatomical plane before saving or exporting. Keep the matching dataset available.

Study mode provides hints. In exam mode, search and instructor commands are suppressed and only direct picks count for structure searches. The client restores the pre-quiz scene on exit. English and Polish descriptions and relationship tracing initially cover the rotator cuff and popliteus. Each card links its sources. Polish terminology and regional layer assignments are incomplete.

In Polish and all-language searches, selected single organ names also
match the genitive form used in part names. For example, `trzustka`
finds `Głowa trzustki`. Literal matches rank first. This small word
list in `av-core/src/search.rs` leaves the catalog and TA2 codes intact.

## Optional detail levels

First create the standard raw export as described in the [quick start](../README.md). Use a separate export to evaluate subdivision on selected source objects.

```bash
./scripts/extract-macro.sh assets/raw/macro
cargo run --release -p av-bake -- \
  --raw-meta assets/raw/raw_scene_meta.json --raw-glb assets/raw/raw_geometry.glb \
  --ta2-csv data/z-anatomy/TA2.csv --translations-csv assets/raw/translations.csv \
  --out-dir assets/experimental --publishable --retain-unmatched \
  --emit-ultra --macro-glb assets/raw/macro/raw_geometry.glb
cargo run --release -p av-server -- --baked-dir assets/experimental
```

Under Technical settings, Inspection applies immediately to the desktop atlas. Auto follows Geometry Detail and upgrades drill-down targets to High. Clicking a Geometry Detail button restores Auto. In XR, the inspection override applies only to drill-down systems so the rest of the atlas can adapt to frame time.

On the mobile layout in Auto with LOD1, select a visible part and zoom
within 0.78 m for half a second. Only the selected system switches to
High. Zoom out past 1.05 m or clear the selection to restore LOD1. The
viewer skips this boost in XR, data saver mode, cuts, quizzes, tours and
disassembled views. Manual inspection and drill-down take priority.

High uses LOD0. Ultra uses the unsimplified export where available. Macro adds subdivision to the objects listed in `macro_source.json` (33 selected structures in the pinned source, including the colon, lung lobes, corneas and tendon sheaths). Other systems use Ultra when available, falling back to High. Select an organ and zoom in to compare its triangle count below the menu. The atlas total includes hidden geometry. Subdivision smooths existing geometry without adding measured anatomical detail. Desktop ambient occlusion, tissue shading and room lighting are visual approximations.

## Local reference packs

Import a JSON file up to 64 MiB with version 1, nonempty source and license, an atlas identifier equal to manifest.provenance.source_sha256, a kind and 1–512 frames. Use only material authorized for local use.

- For `ct` or `mri`, each frame has an `image` data URL (base64 PNG or JPEG) and a `matrix` mapping a centred unit XY plane into the atlas in metres.
- For `joint` or `cardiac`, each frame has a `parts` object mapping original Blender names to body-space transforms.
- Use invertible affine matrices with 16 finite column-major entries. Each entry must have absolute value below 100.

The slider displays pre-registered frames. Registration, deformation modelling and additional licensed datasets are outside this importer. Close the reference to restore the previous transforms.

## Instructor sessions

Set `AV_INSTRUCTOR_TOKEN` on the server to a random secret of at least 24 visible ASCII characters without spaces. Enter the secret in the instructor panel over HTTPS. The client sends it as a bearer token. Without a valid server secret, command writes return HTTP 403. Instructor Reset clears active cuts, pins, selection, visibility overrides and dissection so new and existing viewers agree. Anyone with the room code can subscribe through `?session=MED1`. Keep private information out of rooms. Rooms are held in memory with a 30-minute expiry and replay the latest state on reconnect.

Split keeps both halves visible during hover. Detaching an organ or entering drill-down rejoins the body first. Return detached organs before starting another split.

Freehand culling includes a margin for hand motion between updates. Flip also reverses a frozen plane. Run `node scripts/verify_review.mjs` with the browser configuration below to check exact picking and clipping transitions. With `AV_INSTRUCTOR_TOKEN` set on the server and in the test environment, the script also uses an isolated SSE room to compare a live viewer after Reset with a second viewer joining later.

## Developer checks

Run `node scripts/verify_m9.mjs` for the deterministic checks. For the browser script use a running full atlas, set `AV_TEST_URL` and `AV_CHROME`, and install playwright-core or point `AV_PLAYWRIGHT` to its index.mjs. Run `node scripts/verify_browser.mjs`. Physical checks remain separate.

## Source attachments

Choose **Show attachments** in the selected muscle inspector or **Attachments**
in XR. Amber indicates origin and turquoise indicates insertion. The temporary
comparison keeps the muscle and linked bones. Through-colour overlays follow
the bone even when detached. Close the view or change selection to remove
them. The overlay is hidden during split and exterior views.

The optional manifest `study` map is keyed by structure ID and omitted from
the startup API response. `GET /api/v1/structures/{id}` returns just the
selected entry. Attachment indices reference XYZ triples in 0.1 mm units.
Only licensed patches with a resolved parent bone and muscle are included.

**Trace nerves** uses the source mesh's nerve collections. The baker matches
a named nervous structure on the same side and stores its ID under
`study.nerves`. These groups can include upstream trunks as well as direct
branches. The `action` field records the source material's functional group.
The gold nerve overlay follows the current LOD in desktop, phone and XR views.

**Cutaneous nerves** in Anatomical systems and the XR navigation panel
controls the fine yellow branches that can appear suspended when the
surrounding tissue is absent. It starts on. Switching it off filters
nerve tissue with the standalone word `cutaneous` in the original
Z-Anatomy label. This covers 34 structures in each full donor and fitted
catalog. The switch is absent on the HRA-only view. Selecting a branch
from search or locking it overrides this filter. The quiz temporarily
shows the branches. Saved preparations preserve the switch, and older
preparations show the branches by default.

## Landmarks

Use the **Landmarks** menu in the inspector to show one point on a selected
structure. In XR step through the labels using Previous and Landmark.
The pointer is visible through the structure. Rotate the model to inspect
the point from another angle. Clear it by returning to the first option.

The optional raw v4 `leaders` array retains the label, line, parent name,
text origin and evaluated vertex positions after Blender hook modifiers. The Rust baker projects the endpoint
farthest from the text origin onto the parent mesh within 6 mm. It omits
unresolved owners and duplicate captions. Positions refer to the source
mesh and may differ slightly on reduced levels. No landmark is a quiz target.

**Wikipedia** opens an external article only on an explicit click. The link
shows the actual article title and language because some entries refer to a
larger group. The raw v4 optional text map is local to the extractor and baker.
Only an allowlisted Wikipedia URL from the matching source text is included
in the detail response. No embedded prose is served or sent for translation.

## HRA United Female

The optional second catalog uses Kristen Browne and Heidi Schlehlein's
[3D Reference Organ Set for Female v1.10](https://doi.org/10.48539/HBM637.DWBM.744)
from the HuBMAP Human Reference Atlas, based on the NLM Visible Human Dataset,
licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
The model is an independent internal reference with partial coverage of
skeletal and muscular anatomy. It is not registered to Z-Anatomy.

```bash
./scripts/fetch-female.sh
cargo run --release -p av-bake -- --hra-female data/hra/3d-vh-f-united.glb \
  --ta2-csv data/z-anatomy/TA2.csv --out-dir assets/female --publishable
cargo run --release -p av-server -- --baked-dir assets/baked --female-dir assets/female
```

Choose **Female · HRA** in Systems before entering XR or open `/?atlas=female`.
Switching reloads the scene. The catalogs have separate URLs, sessions, quizzes,
IDs and preparation stores. The Z-Anatomy tour is unavailable in the HRA catalog.
**Skin view** loads the HRA surface on demand as a teal contour mannequin
with an opaque suit. Channel 9 identifies this exterior. It shares the
internal coordinate system and stays outside search and quizzes.
No female assets are fetched by the default client.
See [the reconstruction guide](female-reconstruction.md) for the optional composite catalog and its alignment checks.

The importer checks the exact GLB digest before applying HRA attribution.
It preserves each original glTF node name in `za_name`, applies node
transforms, raises the set by 0.8 m, welds coincident positions within each
part and uses the existing tissue, Meshopt, LOD and anchor pipelines.
The source hierarchy and labels guide illustrative tissue assignments.
The optic chiasm uses the inner brain palette and the two dura meshes
use a fibrous membrane material within the nervous system. The colon
appendage uses fat. Optic discs follow the ocular palette. Intervertebral
disks and menisci use cartilage. The importer distinguishes quadriceps
tendons from muscle and pulmonary vessels from the systemic palette.
Named overrides keep the aortic arch, coeliac trunk, pulmonary trunk
and coronary sinus consistent with their adjoining vessel classes.
In realistic cuts the viewer recognizes 17 solid
pancreatic, thymic and hepatic parts, 20 lung segments and 16 bowel parts
by their exact HRA name patterns. Independent ducts, bronchi and
impressions are excluded from solid fills. These are shading effects.
The paired interlobar mammary fat meshes are on layer 6. Lower the layer
slider to 5 to expose the lobes and ducts. The report lists the placenta, mouth,
abdominal adipose samples and separate Allen and Yao specimens in `omitted`.
Unmatched structures
remain visible with a null TA2 code. The pinned HRA importer normalizes
selected source synonyms before TA2 lookup. The separate display glossary
in `crates/av-bake/data/hra_pl.tsv` supplies Polish labels when only English
or Latin is available. It preserves the reference numbering, including L6.
These translations are editorial and do not assign terminology codes.
This includes labels such as the pancreatic head, renal papillae and
duodenal segments for which the TA2 fallback had displayed Latin.
Four ambiguous `perichondular` labels retain their source spelling. Check
`laterality_mismatches` before teaching side-specific anatomy. Source names
and positions are retained even where they disagree. The importer reads
whole side tokens even before a specimen suffix such as `_L_a` or `_R_inf`.
For `VH_F_pulmonary_vein_L_inf` and `VH_F_pulmonary_vein_R_inf`, the pinned
GLB has the opposite side in `extras.label`. The importer uses the node
token and checks the match against the side-specific TA2 entries. Both
meshes lie fully on the side indicated by the node. The catalog test
checks those bounds. The inspector flags source node conflicts with
position, including the two round ligaments of the uterus. Desktop and
mobile search show the side of paired structures. A warning marks the
source side as uncertain when the entire bounding box lies opposite it.
Across catalogs, the quiz skips flagged targets and distractors, even
when filling choices from another system. Search and dissection retain them.

Both female catalogs also flag three disputed HRA identities. The nodes
`VH_F_left_marginal_branch`, `VH_F_inferior_mesenteric_vein` and
`VH_F_superior_rectal_vein` have no assigned TA2 code. Their optional
`identity_conflict` object preserves `label`, `ontology_id` and `source_organ`
from the source. The UI shows an unverified label and the original metadata.
These records stay available for inspection and are excluded from both quiz
modes, including fallback answers. Rebuild existing catalogs to populate
the field.
