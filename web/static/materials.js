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
  ["#D4AF69", "#EBC875", 0.38], // 23: Fat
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

/**
 * Build a tissue-aware `MeshStandardMaterial` for a `THREE.BatchedMesh` anatomical system.
 * Preserves 1 draw call per system while rendering per-face muscles, tendons, bones,
 * cartilage, arteries, veins, ligaments, and viscera with crisp seam fidelity and
 * high-contrast cyan Fresnel selection highlighting.
 */
export function createTissueBatchedMaterial(THREE, systemId, defaultColorHex, sharedUniforms, activeClips) {
  const sysLinear = new THREE.Color(defaultColorHex || "#cccccc");

  // Material base color stays pure white so system color never double-tints tissues;
  // `uAvSystemColor` is applied selectively for `system` palette mode and `Unknown` (`tid == 0`).
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.5,
    metalness: 0.03,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
    clippingPlanes: activeClips,
  });

  mat.customProgramCacheKey = () => `av-tissue-pbr-v2-${systemId}`;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uAvPaletteTex = sharedUniforms.paletteTex;
    shader.uniforms.uAvPaletteMode = sharedUniforms.paletteMode;
    shader.uniforms.uAvShaderQuality = sharedUniforms.shaderQuality;
    shader.uniforms.uAvAoStrength = sharedUniforms.aoStrength;
    shader.uniforms.uAvCurvStrength = sharedUniforms.curvStrength;
    shader.uniforms.uAvSystemColor = { value: sysLinear };

    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
attribute vec4 avTissue;
varying vec3 vAvLocalPos;
varying vec4 vAvTissue;`
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
vAvLocalPos = transformed;
vAvTissue = avTissue;`
      )
      .replace(
        "#include <project_vertex>",
        `#include <project_vertex>
{
  // Distance-adaptive minimum strand thickness stabilizer for sub-millimeter peripheral
  // nerves (tid=16) and thin capillaries (tid=11..14): prevents sub-pixel rasterization
  // shimmer ("drżenie") at mid/far zoom while smoothly fading to 0.0 mm up close (< 0.65 m).
  float avVtid = floor(avTissue.r * 255.0 + 0.5);
  float avViewDist = max(0.0, -mvPosition.z);
  float avFarRamp = smoothstep(0.65, 2.4, avViewDist);
  float avInflate = 0.0;
  if (abs(avVtid - 16.0) < 0.5) {
    avInflate = clamp(avViewDist * 0.00058 * avFarRamp, 0.0, 0.0019);
  } else if (avVtid >= 10.5 && avVtid <= 14.5) {
    avInflate = clamp(avViewDist * 0.00024 * avFarRamp, 0.0, 0.00085);
  }
  if (avInflate > 0.0) {
    vec3 avViewN = normalize(transformedNormal);
    mvPosition.xyz += avViewN * avInflate;
    gl_Position = projectionMatrix * mvPosition;
  }
}`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
uniform sampler2D uAvPaletteTex;
uniform float uAvPaletteMode;
uniform float uAvShaderQuality;
uniform float uAvAoStrength;
uniform float uAvCurvStrength;
uniform vec3 uAvSystemColor;
varying vec3 vAvLocalPos;
varying vec4 vAvTissue;
float avHash3(vec3 p) {
  p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3));
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float avNoise3(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(avHash3(i + vec3(0,0,0)), avHash3(i + vec3(1,0,0)), f.x),
        mix(avHash3(i + vec3(0,1,0)), avHash3(i + vec3(1,1,0)), f.x), f.y),
    mix(mix(avHash3(i + vec3(0,0,1)), avHash3(i + vec3(1,0,1)), f.x),
        mix(avHash3(i + vec3(0,1,1)), avHash3(i + vec3(1,1,1)), f.x), f.y),
    f.z
  );
}`
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
float avTissueRough = 0.48;
float avTissueId = floor(vAvTissue.r * 255.0 + 0.5);
float avSelectFlag = 0.0;
{
  // Detect BatchedMesh selection / hover sentinel instance colors cleanly before tissue tinting:
  // Normal instances have white (1,1,1); selected uses high-blue/cyan sentinel; hover uses mint.
  #if defined( USE_COLOR ) || defined( USE_INSTANCING_COLOR ) || defined( USE_BATCHING_COLOR )
    vec3 instTint = diffuseColor.rgb;
    if (instTint.r < 0.35 && instTint.g > 0.72 && instTint.b > 0.88) {
      avSelectFlag = 1.0; // Selected structure -> crisp cyan Fresnel highlight
      diffuseColor.rgb = vec3(1.0);
    } else if (instTint.r < 0.52 && instTint.g > 0.78 && instTint.b > 0.65) {
      avSelectFlag = 0.5; // Hover structure -> gentle teal lift
      diffuseColor.rgb = vec3(1.0);
    }
  #endif

  vec3 baseTissueRgb = uAvSystemColor;
  if (uAvPaletteMode < 1.5 && avTissueId >= 0.5 && avTissueId <= 24.5) {
    float uCoord = (avTissueId + 0.5) / 32.0;
    float vCoord = uAvPaletteMode < 0.5 ? 0.25 : 0.75;
    vec4 pal = texture2D(uAvPaletteTex, vec2(uCoord, vCoord));
    baseTissueRgb = pal.rgb;
    avTissueRough = pal.a;
  }

  // Apply offline local self-cavity AO + discrete 1-ring curvature modulation.
  float avAo = mix(1.0, clamp(vAvTissue.g, 0.35, 1.0), uAvAoStrength);
  float avCurv = (vAvTissue.b - 0.5) * 0.24 * uAvCurvStrength;
  vec3 shadedRgb = baseTissueRgb * clamp(avAo + avCurv, 0.32, 1.18);

  // Screen-space mip-faded procedural micro-detail keyed by actual per-face tissue class.
  vec3 avP = vAvLocalPos;
  float avPxSize = length(fwidth(avP));
  float avDetailFade = (1.0 - smoothstep(0.0014, 0.0065, avPxSize)) * uAvShaderQuality;
  if (avDetailFade > 0.001) {
    vec3 avTint = vec3(1.0);
    if (abs(avTissueId - 1.0) < 0.5) {
      // Muscle belly: fine longitudinal-biased fibrous bundles
      float fibA = avNoise3(vec3(avP.x * 160.0, avP.y * 34.0, avP.z * 160.0));
      float fibB = avNoise3(vec3(avP.x * 58.0, avP.y * 18.0, avP.z * 58.0));
      float det = (fibA * 0.6 + fibB * 0.4) - 0.5;
      avTint = mix(vec3(0.86, 0.77, 0.76), vec3(1.11, 1.01, 0.98), det + 0.5);
    } else if (avTissueId >= 1.5 && avTissueId <= 6.5) {
      // Tendon, ligament, fascia, bursa, capsule: silky pearlescent collagen sheen
      float colN = avNoise3(vec3(avP.x * 130.0, avP.y * 42.0, avP.z * 130.0)) - 0.5;
      avTint = mix(vec3(0.93, 0.92, 0.89), vec3(1.06, 1.05, 1.03), colN + 0.5);
    } else if (avTissueId >= 6.5 && avTissueId <= 10.5) {
      // Bone, cartilage, teeth: mineral micro-grain
      float bN = (avNoise3(avP * 105.0) * 0.5 + avNoise3(avP * 24.0) * 0.5) - 0.5;
      avTint = mix(vec3(0.91, 0.89, 0.84), vec3(1.06, 1.05, 1.02), bN + 0.5);
    } else if (avTissueId >= 19.5 && avTissueId <= 22.5) {
      // Viscera & mucosa: subtle organic lobular variation
      float oN = (avNoise3(avP * 48.0) * 0.65 + avNoise3(avP * 130.0) * 0.35) - 0.5;
      avTint = mix(vec3(0.88, 0.82, 0.80), vec3(1.09, 1.03, 1.00), oN + 0.5);
    } else {
      // Vessels, nerves, brain, fat: clean low-aliasing surface grain
      float gN = avNoise3(avP * 55.0) - 0.5;
      avTint = mix(vec3(0.94, 0.93, 0.92), vec3(1.05, 1.05, 1.03), gN + 0.5);
    }
    shadedRgb *= mix(vec3(1.0), avTint, avDetailFade);
  }

  if (avSelectFlag > 0.75) {
    shadedRgb = mix(shadedRgb * 1.18, vec3(0.14, 0.78, 0.92), 0.24);
  } else if (avSelectFlag > 0.25) {
    shadedRgb = mix(shadedRgb * 1.10, vec3(0.32, 0.88, 0.82), 0.16);
  }
  diffuseColor.rgb *= shadedRgb;
}`
      )
      .replace(
        "#include <roughnessmap_fragment>",
        `#include <roughnessmap_fragment>
{
  float avPxR = length(fwidth(vAvLocalPos));
  float avRFade = (1.0 - smoothstep(0.0014, 0.0065, avPxR)) * uAvShaderQuality;
  float avRVar = (avNoise3(vAvLocalPos * 90.0) - 0.5) * avRFade;
  vec3 avDNx = dFdx(vNormal);
  vec3 avDNy = dFdy(vNormal);
  float avSpecAA = clamp((dot(avDNx, avDNx) + dot(avDNy, avDNy)) * 0.55, 0.0, 0.48);
  roughnessFactor = clamp(avTissueRough + avRVar * 0.12 + avSpecAA, 0.18, 0.94);
}`
      )
      .replace(
        "#include <emissivemap_fragment>",
        `#include <emissivemap_fragment>
{
  vec3 avN = normalize(vNormal);
  vec3 avV = normalize(vViewPosition);
  vec3 avRNx = dFdx(vNormal);
  vec3 avRNy = dFdy(vNormal);
  float avRimAA = 1.0 - clamp((dot(avRNx, avRNx) + dot(avRNy, avRNy)) * 1.4, 0.0, 0.85);
  float avFresnel = pow(1.0 - clamp(abs(dot(avN, avV)), 0.0, 1.0), 2.4);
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
