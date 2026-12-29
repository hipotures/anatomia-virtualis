import { eyeTag } from "./eyes.js";

// Some atlas tissue IDs cover both ducts and solid organs. Only positive
// source matches get a solid cut. Reuse the spare W byte on non-fiber parts.
export function surfaceTag(name, tissue) {
  if (tissue === 7) return 32;
  if (name.startsWith("VH_F_")) {
    const part = name.slice(5);
    if (tissue === 20 && (part === "ucinate_process1" || /^(head|neck|body|tail)_of_pancreas$/.test(part) ||
        /^(thymus_lobe_[LR]|(caudate|quadrate)_lobe)$/.test(part) ||
        /^left_((anterolateral|superomedial|inferomedial)_segment|superomedial_segment1)$/.test(part) ||
        /^right_(anterosuperior|posteroinferior|posterosuperior|anteroinferior)_segment$/.test(part)))
      return 64;
    // Two segment suffixes are misspelled in the pinned United Female file.
    if (tissue === 21 && /_bronchopulmonary_(segment|segmennt|segm)$/.test(part)) return 64;
    if (tissue === 22 && (/^((ascending|descending|transverse|sigmoid)_colon|(splenic|hepatic)_flexure_of_colon)$/.test(part) ||
        /^(jejenum|ileum(_terminal)?|rectum|caecum|vermiform_appendix|duodenum_(superior|descending|ascending|horizontal))$/.test(part)))
      return 96;
    return eyeTag(name);
  }
  if ((tissue === 20 || tissue === 21) &&
      /\b(liver|pancreas|spleen|prostate|thymus|gland|lobe of (left|right) lung)\b/i.test(name))
    return 64;
  if (tissue === 22 && name === "Mucosa of stomach") return 127;
  if (tissue === 22 && /\b(oesophagus|stomach|duodenum|jejunum|ileum|colon|appendix)\b/i.test(name))
    return 96;
  return eyeTag(name);
}

// With uniform scale, the inverse linear transform is the transpose divided
// by squared scale. Work in original atlas metres even during split or grab.
export const cutVertex = `
#if NUM_CLIPPING_PLANES > 0 && defined(DOUBLE_SIDED)
  vAvLocalEye = vec3(0.);
  if (uAvDetail > .5) {
    mat4 avMV = modelViewMatrix;
    #ifdef USE_BATCHING
      avMV *= batchingMatrix;
    #endif
    vAvLocalEye = -(avMV[3].xyz * mat3(avMV)) / max(dot(avMV[0].xyz, avMV[0].xyz), 1.e-10);
    vAvLocalEye -= transformed - vAvLocalPos;
  }
#endif`;

// Use the entry into the retained half-spaces. Its position on the cut stays
// fixed as the eye moves, even when a different rear triangle is visible.
export const cutFragment = `
#if NUM_CLIPPING_PLANES > 0 && defined(DOUBLE_SIDED)
vec3 avCut(vec3 base, float tid) {
  vec3 matte = base * .42;
  if (uAvDetail < .5 || uAvShaderQuality < .5 || uAvPaletteMode > .5) return matte;
  float t = 0.;
  vec3 n = vec3(0.);
  for (int i=0; i<NUM_CLIPPING_PLANES; ++i) {
    vec4 plane = clippingPlanes[i];
    float den = dot(vViewPosition, plane.xyz);
    if (plane.w < 0. && den < -1.e-6) {
      float entry = min(plane.w / den, 1.);
      if (entry > t) { t = entry; n = -plane.xyz; }
    }
  }
  if (t <= 0.) return matte;
  vec3 p = mix(vAvLocalEye, vAvLocalPos, t);
  float incidence = abs(dot(normalize(vNormal), normalize(vViewPosition)));
  float thickness = length(vAvLocalPos - p) * incidence;
  float band = smoothstep(.0003, .0035, thickness);
  bool muscle = tid == 1. || tid == 2.;
  // Looking down a long bone can expose articular cartilage on the far
  // end. Keep the shaft pattern through that distant material boundary.
  bool bone = tid == 7. || (tid == 8. && vAvFlow.w > .15 && thickness > .0055);
  bool organ = (tid == 20. || tid == 21.) && vAvFlow.w > .25;
  bool solid = muscle || bone || organ || tid == 3. || (tid >= 8. && tid <= 10.) || tid == 23.;
  if (!solid) {
    if (tid == 22. && vAvFlow.w > .7) {
      // Shade the actual lining at the rear surface and only the narrow
      // exposed wall at the clipping plane. Keep the lumen open.
      bool gastric = vAvFlow.w > .9;
      float wall = smoothstep(.00035, gastric ? .0014 : .0028, thickness);
      vec3 grain = textureLod(uAvGrain, vAvLocalPos * (153./32.), 0.).rgb - .5;
      float fold = 1. - smoothstep(.02,.13,abs(grain.r + .24 * grain.g));
      float detail = 1. - smoothstep(.22,.85,length(vAvLocalEye - vAvLocalPos));
      vec3 lining = base * (gastric ? vec3(1.05,.72,.68) : vec3(.91,.70,.68));
      lining *= (.34 + .29 * incidence) * (1. + detail * (.52 * grain.g - .29 * fold));
      vec3 rim = mix(base * .86, vec3(.69,.33,.23), smoothstep(.0001,.00065,thickness));
      return mix(rim, lining, wall);
    }
    // Hollow structures keep the dark lining, with a narrow cut lip.
    bool vessel = tid >= 11. && tid <= 14.;
    float lip = vessel ? smoothstep(.0001,.00085,thickness) : band;
    return base * mix(.82, .15 + .21 * incidence, lip);
  }

  // Diffuse response from the active rig. No view-dependent gloss on a cut.
  vec3 light = vec3(.06);
  #if NUM_HEMI_LIGHTS > 0
    float up = .5 + .5 * dot(n, hemisphereLights[0].direction);
    light += RECIPROCAL_PI * mix(hemisphereLights[0].groundColor, hemisphereLights[0].skyColor, up);
  #endif
  #if NUM_DIR_LIGHTS > 0
    for (int i=0; i<NUM_DIR_LIGHTS; ++i)
      light += RECIPROCAL_PI * directionalLights[i].color * max(dot(directionalLights[i].direction, n), 0.);
  #endif

  // Two filtered scales in model coordinates, independent of frame and pointer.
  vec3 q = muscle ? p * vec3(1.,.28,1.) : p;
  vec3 cloud = textureLod(uAvGrain, q * (235./32.), 0.).rgb - .5;
  vec3 grain = textureLod(uAvGrain, q * (845./32.) + cloud * .014, 0.).rgb - .5;
  float fine = 1. - smoothstep(.30, .98, length(vAvLocalEye - p));
  grain *= fine;
  if (bone) {
    float strut = 1. - smoothstep(.032, .103, abs(grain.r + .22 * cloud.g));
    vec3 core = mix(vec3(.20,.062,.047), vec3(.53,.26,.16), .4 + cloud.r);
    core = mix(core, vec3(.81,.675,.54), mix(.28, strut, fine));
    base = mix(base, core, smoothstep(.0012,.0042,thickness));
  } else if (muscle) {
    float strand = smoothstep(.17,.32,grain.r + .22 * cloud.g);
    vec3 bundle = vec3(.265,.071,.061) * (1. + .37 * cloud.r + .34 * grain.g);
    bundle += strand * vec3(.135,.095,.075);
    float tendon = smoothstep(.48,.98,vAvFlow.w) * (1. - smoothstep(.001,.008,thickness));
    base = mix(bundle, vec3(.69,.56,.42), tendon);
  } else if (tid == 23.) {
    float septum = 1. - smoothstep(.012,.085,abs(cloud.r + .18 * grain.g));
    base *= 1. + cloud.r * vec3(.23,.39,.45) + .21 * grain.g;
    base = mix(base, vec3(.86,.74,.57), .32 * septum * fine);
  } else if (organ) {
    // Lobular variation on the plane, with finer porous detail in the lung.
    float pore = smoothstep(.14,.35,grain.r + .24 * cloud.b);
    base *= 1. + cloud.g * vec3(.34,.57,.53) + .32 * grain.g;
    base *= 1. - pore * (tid == 21. ? .44 : .15);
    base = mix(base * vec3(1.18,1.30,1.22), base, smoothstep(.0002,.0014,thickness));
  } else {
    base *= 1. + .46 * cloud.g + .32 * grain.r;
  }
  return base * light * mix(.80,1.,band);
}
#endif`;
