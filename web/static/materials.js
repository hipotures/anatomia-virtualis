// Tissue-aware PBR material pipeline for THREE.BatchedMesh (zero extra draw calls).
//
// Reads the baked 4-byte-per-vertex `_AV_TISSUE` attribute (`avTissue` normalized vec4):
//   - R: stable TissueKind ID (`0..24`, where `0 = Unknown` falls back to system default color)
//   - G: offline local self-cavity AO (`0..1`)
//   - B: discrete 1-ring mean curvature (`0..1`, `0.5 = flat`)
//   - A: normalized longitudinal PCA coordinate (`0..1`)
//
// Switches between `realistic`, `atlas` (educational Netter/Sobotta), and `system` palettes
// via a single shared `32x2` RGBA DataTexture and `uPaletteMode` uniform without rebuilding
// geometry or recompiling WebGL shader programs.

import { cutVertex, cutFragment } from "./cut-surface.js";
import { eyeShader } from "./eyes.js";

// Shared by the vertex shader and exact ray tests. Distances are view-space metres.
const STRAND_START = 0.65, STRAND_END = 2.4;
const NERVE_RATE = 0.00058, NERVE_LIMIT = 0.0019;
const VESSEL_RATE = 0.00024, VESSEL_LIMIT = 0.00085;
export const MAX_STRAND_OFFSET = Math.max(NERVE_LIMIT, VESSEL_LIMIT);

export function strandOffset(id, depth) {
  if (depth <= STRAND_START || (id !== 16 && (id < 11 || id > 14))) return 0;
  const t = Math.min(1, (depth - STRAND_START) / (STRAND_END - STRAND_START));
  const ramp = t * t * (3 - 2 * t);
  return id === 16
    ? Math.min(NERVE_LIMIT, depth * NERVE_RATE * ramp)
    : Math.min(VESSEL_LIMIT, depth * VESSEL_RATE * ramp);
}

// One deterministic, repeating 128 KiB volume shared by all material variants.
export function createGrainTexture(THREE) {
  const data = new Uint8Array(32 ** 3 * 4);
  let seed = 81421;
  for (let i = 0; i < data.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    data[i] = seed >>> 24;
  }
  const texture = new THREE.Data3DTexture(data, 32, 32, 32);
  texture.wrapS = texture.wrapT = texture.wrapR = THREE.RepeatWrapping;
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

export const PALETTE_MODES = Object.freeze(["realistic", "atlas", "system"]);

export function paletteModeIndex(mode) {
  if (mode === "atlas") return 1;
  if (mode === "system") return 2;
  return 0; // "realistic"
}

export function cyclePaletteMode(current) {
  const idx = PALETTE_MODES.indexOf(current);
  return PALETTE_MODES[(idx + 1) % PALETTE_MODES.length];
}

// Stable 25-entry tissue lookup table aligned 1:1 with `av_core::tissue::TissueKind` (`0..=24`).
// Format: `[realisticHex, atlasHex, roughness]`
export const TISSUE_TABLE = Object.freeze([
  ["#cccccc", "#cccccc", 0.50], // 0: Unknown (fallback -> uSystemColor)
  ["#983D36", "#C64A42", 0.48], // 1: Muscle
  ["#E4D9BD", "#F2EBD4", 0.40], // 2: Tendon
  ["#CEC5B3", "#E5E5D9", 0.46], // 3: Ligament
  ["#C6B9A7", "#D8E4E8", 0.44], // 4: Fascia
  ["#B8C7CC", "#B6DDE8", 0.36], // 5: Bursa
  ["#C5BDB0", "#DCD6C8", 0.50], // 6: ArticularCapsule
  ["#D4C5A3", "#F0E7D1", 0.62], // 7: Bone
  ["#AFC4C1", "#90C9DC", 0.34], // 8: Cartilage
  ["#EAE3D2", "#F5F0E2", 0.24], // 9: ToothEnamel
  ["#D6C29F", "#E4D2B0", 0.52], // 10: ToothRootDentine
  ["#A92925", "#ED3935", 0.28], // 11: Artery
  ["#554468", "#397ED1", 0.30], // 12: Vein
  ["#5E466E", "#4A80C8", 0.30], // 13: PulmonaryArtery (deoxygenated blood)
  ["#B33835", "#E8544E", 0.28], // 14: PulmonaryVein (oxygenated blood)
  ["#7EA37E", "#62C472", 0.42], // 15: Lymph
  ["#D8B66C", "#FFD65A", 0.68], // 16: Nerve (matte to prevent sub-pixel specular sparkle)
  ["#D7B9A5", "#E8C4AE", 0.44], // 17: BrainCortex
  ["#E5D8C8", "#F2E7D8", 0.46], // 18: BrainInner
  ["#C9A48F", "#DDA994", 0.46], // 19: Cerebellum
  ["#8F4A42", "#B56352", 0.36], // 20: OrganParenchyma
  ["#BA8C89", "#D99E9B", 0.46], // 21: LungBronchi
  ["#C47B6F", "#DF8E7E", 0.36], // 22: MucosaDigestive
  ["#D7B38A", "#EBC875", 0.38], // 23: Fat
  ["#8DB4C8", "#72BBE0", 0.18], // 24: EyeCorneaIris
]);

function srgbChannelToLinear(c8) {
  const s = c8 / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function parseHexLinearByte(hex) {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return [
    Math.round(srgbChannelToLinear(r) * 255),
    Math.round(srgbChannelToLinear(g) * 255),
    Math.round(srgbChannelToLinear(b) * 255),
  ];
}

/**
 * Create one shared 32x2 RGBA DataTexture (row 0 = realistic, row 1 = atlas)
 * storing linear RGB in `.rgb` and tissue PBR roughness in `.a`.
 */
export function createTissuePaletteTexture(THREE) {
  const width = 32;
  const height = 2;
  const data = new Uint8Array(width * height * 4);

  for (let row = 0; row < 2; row++) {
    for (let id = 0; id < TISSUE_TABLE.length; id++) {
      const [realHex, atlasHex, rough] = TISSUE_TABLE[id];
      const [lr, lg, lb] = parseHexLinearByte(row === 0 ? realHex : atlasHex);
      const off = (row * width + id) * 4;
      data[off] = lr;
      data[off + 1] = lg;
      data[off + 2] = lb;
      data[off + 3] = Math.round(Math.max(0.15, Math.min(0.95, rough)) * 255);
    }
  }

  const tex = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.NoColorSpace; // Already converted sRGB -> linear exactly once
  tex.needsUpdate = true;
  return tex;
}

// With MSAA the pixel centre can be outside a thin triangle. Interpolate
// the clip position inside the covered area so a wholly rejected triangle
// cannot leave stray edge samples when the split index buffer changes.
function useCentroidClipping(THREE, shader) {
  for (const stage of ["vertex", "fragment"]) {
    const chunk = `clipping_planes_pars_${stage}`;
    const source = THREE.ShaderChunk[chunk].replace(
      "varying vec3 vClipPosition",
      "centroid varying vec3 vClipPosition"
    );
    const key = `${stage}Shader`;
    shader[key] = shader[key].replace(`#include <${chunk}>`, source);
  }
}

// XR composites many transparent layers. Keep the Fresnel silhouette and
// system tint, but skip per-layer specular lighting on the headset.
export function createGhostMaterial(THREE, color, uniforms, clippingPlanes, { xr, batched, splitB }) {
  const options = {
    color,
    transparent: true,
    opacity: splitB ? 0.24 : 0.18,
    depthWrite: false,
    side: THREE.FrontSide,
    clippingPlanes,
  };
  const mat = xr
    ? new THREE.MeshLambertMaterial(options)
    : new THREE.MeshStandardMaterial({
        ...options,
        roughness: splitB ? 0.42 : 0.65,
        metalness: splitB ? 0.04 : 0,
      });
  mat.customProgramCacheKey = () => batched ? "av-xray-fresnel-v2" : "av-xray-fresnel-fast-v2";
  mat.onBeforeCompile = (shader) => {
    useCentroidClipping(THREE, shader);
    if (!batched) {
      shader.uniforms.uAvExplodeFactor = uniforms.explodeFactor;
      shader.uniforms.uAvRadialLiftY = uniforms.radialLiftY;
      shader.vertexShader = shader.vertexShader
        .replace(
          "#include <common>",
          `#include <common>
attribute vec3 avExplode;
uniform float uAvExplodeFactor;
uniform float uAvRadialLiftY;`
        )
        .replace(
          "#include <begin_vertex>",
          `#include <begin_vertex>
if (uAvExplodeFactor > 0.0) {
  transformed += avExplode * uAvExplodeFactor;
  transformed.y += uAvRadialLiftY;
}`
        );
    }
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <dithering_fragment>",
      `#include <dithering_fragment>
{
  vec3 xrN = normalize(vNormal);
  vec3 xrV = normalize(vViewPosition);
  float xrF = pow(1.0 - clamp(abs(dot(xrN, xrV)), 0.0, 1.0), 2.1);
  gl_FragColor.a = mix(0.055, 0.34, xrF);
}`
    );
  };
  return mat;
}

export function defaultTissueSide(THREE, systemId) {
  // Connective system includes thin sheet membranes/fasciae; the other 6 systems (96% of tris)
  // are outward-wound closed anatomical solids and benefit from hardware backface culling.
  return systemId === "connective" ? THREE.DoubleSide : THREE.FrontSide;
}

export function clipTissueSide(THREE, systemId, detail = 0) {
  // Flat screens can display the inner wall of clipped vessels.
  if (systemId === "vascular" && detail > 0) return THREE.DoubleSide;
  // In XR fine tubular micro-fragment systems (vascular, nervous, lymphatic = 44.1% of LOD1 tris)
  // stay FrontSide while clipping to prevent doubling fragment overdraw when `discard`
  // disables Adreno Early-Z/LRZ. Solid structural systems (skeletal, muscular, visceral) and
  // thin connective sheets use DoubleSide with the fast `!gl_FrontFacing` interior exit.
  if (systemId === "vascular" || systemId === "nervous" || systemId === "lymphatic") {
    return THREE.FrontSide;
  }
  return THREE.DoubleSide;
}

/**
 * Build a tissue-aware `MeshStandardMaterial` for a `THREE.BatchedMesh` or shared-VBO static
 * fast-path `THREE.Mesh` anatomical system.
 * Preserves per-face muscles, tendons, bones, cartilage, arteries, veins, ligaments, and viscera
 * while allowing hardware Early-Z/LRZ, backface culling, and lean XR fragment shading.
 */
export function createTissueBatchedMaterial(
  THREE,
  systemId,
  defaultColorHex,
  sharedUniforms,
  activeClips,
  { batched = true, forceSelected = false } = {}
) {
  const sysLinear = new THREE.Color(defaultColorHex || "#cccccc");
  const hasClips = Boolean(activeClips && activeClips.length > 0);
  const side = hasClips
    ? clipTissueSide(THREE, systemId, sharedUniforms.detail.value)
    : defaultTissueSide(THREE, systemId);

  // Material base color stays pure white so system color never double-tints tissues;
  // `uAvSystemColor` is applied selectively for `system` palette mode and `Unknown` (`tid == 0`).
  // Omit `polygonOffset` on solid anatomy so mobile tiled GPUs (Adreno LRZ) keep Early-Z active.
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.5,
    metalness: 0.03,
    side,
    clippingPlanes: activeClips,
  });

  const variantKey = `${batched ? "b" : "s"}${forceSelected ? "h" : ""}`;
  // Opt-in comparison for the same cut, indices, tissue palette and side policy.
  if (sharedUniforms.simpleCuts) mat.defines.AV_SIMPLE_CUT = 1;
  mat.userData.systemColor = sysLinear;
  // All 7 systems share identical GLSL (per-system color/axes are uniforms), so sharing
  // one cache key per variant collapses 15 PBR shader compilations down to 3 and avoids
  // gl.useProgram() pipeline flushes between systems.
  mat.customProgramCacheKey = () => `av-tissue-pbr-v7-${variantKey}`;
  mat.onBeforeCompile = (shader) => {
    useCentroidClipping(THREE, shader);
    shader.uniforms.uAvEyeLeft = sharedUniforms.eyeLeft;
    shader.uniforms.uAvEyeRight = sharedUniforms.eyeRight;
    shader.uniforms.uAvEyeCover = sharedUniforms.eyeCover;
    shader.uniforms.uAvGrain = sharedUniforms.grain;
    shader.uniforms.uAvDetail = sharedUniforms.detail;
    shader.uniforms.uAvPca = sharedUniforms.pca;
    shader.uniforms.uAvTransmission = sharedUniforms.transmission;
    shader.uniforms.uAvDepth = sharedUniforms.depth;
    shader.uniforms.uAvViewport = sharedUniforms.viewport;
    shader.uniforms.uAvPaletteTex = sharedUniforms.paletteTex;
    shader.uniforms.uAvPaletteMode = sharedUniforms.paletteMode;
    shader.uniforms.uAvShaderQuality = sharedUniforms.shaderQuality;
    shader.uniforms.uAvAoStrength = sharedUniforms.aoStrength;
    shader.uniforms.uAvCurvStrength = sharedUniforms.curvStrength;
    shader.uniforms.uAvSystemColor = { value: sysLinear };
    const useExplodeAttr = !batched && !forceSelected;
    if (useExplodeAttr) {
      shader.uniforms.uAvExplodeFactor = sharedUniforms.explodeFactor || { value: 0 };
      shader.uniforms.uAvRadialLiftY = sharedUniforms.radialLiftY || { value: 0 };
    }

    const vertCommon = `#include <common>
attribute vec4 avTissue;
attribute vec4 avAxis;
uniform float uAvDetail;
varying vec3 vAvLocalPos;
varying vec4 vAvTissue;
varying vec4 vAvFlow;
varying vec3 vAvViewAxis;
#if NUM_CLIPPING_PLANES > 0 && defined(DOUBLE_SIDED)
flat varying vec3 vAvLocalEye;
#endif
${useExplodeAttr ? "attribute vec3 avExplode; uniform float uAvExplodeFactor; uniform float uAvRadialLiftY;" : ""}`;
    const vertBegin = `#include <begin_vertex>
vAvLocalPos = transformed;
vAvTissue = avTissue;
vAvFlow = avAxis;
vec3 avDirection = avAxis.xyz;
#ifdef USE_BATCHING
  avDirection = mat3(batchingMatrix) * avDirection;
#endif
vAvViewAxis = mat3(modelViewMatrix) * avDirection;
${useExplodeAttr ? `if (uAvExplodeFactor > 0.0) {
  transformed += avExplode * uAvExplodeFactor;
  transformed.y += uAvRadialLiftY;
}` : ""}`;

    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", vertCommon)
      .replace("#include <begin_vertex>", vertBegin)
      .replace(
        "#include <project_vertex>",
        `#include <project_vertex>
${cutVertex}
{
  // Distance-adaptive minimum strand thickness stabilizer for sub-millimeter peripheral
  // nerves (tid=16) and thin capillaries (tid=11..14): prevents sub-pixel rasterization
  // shimmer at mid/far zoom while smoothly fading to 0.0 mm up close (< 0.65 m).
  float avVtid = floor(avTissue.r * 255.0 + 0.5);
  float avViewDist = max(0.0, -mvPosition.z);
  float avFarRamp = smoothstep(${STRAND_START}, ${STRAND_END}, avViewDist);
  float avInflate = 0.0;
  if (abs(avVtid - 16.0) < 0.5) {
    avInflate = clamp(avViewDist * ${NERVE_RATE} * avFarRamp, 0.0, ${NERVE_LIMIT});
  } else if (avVtid >= 10.5 && avVtid <= 14.5) {
    avInflate = clamp(avViewDist * ${VESSEL_RATE} * avFarRamp, 0.0, ${VESSEL_LIMIT});
  }
  if (avInflate > 0.0) {
    vec3 avViewN = normalize(transformedNormal);
    mvPosition.xyz += avViewN * avInflate;
    gl_Position = projectionMatrix * mvPosition;
  }
}`
      );

    const selectInit = forceSelected
      ? `float avSelectFlag = 1.0;`
      : `float avSelectFlag = 0.0;
  // Three passes the instance color in linear RGB. Distinguish the cyan
  // selection sentinel from mint hover before shading either face.
  #if defined(USE_COLOR) || defined(USE_COLOR_ALPHA)
    if (vColor.r < .22 && vColor.g > .58 && vColor.b > .78) avSelectFlag = 1.;
    else if (vColor.r < .52 && vColor.g > .75 && vColor.b > .62) avSelectFlag = .5;
  #endif`;

    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
uniform sampler2D uAvPaletteTex;
uniform sampler2D uAvDepth;
uniform vec4 uAvViewport;
uniform float uAvTransmission;
float avDistance(float depth) {
  return uAvViewport.z*uAvViewport.w / (uAvViewport.w - depth*(uAvViewport.w-uAvViewport.z));
}
uniform float uAvPaletteMode;
uniform float uAvShaderQuality;
uniform float uAvAoStrength;
uniform float uAvCurvStrength;
uniform vec3 uAvSystemColor;
varying vec3 vAvLocalPos;
varying vec4 vAvTissue;
varying vec4 vAvFlow;
varying vec3 vAvViewAxis;
#if NUM_CLIPPING_PLANES > 0 && defined(DOUBLE_SIDED)
flat varying vec3 vAvLocalEye;
#endif
${eyeShader}
uniform highp sampler3D uAvGrain;
uniform float uAvDetail;
uniform float uAvPca;
float avNoise3(vec3 x) {
  return textureLod(uAvGrain,x/32.,0.).r;
}`
      )
      .replace("void main() {", `${cutFragment}\nvoid main() {`)
      .replace(
        "#include <clipping_planes_fragment>",
        `#include <clipping_planes_fragment>
${selectInit}
#if NUM_CLIPPING_PLANES > 0 && defined(DOUBLE_SIDED)
if (!gl_FrontFacing) {
  // Bypass the glossy surface response on cut interiors.
  float avBfTid = floor(vAvTissue.r * 255.0 + 0.5);
  vec3 avBfRgb = uAvSystemColor;
  if (uAvPaletteMode < 1.5 && avBfTid >= 0.5 && avBfTid <= 24.5) {
    float avBfU = (avBfTid + 0.5) / 32.0;
    float avBfV = uAvPaletteMode < 0.5 ? 0.25 : 0.75;
    avBfRgb = texture2D(uAvPaletteTex, vec2(avBfU, avBfV)).rgb;
  }
  vec3 avInterior = avCut(avBfRgb, avBfTid);
  if (avSelectFlag > .75) avInterior = mix(avInterior, vec3(.06,.68,.85), .29);
  gl_FragColor = vec4(avInterior, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  return;
}
#endif`
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
float avTissueRough = 0.48;
float avTissueId = floor(vAvTissue.r * 255.0 + 0.5);
float avDetailFade = 0.0;
float avDetailNoise = 0.0;
vec3 avBump = vec3(0.);
float avGradN = 0.0;
float avHeight = 0.0;
if (avSelectFlag > 0.) diffuseColor.rgb = vec3(1.);
{
  vec3 baseTissueRgb = uAvSystemColor;
  if (uAvPaletteMode < 1.5 && avTissueId >= 0.5 && avTissueId <= 24.5) {
    float uCoord = (avTissueId + 0.5) / 32.0;
    float vCoord = uAvPaletteMode < 0.5 ? 0.25 : 0.75;
    vec4 pal = texture2D(uAvPaletteTex, vec2(uCoord, vCoord));
    baseTissueRgb = pal.rgb;
    avTissueRough = pal.a;
    if (avTissueId == 23. && uAvPaletteMode < .5) avTissueRough = .58;
  }

  // Apply offline local self-cavity AO + discrete 1-ring curvature modulation.
  float avAo = mix(1.0, clamp(vAvTissue.g, 0.35, 1.0), uAvAoStrength);
  float avCurv = (vAvTissue.b - 0.5) * 0.24 * uAvCurvStrength;
  vec3 shadedRgb = baseTissueRgb * clamp(avAo + avCurv, 0.32, 1.18);

#if NUM_CLIPPING_PLANES > 0 && defined(AV_SIMPLE_CUT)
  vec3 avLightDir = normalize(vec3(0.35, 0.6, 0.9));
  float avDiffuse = max(0.0, dot(normalize(vNormal), avLightDir));
  if (avSelectFlag > 0.75) shadedRgb = mix(shadedRgb, vec3(0.06, 0.75, 0.92), 0.48);
  else if (avSelectFlag > 0.25) shadedRgb = mix(shadedRgb, vec3(0.32, 0.88, 0.82), 0.28);
  gl_FragColor = vec4(shadedRgb * (0.44 + 0.86 * avDiffuse), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  return;
#endif

  // Screen-space mip-faded procedural micro-detail (completely skipped when uAvShaderQuality < 0.5).
  if (uAvShaderQuality > 0.5 && uAvDetail > .5) {
    vec3 avP = vAvLocalPos;
    float avPxSize = length(fwidth(avP));
    avDetailFade = 1.0 - smoothstep(0.0014, 0.0065, avPxSize);
    if (avDetailFade > 0.01) {
      vec3 avTint = vec3(1.0);
      if (avTissueId >= 0.5 && avTissueId < 2.5 && uAvPca > .5 && uAvPaletteMode < .5) {
        // Sample a line through the grain volume along the local fiber.
        // Symmetry makes the result independent of the tangent's sign.
        vec3 direction = vAvFlow.xyz * inversesqrt(max(dot(vAvFlow.xyz,vAvFlow.xyz),1.e-6));
        vec3 p = avP * (620./32.);
        vec3 stepDir = direction * (.92/32.);
        vec2 grain = textureLod(uAvGrain, p, 0.).rg;
        grain += textureLod(uAvGrain, p + stepDir, 0.).rg + textureLod(uAvGrain, p - stepDir, 0.).rg;
        float fine = 1. - smoothstep(.00054,.0020,avPxSize);
        if (uAvDetail > 1.5) {
          for (int i = 2; i <= 4; ++i) {
            vec3 offset = float(i) * stepDir;
            grain += textureLod(uAvGrain, p + offset, 0.).rg + textureLod(uAvGrain, p - offset, 0.).rg;
          }
          grain = (grain / 9. - .5) * 1.6;
        } else grain = grain / 3. - .5;
        grain *= fine;

        // Both sides of the material seam have the same continuous weight.
        float fraction = clamp(vAvFlow.w, 0., 1.);
        float seam = 1. - abs(2. * fraction - 1.);
        float tendon = smoothstep(.08,.92,fraction + grain.r*.60*seam);
        vec3 tissue = mix(vec3(.222,.053,.044), vec3(.71,.61,.475), tendon);
        shadedRgb = mix(shadedRgb, tissue * clamp(avAo + avCurv, .32, 1.18), avDetailFade);
        avDetailNoise = grain.r * 1.55;
        avTint = vec3(1.) + avDetailNoise * mix(vec3(.82,1.,.96),vec3(.44),tendon);
        vec3 across = cross(normalize(vNormal), vAvViewAxis);
        across *= inversesqrt(max(dot(across,across),1.e-8));
        avBump = across * grain.g * mix(.91,.53,tendon);
        avTissueRough = mix(.425,.37,tendon);
      } else if (avTissueId >= 1.5 && avTissueId <= 6.5) {
        avDetailNoise = avNoise3(vec3(avP.x * 130.0, avP.y * 42.0, avP.z * 130.0)) - 0.5;
        avTint = mix(vec3(0.93, 0.92, 0.89), vec3(1.06, 1.05, 1.03), avDetailNoise + 0.5);
      } else if (avTissueId == 7. && uAvPaletteMode < .5) {
        float fine = 1. - smoothstep(.00054,.0025,avPxSize);
        float cloud = avNoise3(avP * 80.) - .5;
        float grain = avNoise3(avP * 580.);
        float pores = smoothstep(.625,.87,grain) * fine;
        avDetailNoise = cloud * .65 + pores * .38;
        avTint = vec3(.96,.93,.91) + cloud * vec3(.32,.40,.48) - pores * vec3(.23,.27,.29);
        avHeight = (.00013 * (.5 - grain) * fine - .00018 * pores) * avDetailFade;
        avTissueRough = .60 + .13 * pores;
      } else if (avTissueId == 8. && uAvPaletteMode < .5) {
        float frost = avNoise3(avP * 145.) - .5;
        avTint = vec3(1.02,1.04,1.08) + .21 * frost;
        avTissueRough = .27 + .05 * frost;
        avHeight = frost * .00012 * avDetailFade;
      } else if (avTissueId >= 11. && avTissueId <= 14. && uAvPaletteMode < .5) {
        // Keep the vessel class hue while softening glossy highlights.
        float grain = avNoise3(avP * 260.) - .5;
        avTint = vec3(.87,.99,1.) + .20 * grain;
        vec3 muted = mix(shadedRgb, vec3(dot(shadedRgb, vec3(.30,.54,.16))), .22);
        shadedRgb = mix(shadedRgb, muted, avDetailFade);
        avTissueRough = .39 + .04 * grain;
        avHeight = .00007 * grain * avDetailFade;
      } else if (avTissueId >= 20. && avTissueId <= 22. && uAvPaletteMode < .5) {
        float lobe = avNoise3(avP * 64.) - .5;
        float grain = avNoise3(avP * 260.) - .5;
        float lung = float(avTissueId == 21.);
        avDetailNoise = lobe * .68 + grain * .32;
        avTint = vec3(1.) + avDetailNoise * vec3(.36,.58,.64);
        avHeight = (.00045*lobe + (.00017+.00036*lung)*grain) * avDetailFade;
        avTissueRough = .39 + lung * .09 + .08 * grain;
        if (avTissueId == 22. && vAvFlow.w > .7) {
          // A fine, low-contrast surface pattern on digestive mucosa.
          float fold = avNoise3(avP * 158. + 1.3 * grain) - .5;
          float crease = 1. - smoothstep(.015,.085,abs(fold));
          float resolved = 1. - smoothstep(.00045,.0019,avPxSize);
          avTint *= vec3(.92,.93,.95) - vec3(.05,.20,.17) * crease * resolved;
          avHeight -= .000073 * crease * resolved * avDetailFade;
          if (vAvFlow.w > .9) {
            avTint *= vec3(1.07,.79,.74);
            avHeight -= .00012 * crease * resolved * avDetailFade;
            avTissueRough = .31 + .075 * crease;
          }
        }
      } else if (avTissueId == 23. && uAvPaletteMode < .5) {
        // Rounded lobules and pale septa fade before becoming subpixel.
        float lobule = avNoise3(avP * 115.) - .5;
        float grain = avNoise3(avP * 315.) - .5;
        float septum = 1. - smoothstep(.015,.095,abs(lobule + .18 * grain));
        avTint += lobule * vec3(.24,.38,.42) + septum * vec3(.045,.072,.10);
        avHeight = (.00032 * lobule + .00008 * grain - .00012 * septum) * avDetailFade;
      } else {
        avDetailNoise = avNoise3(avP * 55.0) - 0.5;
        avTint = mix(vec3(0.94, 0.93, 0.92), vec3(1.05, 1.05, 1.03), avDetailNoise + 0.5);
      }
      shadedRgb *= mix(vec3(1.0), avTint, avDetailFade);
    }
  }

  if (avTissueId == 24. && vAvFlow.w < -.25 && uAvPaletteMode < .5) {
    bool cover = vAvFlow.w > -.9 && vAvFlow.w < -.65;
    if (!cover || (NUM_CLIPPING_PLANES == 0 && (vAvLocalPos.x > 0. ? uAvEyeCover.x : uAvEyeCover.y) > .5)) {
      bool pigment = vAvFlow.w < -.65;
      shadedRgb = avEye(vAvLocalPos, pigment, uAvDetail > .5 && uAvShaderQuality > .5) * avAo;
      avTissueRough = pigment ? .18 : .31;
    }
  }

  if (avSelectFlag > 0.75) {
    shadedRgb = mix(shadedRgb * 1.18, vec3(0.14, 0.78, 0.92), 0.24);
  } else if (avSelectFlag > 0.25) {
    shadedRgb = mix(shadedRgb * 1.10, vec3(0.32, 0.88, 0.82), 0.16);
  }
  if(uAvViewport.x>0.){
    vec2 uv=gl_FragCoord.xy/uAvViewport.xy;
    float z=avDistance(gl_FragCoord.z);
    float occlusion=0.;
    for(int i=0;i<8;i++){
      float a=float(i)*2.39996;
      vec2 offset=vec2(cos(a),sin(a))*(3.+float(i)*1.25)/uAvViewport.xy;
      float dz=z-avDistance(texture2D(uAvDepth,uv+offset).r);
      occlusion+=smoothstep(.001,.006,dz)*(1.-smoothstep(.01,.04,dz));
    }
    shadedRgb*=1.-.052*occlusion;
  }
  diffuseColor.rgb *= shadedRgb;
}`
      )
      .replace(
        "#include <normal_fragment_begin>",
        `#include <normal_fragment_begin>
if (uAvShaderQuality > .5 && uAvDetail > .5 && uAvPaletteMode < .5) {
  // Convert the scalar relief into a view-space surface gradient. Derivatives
  // are evaluated together, outside the tissue-specific branches.
  vec3 dx = -dFdx(vViewPosition), dy = -dFdy(vViewPosition);
  vec3 gx = cross(dy, normal), gy = cross(normal, dx);
  float area = dot(dx, gx);
  vec3 grad = (gx*dFdx(avHeight) + gy*dFdy(avHeight)) * (sign(area)/max(abs(area),1.e-12));
  normal = normalize(normal + avBump * avDetailFade - grad * min(1.,.32/max(.001,length(grad))));
}`
      )
      .replace(
        "#include <roughnessmap_fragment>",
        `#include <roughnessmap_fragment>
{
  if (uAvShaderQuality > 0.5) {
    vec3 avDNx = dFdx(vNormal);
    vec3 avDNy = dFdy(vNormal);
    avGradN = dot(avDNx, avDNx) + dot(avDNy, avDNy);
  }
  float avSpecAA = clamp(avGradN * 0.55, 0.0, 0.48);
  roughnessFactor = clamp(avTissueRough + avDetailNoise * avDetailFade * 0.12 + avSpecAA, 0.18, 0.94);
}`
      )
      .replace(
        "#include <emissivemap_fragment>",
        `#include <emissivemap_fragment>
{
  vec3 avN = normalize(vNormal);
  vec3 avV = normalize(vViewPosition);
  float avRimAA = 1.0 - clamp(avGradN * 1.4, 0.0, 0.85);
  float avFresnel = pow(1.0 - clamp(abs(dot(avN, avV)), 0.0, 1.0), 2.4);
  if(uAvTransmission>0. && (avTissueId==1. || (avTissueId>=18. && avTissueId<=22.))){
    float back=pow(max(0.,dot(-avN,normalize(vec3(.4,.6,-.65)))),2.);
    totalEmissiveRadiance+=vec3(.13,.034,.018)*back*(.2+avFresnel);
  }
  if (avSelectFlag > 0.75) {
    // High-contrast cyan selection rim (#22d3ee) visible over red muscle, bone, or vessels.
    totalEmissiveRadiance += vec3(0.06, 0.62, 0.78) * (0.14 + 0.95 * avFresnel);
  } else if (avSelectFlag > 0.25) {
    totalEmissiveRadiance += vec3(0.10, 0.52, 0.48) * (0.08 + 0.55 * avFresnel);
  } else {
    float avRim = avFresnel * avRimAA;
    if (abs(avTissueId - 16.0) < 0.5) {
      // Keep thin peripheral nerves non-sparkling at distance
    } else if ((avTissueId >= 0.5 && avTissueId <= 1.5) || (avTissueId >= 10.5 && avTissueId <= 14.5) || (avTissueId >= 19.5 && avTissueId <= 22.5)) {
      totalEmissiveRadiance += diffuseColor.rgb * vec3(0.24, 0.11, 0.08) * avRim;
    } else {
      totalEmissiveRadiance += diffuseColor.rgb * vec3(0.10, 0.10, 0.11) * avRim;
    }
  }
}`
      );
  };

  return mat;
}
