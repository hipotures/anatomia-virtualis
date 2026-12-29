import { eyeShader } from "./eyes.js";
import { atlasPrefix } from "./api.js";

// The exterior is a single, optional reference view outside the study catalog.
function exteriorMesh(scene, part) {
  const T = scene.THREE;
  const geometry = new T.BufferGeometry();
  geometry.setAttribute("position", new T.BufferAttribute(part.positions, 3));
  geometry.setAttribute("normal", new T.BufferAttribute(part.normals, 3));
  geometry.setAttribute("surfaceData", new T.BufferAttribute(part.tissue, 4, true));
  geometry.setIndex(new T.BufferAttribute(part.indices, 1));
  const material = new T.MeshStandardMaterial({ roughness: 0.63, side: T.DoubleSide });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uAvEyeLeft = scene._tissueUniforms.eyeLeft;
    shader.uniforms.uAvEyeRight = scene._tissueUniforms.eyeRight;
    shader.uniforms.uAvGrain = scene._tissueUniforms.grain;
    shader.uniforms.uAvDetail = scene._tissueUniforms.detail;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>
attribute vec4 surfaceData;
varying vec3 vSurfacePos;
varying float vSurface;`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>
vSurface = surfaceData.r * 255.;
vSurfacePos = position;`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>
varying vec3 vSurfacePos;
varying float vSurface;
uniform float uAvDetail;
uniform highp sampler3D uAvGrain;
${eyeShader}`)
      .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>
if (channel == 4.) roughnessFactor = .18;
if (channel == 3.) roughnessFactor = .31;
if (channel >= 5.) roughnessFactor = .52;`)
      .replace("#include <color_fragment>", `#include <color_fragment>
float channel = floor(vSurface + .5);
vec3 pigment = vec3(.51, .239, .145);
if (channel == 0. && vSurfacePos.z > .05 && vSurfacePos.y > 1.49) {
  // Subtle contact shading at the lash line and lips of this template.
  vec3 eye = vSurfacePos.x > 0. ? uAvEyeLeft : uAvEyeRight;
  vec2 eyelid = (vSurfacePos.xy - eye.xy) / vec2(.021,.012);
  pigment *= 1. - .32 * (1.-smoothstep(.42,1.12,length(eyelid)));
  vec2 lip = vec2(vSurfacePos.x, vSurfacePos.y - 1.533) / vec2(.027,.008);
  float mask = (1.-smoothstep(.52,1.06,length(lip))) * smoothstep(.079,.094,vSurfacePos.z);
  pigment = mix(pigment,vec3(.39,.119,.09), mask);
} else if (channel == 1.) {
  float band = step(.957,vSurfacePos.y) + step(vSurfacePos.y,.671);
  pigment = mix(vec3(.016,.029,.052), vec3(.042,.065,.09), band);
} else if (channel == 2.) {
  pigment = vec3(.64,.36,.25);
} else if (channel == 3. || channel == 4.) {
  pigment = avEye(vSurfacePos, channel == 4., uAvDetail > .5);
  vec3 eye = vSurfacePos.x > 0. ? uAvEyeLeft : uAvEyeRight;
  pigment *= .88 - .46 * smoothstep(.001,.007,vSurfacePos.y-eye.y);
} else if (channel == 9.) {
  // HRA contour mannequin. Keep the opaque suit and its section lines in
  // atlas coordinates, including when the user turns the model in XR.
  float height = vSurfacePos.y;
  float suit = step(.63,height) * step(height,1.392) *
    step(abs(vSurfacePos.x + .006),.243 + .04 * smoothstep(1.05,1.2,height));
  float slice = height * 40.;
  float width = max(.001, fwidth(slice));
  float rule = 1. - smoothstep(.008,.008 + width,abs(fract(slice + .5) - .5));
  pigment = mix(vec3(.12,.35,.42),vec3(.014,.074,.112),suit);
  pigment += vec3(.065,.24,.255) * rule * (1.-smoothstep(.15,.55,width));
} else if (channel >= 5.) {
  pigment = channel == 7. ? vec3(.009,.005,.004) : vec3(.043,.020,.011);
  if (uAvDetail > .5 && channel < 7.) {
    vec3 strand = channel == 5. ? vec3(180.,910.,590.) : vec3(85.,1080.,640.);
    float fade = 1. - smoothstep(.25,1.8,length(fwidth(vSurfacePos * strand)));
    float grain = textureLod(uAvGrain,vSurfacePos * strand / 32.,0.).b;
    pigment *= 1. + (grain-.5) * fade * 1.08;
  }
}
diffuseColor.rgb *= pigment;`);
  };
  const mesh = new T.BatchedMesh(1, part.positions.length / 3, part.indices.length, material);
  mesh.addInstance(mesh.addGeometry(geometry));
  mesh.frustumCulled = false;
  mesh.name = "atlas-exterior";
  mesh.matrixAutoUpdate = false;
  // Share the pivot transform without changing any saved dissection transforms.
  mesh.matrix = scene.pivotGroup.matrix;
  mesh.visible = false;
  scene.studio.caster(mesh);
  scene.rootGroup.add(mesh);
  return mesh;
}

export function installSurface(scene, meta, loader, { busy, changed, error }) {
  if (!meta) return;
  const button = document.getElementById("toggle-surface");
  button.hidden = false;
  let mesh, pending;
  const view = scene.surface = {
    requested: false,
    visible: false,
    set(show) {
      if (show && busy()) show = false;
      if (view.requested !== show) return this.update(show);
    },
    async update(show) {
      view.requested = show;
      button.setAttribute("aria-pressed", String(show));
      changed();
      if (show && !mesh) {
        button.setAttribute("aria-busy","true");
        try {
          const url = atlasPrefix + "/assets/baked/" + meta.file + "?v=" + meta.sha256.slice(0,12);
          pending ??= loader.loadShard("surface", "surface", url);
          const data = await pending;
          if (!view.requested) return;
          if (data.parts.length !== 1 || data.totalIndices !== 3 * meta.triangle_count ||
              data.totalVertices !== meta.vertex_count || data.byteLength !== meta.byte_size) {
            throw new Error("Exterior shard and manifest mismatch");
          }
          if (busy()) return view.set(false);
          mesh ??= exteriorMesh(scene, data.parts[0]);
        } catch (e) {
          view.set(false);
          error(e.message);
          return;
        } finally {
          pending = null;
          button.removeAttribute("aria-busy");
        }
      }
      if (mesh) mesh.visible = show;
      scene.pivotGroup.visible = !show;
      view.visible = show;
      scene.studio.invalidate();
      if (show) scene.setHovered(null);
      changed();
    },
  };
  button.onclick = () => view.set(!view.requested);
}
