import { eyeShader } from "./eyes.js";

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
${eyeShader}`)
      .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>
if (channel == 4.) roughnessFactor = .18;
if (channel == 3.) roughnessFactor = .31;`)
      .replace("#include <color_fragment>", `#include <color_fragment>
float channel = floor(vSurface + .5);
vec3 pigment = vec3(.51, .239, .145);
if (channel == 1.) {
  float band = step(.957,vSurfacePos.y) + step(vSurfacePos.y,.671);
  pigment = mix(vec3(.016,.029,.052), vec3(.042,.065,.09), band);
} else if (channel == 2.) {
  pigment = vec3(.64,.36,.25);
} else if (channel == 3. || channel == 4.) {
  pigment = avEye(vSurfacePos, channel == 4., uAvDetail > .5);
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
          const url = "/assets/baked/" + meta.file + "?v=" + meta.sha256.slice(0,12);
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
      if (show) scene.setHovered(null);
      changed();
    },
  };
  button.onclick = () => view.set(!view.requested);
}
