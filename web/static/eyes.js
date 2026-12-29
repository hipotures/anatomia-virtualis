// The eye geometry is in atlas coordinates before pose, split or explosion.
export function eyeBounds(T, structures, side) {
  const iris = structures.find((s) => s.za_name === "Iris." + side ||
    s.za_name === "VH_F_iris_" + side.toUpperCase());
  if (!iris) return new T.Vector3();
  const a = iris.bbox_min, b = iris.bbox_max;
  return new T.Vector3((a[0]+b[0])/2, (a[1]+b[1])/2, (b[0]-a[0])/2);
}

// Negative W is reserved for the ocular shells in the client attribute.
// Other tissue-24 parts (chambers, lens, etc.) keep their own palette.
export function eyeTag(name) {
  if (/^(Sclera\.[lr]|VH_F_sclera_[LR])$/.test(name)) return -64;
  if (/^((Cornea|Iris)\.[lr]|VH_F_iris_[LR])$/.test(name)) return -127;
  // The opaque HRA covers may carry pigment only while over the iris.
  if (/^VH_F_((cornea|bulbar_conjunctiva)_[LR]|palpebral_conjunctiva_of_(left|right)_(upper|lower)_eyelid)$/.test(name)) return -96;
  return 0;
}

export const eyeShader = `
uniform vec3 uAvEyeLeft;
uniform vec3 uAvEyeRight;
uniform vec2 uAvEyeCover;
vec3 avEye(vec3 pos, bool iris, bool detail) {
  vec3 bounds = pos.x > 0. ? uAvEyeLeft : uAvEyeRight;
  vec3 white = vec3(.71,.64,.59);
  if (bounds.z <= 0.) return white;
  vec2 uv = (pos.xy - bounds.xy) / bounds.z;
  float r = length(uv);
  white *= 1. - .32 * smoothstep(1.05,2.,r);
  if (!iris) return white;
  // Analytic pupil and limbal ring survive reduced detail. Only closely
  // viewed eyes get angular pigment striations.
  float edge = clamp(fwidth(r),.025,.28);
  vec3 pigment = mix(vec3(.24,.099,.022), vec3(.056,.026,.015), smoothstep(.3,.96,r));
  if (detail && edge < .17) {
    float a = atan(uv.y,uv.x + .00001);
    float spokes = sin(41.*a + sin(9.*r + a*7.)) + sin(73.*a - 3.*r);
    pigment *= 1. + .24 * spokes * (1.-smoothstep(.028,.12,edge));
  }
  pigment *= 1.-.77*smoothstep(.79,.96,r);
  vec3 color = mix(vec3(.003,.002,.001),pigment,smoothstep(.34-edge,.34+edge,r));
  return mix(color,white,smoothstep(.96-edge,.96+edge,r));
}`;
