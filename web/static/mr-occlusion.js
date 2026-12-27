// Mixed Reality (`immersive-ar`) real-world occlusion manager for Meta Quest 3:
// 1. WebXR Depth Sensing (`gpu-optimized` via XRWebGLBinding & `cpu-optimized` via XRFrame)
//    writing real-world depth (+2.5 cm anti-shimmer bias) in a 2-triangle hardware depth pre-pass
//    (`renderOrder = -12`, `colorWrite: false, depthWrite: true, depthFunc: AlwaysDepth`),
//    so furniture (piano, desk, walls) AND real hands (even holding controllers) occlude
//    virtual anatomy with zero `discard` penalty in the PBR anatomy shaders.
// 2. WebXR Room Mesh & Plane Occlusion (`mesh-detection` / `plane-detection`) updated strictly
//    when `lastChangedTime` advances, with optional 3-second wireframe verification overlay.
// 3. Live `XR CAPABILITIES` diagnostic snapshot directly from active `XRSession` / `XRFrame`.

export const ENV_OCCLUSION_MODES = Object.freeze(["depth", "mesh", "hands", "off"]);

export function cycleEnvOcclusionMode(current) {
  const idx = ENV_OCCLUSION_MODES.indexOf(current);
  return ENV_OCCLUSION_MODES[(idx + 1) % ENV_OCCLUSION_MODES.length];
}

export function envOcclusionModeLabel(mode) {
  switch (mode) {
    case "depth":
      return "Depth";
    case "mesh":
      return "RoomMesh";
    case "hands":
      return "HandsOnly";
    case "off":
      return "Off";
    default:
      return "Depth";
  }
}

/**
 * Pure helper to build resilient WebXR `immersive-ar` session request tiers so Meta Quest 3
 * requests `local-floor`, `unbounded` (boundaryless MR walking — explicitly omitting
 * `bounded-floor` which triggers Quest's Guardian boundary circle/prompt loop),
 * `hand-tracking`, `depth-sensing`, `mesh-detection`, `plane-detection`, and `hit-test`,
 * falling back cleanly if a browser rejects any optional feature.
 */
export function buildMrSessionInitTiers() {
  const fullOptional = [
    "local-floor",
    "unbounded",
    "hand-tracking",
    "depth-sensing",
    "mesh-detection",
    "plane-detection",
    "hit-test",
  ];
  return [
    {
      label: "full-gpu-depth",
      init: {
        requiredFeatures: ["local-floor"],
        optionalFeatures: fullOptional,
        depthSensing: {
          usagePreference: ["gpu-optimized", "cpu-optimized"],
          dataFormatPreference: ["luminance-alpha", "float32", "unsigned-short"],
        },
      },
    },
    {
      label: "cpu-depth-fallback",
      init: {
        requiredFeatures: ["local-floor"],
        optionalFeatures: fullOptional,
        depthSensing: {
          usagePreference: ["cpu-optimized", "gpu-optimized"],
          dataFormatPreference: ["luminance-alpha", "float32"],
        },
      },
    },
    {
      label: "no-depth-fallback",
      init: {
        requiredFeatures: ["local-floor"],
        optionalFeatures: [
          "local-floor",
          "unbounded",
          "hand-tracking",
          "mesh-detection",
          "plane-detection",
          "hit-test",
        ],
      },
    },
  ];
}

/**
 * Compute linear-meters-to-hardware-NDC depth `[0..1]` using Three.js projection matrix
 * elements `proj22 = projectionMatrix.elements[10]` and `proj32 = projectionMatrix.elements[14]`.
 * Pure helper mirrored identically in GLSL for unit testing.
 */
export function linearMetersToFragDepth(meters, proj22, proj32, biasMeters = 0.025) {
  if (!Number.isFinite(meters) || meters <= 0.05 || meters > 12.0) return 1.0;
  const z = meters + biasMeters + meters * 0.04;
  const ndcZ = (proj22 * -z + proj32) / z;
  return Math.max(0.0, Math.min(1.0, ndcZ * 0.5 + 0.5));
}

const DEPTH_VERT_GLSL3 = `
out vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

function makeDepthFragGlsl3(isArray) {
  const samplerDecl = isArray
    ? "uniform highp sampler2DArray uDepthTex;\nuniform float uLayerIndex;"
    : "uniform highp sampler2D uDepthTex;";
  const sampleExpr = isArray
    ? "texture(uDepthTex, vec3(duv, uLayerIndex))"
    : "texture(uDepthTex, duv)";

  return `
precision highp float;
${samplerDecl}
uniform mat4 uNormDepthFromView;
uniform float uRawToMeters;
uniform float uDepthNear;
uniform float uDepthFar;
uniform float uBiasMeters;
uniform int uFormatMode; // 0: float32, 1: cpu-rg8, 2: gpu-lum-alpha, 3: gpu-uint16-norm, 4: gpu-hyp-finite, 5: gpu-hyp-inf
uniform float uProj22;
uniform float uProj32;
in vec2 vUv;
out vec4 fragColor;

void main() {
  vec2 duv = (uNormDepthFromView * vec4(vUv, 0.0, 1.0)).xy;
  if (duv.x < 0.0 || duv.x > 1.0 || duv.y < 0.0 || duv.y > 1.0) {
    gl_FragDepth = 1.0;
    fragColor = vec4(0.0);
    return;
  }
  vec4 s = ${sampleExpr};
  float meters = 0.0;
  if (uFormatMode == 4) {
    // Hardware hyperbolic depth texture (finite depthFar)
    float dRaw = clamp(s.r, 0.0, 0.99999);
    meters = (uDepthNear * uDepthFar) / max(1e-5, uDepthFar - dRaw * (uDepthFar - uDepthNear));
  } else if (uFormatMode == 5) {
    // Hardware hyperbolic depth texture (infinite depthFar, common on Meta Quest 3)
    float dRaw = clamp(s.r, 0.0, 0.99999);
    meters = uDepthNear / max(1e-5, 1.0 - dRaw);
  } else {
    float rawVal = 0.0;
    if (uFormatMode == 1) {
      rawVal = s.r * 255.0 + s.g * 65280.0;
    } else if (uFormatMode == 2) {
      rawVal = s.r * 255.0 + s.a * 65280.0;
    } else if (uFormatMode == 3) {
      rawVal = s.r * 65535.0;
    } else {
      rawVal = s.r;
    }
    meters = rawVal * uRawToMeters;
  }
  if (meters <= 0.05 || meters > 12.0) {
    gl_FragDepth = 1.0;
  } else {
    // Distance-proportional bias: Quest depth maps are low-res and noisy (~cm per meter),
    // so a fixed 2.5 cm bias makes feet touching the real floor flicker in and out.
    float z = meters + uBiasMeters + meters * 0.04;
    float ndcZ = (uProj22 * (-z) + uProj32) / z;
    gl_FragDepth = clamp(ndcZ * 0.5 + 0.5, 0.0, 1.0);
  }
  fragColor = vec4(0.0);
}
`;
}

export class MrOcclusionManager {
  constructor(THREE, sceneEl, rigEl) {
    this.THREE = THREE;
    this.sceneEl = sceneEl;
    this.rigEl = rigEl;

    this.mode = "depth"; // "depth" | "mesh" | "hands" | "off"
    this.inMr = false;
    this.refSpaceType = "local-floor";

    // Runtime capabilities detected from active XRSession / XRFrame
    this.capabilities = {
      enabledFeatures: [],
      hasHandTracking: false,
      hasDepthSensing: false,
      depthUsage: null, // "gpu-optimized" | "cpu-optimized" | null
      depthFormat: null, // "luminance-alpha" | "float32" | "unsigned-short" | null
      depthLive: false,
      hasMeshDetection: false,
      hasPlaneDetection: false,
      roomMeshCount: 0,
      roomPlaneCount: 0,
    };

    // Per-eye depth state for hardware pre-pass quad
    this._eyeDepth = [null, null]; // [{ texture, isArray, layerIndex, normMat, rawToMeters, formatMode }]
    this._cpuTextures = [null, null];
    this._cpuTexMeta = [null, null];
    this._gpuExtTextures = new WeakMap(); // WebGLTexture -> THREE.ExternalTexture

    // Room mesh & plane depth-only occluders (`XRMesh|XRPlane -> record`)
    this._roomGroup = new THREE.Group();
    this._roomGroup.name = "mr-room-occluders";
    this._roomGroup.visible = false;
    this._roomEntries = new Map();
    this._wireframeUntilMs = 0;

    this._tmpMat4 = new THREE.Matrix4();
    this._tmpPos = new THREE.Vector3();
    this._tmpQuat = new THREE.Quaternion();
    this._tmpScale = new THREE.Vector3();

    this._initDepthQuad();
    this._initRoomMaterials();
    this.sceneEl.object3D.add(this._roomGroup);
  }

  _initDepthQuad() {
    const THREE = this.THREE;
    const makeMat = (isArray) =>
      new THREE.ShaderMaterial({
        glslVersion: THREE.GLSL3,
        vertexShader: DEPTH_VERT_GLSL3,
        fragmentShader: makeDepthFragGlsl3(isArray),
        uniforms: {
          uDepthTex: { value: null },
          uLayerIndex: { value: 0 },
          uNormDepthFromView: { value: new THREE.Matrix4() },
          uRawToMeters: { value: 0.001 },
          uDepthNear: { value: 0.1 },
          uDepthFar: { value: 10.0 },
          uBiasMeters: { value: 0.025 },
          uFormatMode: { value: 0 },
          uProj22: { value: -1.001 },
          uProj32: { value: -0.1 },
        },
        colorWrite: false,
        depthWrite: true,
        depthTest: true,
        depthFunc: THREE.AlwaysDepth,
        side: THREE.DoubleSide,
      });

    this._depthMat2D = makeMat(false);
    this._depthMatArray = makeMat(true);
    this._depthQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this._depthMat2D);
    this._depthQuad.name = "mr-depth-prepass-quad";
    this._depthQuad.frustumCulled = false;
    this._depthQuad.renderOrder = -12; // Before anatomy (1..7) and hand/room occluders (-10)
    this._depthQuad.visible = false;

    this._depthQuad.onBeforeRender = (renderer, _scene, camera) => {
      const xrCam = renderer.xr?.getCamera?.();
      let eyeIdx = 0;
      if (xrCam?.cameras?.length > 1) {
        const idx = xrCam.cameras.indexOf(camera);
        if (idx >= 0) eyeIdx = idx;
      }
      const info = this._eyeDepth[eyeIdx] || this._eyeDepth[0];
      if (!info || !info.texture) return;

      const mat = info.isArray ? this._depthMatArray : this._depthMat2D;
      if (this._depthQuad.material !== mat) {
        this._depthQuad.material = mat;
      }
      mat.uniforms.uDepthTex.value = info.texture;
      if (info.isArray) mat.uniforms.uLayerIndex.value = info.layerIndex || 0;
      mat.uniforms.uNormDepthFromView.value.copy(info.normMat);
      mat.uniforms.uRawToMeters.value = info.rawToMeters;
      mat.uniforms.uDepthNear.value = info.depthNear || 0.1;
      mat.uniforms.uDepthFar.value = info.depthFar || 10.0;
      mat.uniforms.uFormatMode.value = info.formatMode;
      const pe = camera?.projectionMatrix?.elements;
      if (pe) {
        mat.uniforms.uProj22.value = pe[10];
        mat.uniforms.uProj32.value = pe[14];
      }
    };

    this.sceneEl.object3D.add(this._depthQuad);
  }

  _initRoomMaterials() {
    const THREE = this.THREE;
    this._roomOcclMat = new THREE.MeshBasicMaterial({
      colorWrite: false,
      depthWrite: true,
      depthTest: true,
      side: THREE.DoubleSide,
    });
    this._roomWireMat = new THREE.MeshBasicMaterial({
      color: 0x22d3ee,
      wireframe: true,
      transparent: true,
      opacity: 0.45,
      depthTest: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
  }

  setMode(mode) {
    if (ENV_OCCLUSION_MODES.includes(mode)) {
      this.mode = mode;
    }
    this._syncVisibility();
    return this.mode;
  }

  getMode() {
    return this.mode;
  }

  triggerRoomMeshWireframe(durationMs = 3000) {
    this._wireframeUntilMs = performance.now() + Math.max(500, durationMs);
    this._syncVisibility();
  }

  isHandOccluderWanted() {
    if (!this.inMr) return false;
    if (this.mode === "off") return false;
    // Keep lightweight XRHand depth occluders active in "hands", "mesh", or when depth sensing isn't live yet.
    if (this.mode === "depth" && this.capabilities.depthLive) return false;
    return true;
  }

  onEnterXr(isMr, session, refSpaceType = "local-floor") {
    this.inMr = Boolean(isMr);
    this.refSpaceType = refSpaceType || "local-floor";
    this._eyeDepth[0] = null;
    this._eyeDepth[1] = null;
    this._clearRoomEntries();

    const enabled = session?.enabledFeatures ? [...session.enabledFeatures] : [];
    this.capabilities.enabledFeatures = enabled;
    this.capabilities.hasHandTracking = enabled.includes("hand-tracking");
    this.capabilities.hasDepthSensing = enabled.includes("depth-sensing");
    this.capabilities.depthUsage = session?.depthUsage || null;
    this.capabilities.depthFormat = session?.depthDataFormat || null;
    this.capabilities.depthLive = false;
    this.capabilities.hasMeshDetection = enabled.includes("mesh-detection");
    this.capabilities.hasPlaneDetection = enabled.includes("plane-detection");
    this.capabilities.roomMeshCount = 0;
    this.capabilities.roomPlaneCount = 0;

    console.info("[Anatomia Virtualis] XR session entered:", {
      mode: this.inMr ? "immersive-ar" : "immersive-vr",
      refSpaceType: this.refSpaceType,
      enabledFeatures: enabled,
      depthUsage: this.capabilities.depthUsage,
      depthFormat: this.capabilities.depthFormat,
    });

    this._syncVisibility();
  }

  onExitXr() {
    this.inMr = false;
    this.capabilities.depthLive = false;
    this.capabilities.roomMeshCount = 0;
    this.capabilities.roomPlaneCount = 0;
    this._eyeDepth[0] = null;
    this._eyeDepth[1] = null;
    this._wireframeUntilMs = 0;
    this._clearRoomEntries();
    this._syncVisibility();
  }

  _clearRoomEntries() {
    for (const entry of this._roomEntries.values()) {
      this._roomGroup.remove(entry.mesh);
      if (entry.wireMesh) this._roomGroup.remove(entry.wireMesh);
      entry.mesh.geometry.dispose();
    }
    this._roomEntries.clear();
  }

  _syncVisibility() {
    const depthAllowed =
      this.inMr && this.mode === "depth" && this.capabilities.depthLive;
    this._depthQuad.visible = depthAllowed;

    const wireActive = this.inMr && performance.now() < this._wireframeUntilMs;
    const meshAllowed =
      this.inMr &&
      (this.mode === "mesh" ||
        (this.mode === "depth" && !this.capabilities.depthLive) ||
        wireActive);
    this._roomGroup.visible = meshAllowed && this._roomEntries.size > 0;

    for (const entry of this._roomEntries.values()) {
      entry.mesh.visible =
        this.inMr &&
        (this.mode === "mesh" || (this.mode === "depth" && !this.capabilities.depthLive));
      if (entry.wireMesh) {
        entry.wireMesh.visible = wireActive;
      }
    }
  }

  update(xrFrame) {
    if (!this.inMr) return;
    const renderer = this.sceneEl.renderer;
    const session = renderer?.xr?.getSession?.();
    const frame = xrFrame || this.sceneEl.frame || renderer?.xr?.getFrame?.();
    const refSpace = renderer?.xr?.getReferenceSpace?.();
    if (!session || !frame || !refSpace) return;

    if (this.mode === "depth" && this.capabilities.hasDepthSensing) {
      this._updateDepthSensing(renderer, session, frame, refSpace);
    } else {
      this.capabilities.depthLive = false;
    }

    if (this.capabilities.hasMeshDetection || this.capabilities.hasPlaneDetection) {
      this._updateRoomMeshes(frame, refSpace);
    }

    this._syncVisibility();
  }

  _updateDepthSensing(renderer, session, frame, refSpace) {
    const THREE = this.THREE;
    const pose = frame.getViewerPose?.(refSpace);
    if (!pose || !pose.views || pose.views.length === 0) {
      this.capabilities.depthLive = false;
      return;
    }

    const usage = session.depthUsage || this.capabilities.depthUsage;
    const format = session.depthDataFormat || this.capabilities.depthFormat || "luminance-alpha";
    let gotValid = false;

    if (usage === "gpu-optimized") {
      const binding = renderer.xr?.getBinding?.();
      if (binding && typeof binding.getDepthInformation === "function") {
        for (let i = 0; i < Math.min(2, pose.views.length); i++) {
          const dInfo = binding.getDepthInformation(pose.views[i]);
          if (!dInfo || !dInfo.texture) continue;
          let extTex = this._gpuExtTextures.get(dInfo.texture);
          if (!extTex && typeof THREE.ExternalTexture === "function") {
            extTex = new THREE.ExternalTexture(dInfo.texture);
            this._gpuExtTextures.set(dInfo.texture, extTex);
          }
          if (!extTex) continue;
          const normMat = this._eyeDepth[i]?.normMat || new THREE.Matrix4();
          if (dInfo.normDepthBufferFromNormView?.matrix) {
            normMat.fromArray(dInfo.normDepthBufferFromNormView.matrix);
          } else {
            normMat.identity();
          }
          const hasHyperbolic =
            Number.isFinite(dInfo.depthNear) &&
            dInfo.depthNear > 0 &&
            !(Number.isFinite(dInfo.rawValueToMeters) && dInfo.rawValueToMeters > 0 && dInfo.rawValueToMeters < 0.5);
          const formatMode = hasHyperbolic
            ? Number.isFinite(dInfo.depthFar) && dInfo.depthFar > dInfo.depthNear
              ? 4
              : 5
            : format === "float32"
              ? 0
              : format === "luminance-alpha"
                ? 2
                : 3;
          this._eyeDepth[i] = {
            texture: extTex,
            isArray: dInfo.textureType === "texture-array",
            layerIndex: dInfo.imageIndex ?? i,
            normMat,
            rawToMeters: dInfo.rawValueToMeters || 0.001,
            depthNear: dInfo.depthNear || 0.1,
            depthFar: Number.isFinite(dInfo.depthFar) ? dInfo.depthFar : 0,
            formatMode,
          };
          gotValid = true;
        }
      }
    } else if (typeof frame.getDepthInformation === "function") {
      const isFloat = format === "float32";
      const formatMode = isFloat ? 0 : 1; // 1 = CPU RG8 luminance-alpha
      for (let i = 0; i < Math.min(2, pose.views.length); i++) {
        const dInfo = frame.getDepthInformation(pose.views[i]);
        if (!dInfo || !dInfo.data || !dInfo.width || !dInfo.height) continue;
        const w = dInfo.width;
        const h = dInfo.height;
        const meta = this._cpuTexMeta[i];
        let tex = this._cpuTextures[i];
        if (!tex || !meta || meta.w !== w || meta.h !== h || meta.isFloat !== isFloat) {
          tex?.dispose();
          const buf = isFloat ? new Float32Array(dInfo.data) : new Uint8Array(dInfo.data);
          tex = new THREE.DataTexture(
            buf,
            w,
            h,
            isFloat ? THREE.RedFormat : THREE.RGFormat,
            isFloat ? THREE.FloatType : THREE.UnsignedByteType
          );
          tex.minFilter = THREE.LinearFilter;
          tex.magFilter = THREE.LinearFilter;
          tex.generateMipmaps = false;
          tex.needsUpdate = true;
          this._cpuTextures[i] = tex;
          this._cpuTexMeta[i] = { w, h, isFloat };
        } else {
          const dst = tex.image.data;
          const src = isFloat ? new Float32Array(dInfo.data) : new Uint8Array(dInfo.data);
          if (dst.length === src.length) dst.set(src);
          tex.needsUpdate = true;
        }
        const normMat = this._eyeDepth[i]?.normMat || new THREE.Matrix4();
        if (dInfo.normDepthBufferFromNormView?.matrix) {
          normMat.fromArray(dInfo.normDepthBufferFromNormView.matrix);
        } else {
          normMat.identity();
        }
        this._eyeDepth[i] = {
          texture: tex,
          isArray: false,
          layerIndex: 0,
          normMat,
          rawToMeters: dInfo.rawValueToMeters || 0.001,
          formatMode,
        };
        gotValid = true;
      }
    }

    this.capabilities.depthLive = gotValid;
  }

  _updateRoomMeshes(frame, refSpace) {
    const THREE = this.THREE;
    for (const entry of this._roomEntries.values()) {
      entry.seen = false;
    }

    const rigWorldMat = this.rigEl?.object3D?.matrixWorld || null;
    if (this.rigEl?.object3D) this.rigEl.object3D.updateMatrixWorld(true);

    let meshCount = 0;
    let planeCount = 0;

    const processObject = (xrObj, isPlane) => {
      const space = isPlane ? xrObj.planeSpace : xrObj.meshSpace;
      if (!space) return;
      const pose = frame.getPose(space, refSpace);
      if (!pose) return;

      let entry = this._roomEntries.get(xrObj);
      const changed = !entry || entry.lastChangedTime < xrObj.lastChangedTime;

      if (changed) {
        const geo = new THREE.BufferGeometry();
        if (isPlane && xrObj.polygon?.length >= 3) {
          const verts = new Float32Array(xrObj.polygon.length * 3);
          const idx = [];
          for (let i = 0; i < xrObj.polygon.length; i++) {
            const pt = xrObj.polygon[i];
            verts[i * 3] = pt.x;
            verts[i * 3 + 1] = pt.y;
            verts[i * 3 + 2] = pt.z;
            if (i >= 2) idx.push(0, i - 1, i);
          }
          geo.setAttribute("position", new THREE.BufferAttribute(verts, 3));
          geo.setIndex(idx);
        } else if (!isPlane && xrObj.vertices?.length && xrObj.indices?.length) {
          geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(xrObj.vertices), 3));
          geo.setIndex(new THREE.BufferAttribute(new Uint32Array(xrObj.indices), 1));
        } else {
          geo.dispose();
          return;
        }

        if (!entry) {
          const mesh = new THREE.Mesh(geo, this._roomOcclMat);
          mesh.renderOrder = -10;
          mesh.frustumCulled = false;
          const wireMesh = new THREE.Mesh(geo, this._roomWireMat);
          wireMesh.renderOrder = 90;
          wireMesh.frustumCulled = false;
          wireMesh.visible = false;
          this._roomGroup.add(mesh);
          this._roomGroup.add(wireMesh);
          entry = { mesh, wireMesh, lastChangedTime: xrObj.lastChangedTime, seen: true };
          this._roomEntries.set(xrObj, entry);
        } else {
          entry.mesh.geometry.dispose();
          entry.mesh.geometry = geo;
          entry.wireMesh.geometry = geo;
          entry.lastChangedTime = xrObj.lastChangedTime;
        }
      }

      entry.seen = true;
      this._tmpMat4.fromArray(pose.transform.matrix);
      if (rigWorldMat) this._tmpMat4.premultiply(rigWorldMat);
      this._tmpMat4.decompose(this._tmpPos, this._tmpQuat, this._tmpScale);
      entry.mesh.position.copy(this._tmpPos);
      entry.mesh.quaternion.copy(this._tmpQuat);
      entry.mesh.scale.copy(this._tmpScale);
      entry.wireMesh.position.copy(this._tmpPos);
      entry.wireMesh.quaternion.copy(this._tmpQuat);
      entry.wireMesh.scale.copy(this._tmpScale);

      if (isPlane) planeCount++;
      else meshCount++;
    };

    if (frame.detectedMeshes) {
      for (const m of frame.detectedMeshes) processObject(m, false);
    }
    if (frame.detectedPlanes) {
      for (const p of frame.detectedPlanes) processObject(p, true);
    }

    for (const [key, entry] of this._roomEntries.entries()) {
      if (!entry.seen) {
        this._roomGroup.remove(entry.mesh);
        this._roomGroup.remove(entry.wireMesh);
        entry.mesh.geometry.dispose();
        this._roomEntries.delete(key);
      }
    }

    this.capabilities.roomMeshCount = meshCount;
    this.capabilities.roomPlaneCount = planeCount;
  }

  /** True once WebXR room mesh/planes have been received for this MR session. */
  hasRoomGeometry() {
    return this.inMr && this._roomEntries.size > 0;
  }

  /**
   * Horizontal clearance (meters) from world-space `origin` along yaw `yawRad` to the nearest
   * detected room mesh/plane, probed at knee, hip, and chest height above `floorY`.
   * Returns `Infinity` when no room geometry is available or nothing is hit within `maxM`.
   */
  horizontalClearance(origin, yawRad, floorY = 0, maxM = 6) {
    if (!this.hasRoomGeometry()) return Infinity;
    const THREE = this.THREE;
    if (!this._clearRay) this._clearRay = new THREE.Raycaster();
    const ray = this._clearRay;
    ray.near = 0;
    ray.far = maxM;
    const dir = new THREE.Vector3(-Math.sin(yawRad), 0, -Math.cos(yawRad));
    const meshes = [];
    for (const entry of this._roomEntries.values()) {
      entry.mesh.updateMatrixWorld(true);
      meshes.push(entry.mesh);
    }
    let nearest = Infinity;
    const hits = [];
    for (const h of [0.4, 0.9, 1.4]) {
      ray.set(new THREE.Vector3(origin[0], floorY + h, origin[2]), dir);
      for (const mesh of meshes) {
        hits.length = 0;
        mesh.raycast(ray, hits);
        for (const hit of hits) {
          if (hit.distance > 0.05 && hit.distance < nearest) nearest = hit.distance;
        }
      }
    }
    return nearest;
  }

  /**
   * Live runtime diagnostic summary displayed on the right VR/MR telemetry panel (`info`).
   */
  getDiagnostics(vrHands = null, anatomyScene = null) {
    const c = this.capabilities;
    const trackedHands =
      (vrHands?.activeHands?.left ? 1 : 0) + (vrHands?.activeHands?.right ? 1 : 0);
    const handsText = !c.hasHandTracking && trackedHands === 0
      ? "UNSUPPORTED"
      : trackedHands > 0
        ? `ACTIVE (${trackedHands})`
        : "IDLE (0)";

    let depthText = "UNSUPPORTED";
    if (this.mode === "off") {
      depthText = "OFF";
    } else if (c.hasDepthSensing) {
      if (c.depthLive) {
        depthText = c.depthUsage === "gpu-optimized" ? "GPU" : "CPU";
      } else {
        depthText = this.mode === "depth" ? "WAIT" : "OFF";
      }
    }

    const totalRoom = c.roomMeshCount + c.roomPlaneCount;
    const roomMeshText =
      c.hasMeshDetection || c.hasPlaneDetection
        ? `${totalRoom} meshes`
        : "UNSUPPORTED";

    const heightM = anatomyScene?.getStandingHeightMeters?.() ?? 1.75;
    const floorTrimCm = Math.round((anatomyScene?.getFloorYOffset?.() ?? 0) * 100);

    const refSpaceLabel = c.enabledFeatures.includes("unbounded")
      ? `${this.refSpaceType}+unb`
      : this.refSpaceType;

    return {
      handsText,
      depthText,
      roomMeshText,
      refSpace: refSpaceLabel,
      heightM,
      floorTrimCm,
      mode: this.mode,
      enabledFeatures: c.enabledFeatures,
    };
  }
}
