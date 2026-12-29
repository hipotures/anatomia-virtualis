# Atlas surface detail

Regenerate the raw dump and bake using the README commands. The Blender extractor
writes raw v4 with unmodified base meshes for collections 2 and 9 in addition to
the seven anatomical systems. Node parity remains mandatory from v3 onward.
Older raw dumps remain usable without those extra inputs.

In the pinned source the six Boolean cutters for the ethmoid refer to material
index zero without slots. Blender 3.6.23 can evaluate these with out-of-range
indices. The extractor temporarily exposes an empty first slot on these
operands for index-based Boolean evaluation. It restores the original slots
after the mesh dump and never saves the source file.

The baker applies the same license filter to all inputs. The ordered
`build_report.json.surface_inputs` map records original object names, collection,
license, available TA2 code and linked muscles. Empty lists preserve unmatched
patches. Only explicit side matches and named parts or heads of a shared muscle
are linked. Attachments never enter the catalog, search, pins or quizzes.
These derived assets retain Z-Anatomy licensing separately from the CC0 code.

## Fiber direction

An optional Meshopt-compressed `_AV_FLOW` signed normalized byte VEC4 carries
the surface tangent (XYZ) and a smoothed tendon fraction (W). On muscle and
tendon meshes the baker relaxes a scalar field between the nearest points on
paired patches, computes area-weighted triangle gradients, smooths them and
projects onto the local tangent plane before splitting material seams. Without
a pair the field starts from the longitudinal PCA coordinate. This is a visual
approximation, unsuitable for inferring individual fascicles or force vectors.

## Fiber shading

The realistic palette follows the interpolated local direction in a repeating
procedural volume. Three filtered samples on coarse pointers or compact screens
and nine on desktop drive both pigment and a transverse normal perturbation.
The same continuous tendon fraction drives color, grain and roughness on
both sides of a muscle attachment. The grain modulates the transition only
where both tissues contribute. Original triangle labels remain available in
the educational palette and for inspection.
The effect fades with pixel footprint and is disabled in immersive rendering
and reduced shader quality. The existing longitudinal fibers switch disables
it. A shared normalized four-byte attribute replaces the old twelve-byte axis
and per-batch axis texture. Legacy shards use the manifest axis.

## Ray occlusion

The Rust baker traces twelve deterministic cosine-weighted rays per source
vertex in a per-structure bounding volume hierarchy. Hits within 24 mm reduce
the existing cavity term with distance falloff and a single one-ring blur.
The bias is 0.15 mm. This models self-shadowing and deliberately omits contact
between independently removable structures. The existing AO control and vertex
channel work on phones and in both eyes without a depth pass.

## Adaptive subdivision

LOD0 and LOD1 refine coarse, curved interior edges before simplification using
a cubic point-normal midpoint, shared across both adjacent triangles, with a
displacement limited by both face altitudes and 1.2 mm. Meshopt targets remain
relative to the input triangle count. Flat, sharp, open and non-manifold edges
stay intact. Ultra and selective macro keep their original topology.

## Skin view

The optional manifest field `surface` uses the existing ShardMeta contract
and digest validation. This separate aggregate GLB has a private channel in
the first tissue byte (0 skin, 1 clothing, 2 nails). Source regions are
listed with `surface_channel` in the build report. The baker welds coincident
vertices, smooths the skin, rebuilds normals and adds opaque shorts fitted
to this template. Covered pelvic regions are omitted. This is an illustrative
exterior, not a closed volume for measurement.

Open **Systems → Skin view** on a phone, use **Skin view** under Anatomical
Systems on desktop, or use the eighth slot in the XR systems panel. One
worker request on first use supplies one batch. The view temporarily hides
the internal atlas and suspends anatomical picking. Toggle it off to resume,
or select a structure, change a layer or start dissection. The view is local
and excluded from saved study state. Older atlases omit the switch.

## Tissue materials

In the realistic palette cortical bone has fine pores over broad warm
variation, cartilage has softer relief and smoother highlights, and lung,
parenchyma and mucosa use different grain and roughness. The signed height
gradient is bounded and fades with pixel footprint. These procedural features
are illustrations. They never alter silhouettes, measurements or hit testing.

Vessels retain their class hue with softer, broader highlights. Selected
digestive structures such as the stomach and colon have fine procedural
relief, gated by the source name as other structures share tissue ID 22.

## Cut surfaces

With the Realistic palette and full shader quality, flat screens shade
the exposed backs of solid tissues at the intersection of the viewing ray
with the cut. For multiple planes the last entry into the retained region
wins. The preview follows the model through rotation, uniform scale, split
and dissection. A matte response to the studio lights, streaked muscle
bundles and a pale bone rim around a porous core use the existing grain
volume. Vessels and digestive tubes show a darker lining and thin lip.
Clipped vessels render both sides on flat screens. XR retains front-face
vessel rendering and the cheap matte interior shader.

Some organs share a tissue code with their ducts. The client tags named
solid organs and bones in the unused fourth component of the fallback
axis on non-fiber parts. The latter keeps distant joint cartilage from
coloring the shaft. These tags are local to the renderer.

This is an illustration based on visible rear faces and estimated depth.
It cannot seal a missing back wall or recover the real internal anatomy
of a specimen. It adds no geometry, draw passes or pick targets. The
optional **Slice** overlay still shows measured intersections separately.
Its amber open contours remain unfilled.

While a plane or split is active, hover shows a name without recoloring
any surface or restarting idle accumulation. Click a part to tint both
its outer surface and its visible cut interior cyan. Clear the selection
to restore the tissue colors.
The ordinary rollover tint returns when clipping is turned off. Run
`node scripts/verify_cut_surface.mjs` to compare a fixed LOD1 femur view
before, during and after hover on desktop and a touch viewport.

## Adipose tissue

Realistic mode uses a softer highlight and a muted beige for class 23,
including the knee fat pads. At close range the detail shader adds
procedural lobules and pale septa, including on detailed cut surfaces.
They illustrate texture only. Atlas and Systems retain their teaching colors.

## Eyes

The exterior includes the filtered sclera and cornea (channels 3 and 4).
Their catalog names, TA2 links and licenses remain in the report. The iris
bounds in the manifest define the pupil and limbal ring in atlas coordinates.
In realistic mode the opaque cornea also displays iris pigment, including
when isolated. This approximation avoids a transparent pass. Use the Atlas or
Systems palette to inspect each original shell independently. The angular
striations fade at distance and are disabled in XR.

The HRA and fitted catalogs also use the opaque conjunctiva over each
iris. Pigment on the HRA covers is a display aid limited to the assembled,
uncut model with a visible corresponding iris and no detached parts.
The source geometries, pick targets and independent visibility remain intact.

## Hair, brows and lashes

The original scalp hair, two brows and two eyelash meshes join the exterior
as channels 5–7. They retain their world coordinates even where the source
lash names have reversed side suffixes. These are opaque, stylized patches,
with directional grain at close range and simple shading in XR. No transparent
hair cards or per-strand draws are added. Facial contact and lip color are
illustrative and specific to the source template.

## Lighting

The **Lighting** control below Environment also appears in **Controls → View**
on phones. The **Light** button in the XR control panel switches the same
preference. **All sides** uses a bright hemisphere with even illumination
above and below the specimen. **Realistic** (default) uses a warm side light,
cool fill and rim light. The rig rotates with the flat-screen orbit azimuth
and stays fixed in the XR room. Both use four lights with the automatic
A-Frame lights disabled. Lighting is independent of the tissue palette and
saved with local preferences.

In Realistic mode, desktop pointers at widths from 901 CSS pixels use one
2048 × 2048 filtered shadow map for the key light. Rotation, pose, LOD and
visibility changes refresh it. Pan and zoom reuse the cached map. Telemetry
includes the extra draws and triangles on refresh. All sides, ghosts, active
cuts, exploded or detached parts, compact screens, touch and immersive modes
release the shadow target. Baked cavity shading remains available throughout.

## Desktop accumulation

Enable **Technical settings → Idle anti-aliasing · 8 samples** with a fine
pointer and a viewport at least 901 CSS pixels wide. After 150 ms of stillness,
the renderer samples eight symmetric subpixel offsets and blends resolved
display colors into an RGBA8 history target on the GPU. The two full-resolution
color buffers use eight bytes per pixel combined. The final image is reused
until interaction, camera, geometry, material, lighting or cut changes. Each
jittered render restores the projection and inverse immediately. Offscreen
passes bypass accumulation. Playback, benchmarks and immersive rendering
release the targets. Coarse pointers never install the render wrapper.

Run `node scripts/verify_visual_detail.mjs` with the same Playwright environment
as the browser checks. The test checks lazy loading, mobile controls, eight
exterior channels, shared flow data, real two-color history averaging, projection
restoration, invalidation and simulated XR teardown.

## Generated source geometry

The extractor evaluates Solidify, Skin and Geometry Nodes on otherwise
empty, wire or single-face objects before rejecting markers. On the pinned
archive this adds 86 structures including the gastric mucosa. TA2 aliases
cover two parenthesized lacunar nodes and the little finger extensor sheath.
The unsuffixed ulnopisiform ligament is the right counterpart in this source.
Run `AV_BAKED_DIR=assets/baked node scripts/verify_sources.mjs` after rebuilding.
Rebuild all optional levels and refresh active sessions together. Numeric
IDs and the digest used by reference packs change on re-extraction.

## Organ interiors

Realistic sections distinguish the separate gastric mucosa mesh from the
outer wall. Digestive surfaces use a narrow projected rim and anchored
pigment on the exposed lining. Solid organs use plane-space mottling and
lung lobes have a finer pore pattern. This shading is illustrative. It
does not measure wall thickness or reconstruct histology. Existing reduced
quality and immersive shader fallbacks remain in place.
