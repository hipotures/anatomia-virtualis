// A-Frame 1.8.0 / Three.js r184 GPU-batched anatomy renderer (`THREE.BatchedMesh`),
// desktop orbit/pan/zoom camera rig, clipping plane, ghosting, and `batchId` raycast picking.

import {
  collectDrilldownSet,
  collectLocalExplodeSet,
  computeBodyPoseTransform,
  computeClippingPlane,
  computeDrilldownFraming,
  computeDynamicSpreadOffsets,
  computeFreehandClippingPlane,
  computeStructureOffset,
  computeSystemSpreadOffset,
  isStructureVisible,
} from "./dissection.js";
import { DissectionHistory } from "./dissection-history.js";
import {
  createTissueBatchedMaterial,
  createTissuePaletteTexture,
  paletteModeIndex,
} from "./materials.js";
import { AnatomyPicker } from "./picking.js";
import { TheatrumAnatomicum } from "./theatrum.js";

const COLOR_WHITE = 0xffffff;
const COLOR_HOVER = 0x5eead4; // Crisp retro-tech teal hover sentinel
const COLOR_SELECT = 0x22d3ee; // High-contrast cyan selection sentinel (triggers cyan Fresnel rim)

export class AnatomyScene {
  constructor(sceneEl, callbacks = {}) {
    this.sceneEl = sceneEl;
    this.callbacks = callbacks;
    this.THREE = window.AFRAME.THREE;

    this.rootGroup = new this.THREE.Group();
    this.rootGroup.name = "anatomy-root";

    this.systems = new Map(); // systemId -> system runtime record
    this.structuresById = new Map();
    this.systemOrder = [];

    this.state = {
      mode: "assembled", // "assembled" | "radial" | "spread" | "local_explode" | "drilldown"
      explodeFactor: 0,
      spreadLayout: "gallery", // "gallery" | "carousel"
      carouselSystemId: null,
      systemVisible: new Map(),
      hiddenIds: new Set(),
      lockedIds: new Set(),
      isolatedId: null,
      drilldownRootId: null,
      drilldownIds: null,
      drilldownHideOthers: true,
      localExplode: null, // { anchorId, ids: Set, center: [x,y,z] }
      maxDissectionLayer: 6,
      peelingMode: false,
      organGrabMode: false,
      bodyPose: "standing", // "standing" | "supine" | "prone"
      examMode: false,
      ghostOthers: false,
      visualMode: "normal", // "normal" | "ghost_skeleton" | "xray"
      selectedId: null,
      hoveredId: null,
      clipAxis: "off", // "off" | "x" | "y" | "z" | "freehand"
      clipPos: 0.5,
      clipFlip: false,
      clipFrozen: false,
      passthroughActive: false,
      environment: "studio", // "studio" | "theatrum"
      palette: "realistic", // "realistic" | "atlas" | "system"
      showFascia: false, // Hide deep fascia envelopes by default to reveal red muscles + cream tendons
    };

    // Direct organ grab overrides (`structureId -> { matrix: THREE.Matrix4, space: "world" | "body" }`)
    this.detachedTransforms = new Map();
    this._returnAnims = new Map(); // structureId -> { startMs, durationMs, fromPos, fromQuat, fromScale }
    this.history = new DissectionHistory(100);
    this._systemBaseWidths = new Map(); // systemId -> width in meters
    this._liveSpreadOffsets = new Map(); // systemId -> [dx, dy, dz]
    this.guideLines = null;

    // Shared real-time sectioning plane across all anatomical materials.
    this.clipPlane = new this.THREE.Plane(new this.THREE.Vector3(0, 0, -1), 100);
    this.clipHelper = null;
    this.studioGrid = null;
    this.contactShadow = null;
    this.theatrum = null;
    this.pinMarker = null;
    this.pinnedStructureId = null;

    // Dedicated single-mesh highlight overlay used in Ghost Others mode so the
    // selected structure stays crisp and solid while its owning system turns translucent.
    this.focusOverlayMesh = null;
    this.focusOverlayMat = new this.THREE.MeshStandardMaterial({
      color: COLOR_SELECT,
      roughness: 0.42,
      metalness: 0.08,
      side: this.THREE.DoubleSide,
      clippingPlanes: [],
    });

    // Desktop orbit camera state (spherical coords around target in meters).
    this.orbit = {
      target: new this.THREE.Vector3(0, 0.88, 0),
      goalTarget: new this.THREE.Vector3(0, 0.88, 0),
      yaw: 0.0,
      goalYaw: 0.0,
      pitch: 0.08,
      goalPitch: 0.08,
      distance: 2.45,
      goalDistance: 2.45,
      dragging: false,
      panning: false,
      downX: 0,
      downY: 0,
      lastX: 0,
      lastY: 0,
      movedDist: 0,
    };

    this.raycaster = new this.THREE.Raycaster();
    this.picker = new AnatomyPicker(this.THREE);
    this.pointerNdc = new this.THREE.Vector2();
    this._tempMatrix = new this.THREE.Matrix4();
    this._lookMat = new this.THREE.Matrix4();
    this._upVec = new this.THREE.Vector3(0, 1, 0);
    this._tempColor = new this.THREE.Color();
    this._lastHoverCheck = 0;

    this.telemetry = {
      fps: 0,
      frameMs: 0,
      p50FrameMs: 0,
      p95FrameMs: 0,
      p99FrameMs: 0,
      longFrameCount: 0,
      drawCalls: 0,
      triangles: 0,
      backend: "WebGL2",
      multiDrawSupported: false,
      gpuRenderer: "",
      pixelRatio: 1,
      bufferWidth: 0,
      bufferHeight: 0,
      foveation: null,
      shaderQuality: 1,
      scaleFactor: 1.0,
      pickMsP95: 0,
    };
    this._shaderQualityUniform = { value: 1.0 };
    this._tissueUniforms = {
      paletteTex: { value: createTissuePaletteTexture(this.THREE) },
      paletteMode: { value: paletteModeIndex("realistic") },
      shaderQuality: this._shaderQualityUniform,
      aoStrength: { value: 0.72 },
      curvStrength: { value: 0.65 },
    };
    this._fpsFrames = 0;
    this._fpsWindowStart = performance.now();
    this._frameIntervals = [];
    this._frameDriverBound = false;
    this._lastFrameTime = performance.now();
    this._keys = new Set();
    this._tmpWorldMat = new this.THREE.Matrix4();
    this._tmpInstMat = new this.THREE.Matrix4();
    this._tmpVec3 = new this.THREE.Vector3();

    // Smooth animated dissection transition state
    this._dissectionAnim = null; // { startMs, durationMs, fromFactor, toFactor, activeMode, endMode }
  }

  init() {
    const THREE = this.THREE;
    const renderer = this.sceneEl.renderer;
    renderer.localClippingEnabled = true;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.06;

    const gl = renderer.getContext();
    this.telemetry.backend = renderer.capabilities?.isWebGL2 ? "WebGL2" : "WebGL1";
    this.telemetry.multiDrawSupported = Boolean(gl && gl.getExtension("WEBGL_multi_draw"));
    if (gl) {
      const dbg = gl.getExtension("WEBGL_debug_renderer_info");
      const rawGpu = dbg
        ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)
        : gl.getParameter(gl.RENDERER);
      this.telemetry.gpuRenderer = String(rawGpu || "").slice(0, 64);
    }

    const worldEl = document.getElementById("world");
    worldEl.object3D.add(this.rootGroup);

    this._setupLightingAndStudio();
    this.theatrum = new TheatrumAnatomicum(this.THREE);
    worldEl.object3D.add(this.theatrum.group);
    this._setupClipHelper();
    this._setupPinMarker();
    this._setupGuideLines();
    this._applyDesktopCamera();
    this._bindPointerControls();
    this._registerTickLoop();
  }

  _setupLightingAndStudio() {
    const THREE = this.THREE;
    const lights = new THREE.Group();
    lights.name = "studio-lights";

    const hemi = new THREE.HemisphereLight(0xdce8f8, 0x1c1815, 0.64);
    lights.add(hemi);

    // Sculptural 3-point medical atlas rig: warm key, cool surgical fill, crisp back rim.
    const key = new THREE.DirectionalLight(0xfff1de, 1.55);
    key.position.set(2.4, 3.4, 2.9);
    lights.add(key);

    const fill = new THREE.DirectionalLight(0x7baad8, 0.56);
    fill.position.set(-2.8, 1.6, 1.4);
    lights.add(fill);

    const rim = new THREE.DirectionalLight(0xdcecff, 0.88);
    rim.position.set(-0.3, 2.7, -3.1);
    lights.add(rim);

    // Subtle technical reference floor grid at y = 0 (meters); hidden in MR passthrough.
    const grid = new THREE.GridHelper(3.2, 16, 0x2b4360, 0x132030);
    grid.position.y = 0;
    grid.material.transparent = true;
    grid.material.opacity = 0.55;
    this.studioGrid = grid;
    lights.add(grid);

    // Subtle radial contact shadow under feet (grounds 1:1 standing figure in Studio & Theatrum;
    // automatically hidden in MR passthrough, Explode/Spread, or when lifted off the floor).
    const shCanvas = document.createElement("canvas");
    shCanvas.width = 128;
    shCanvas.height = 128;
    const sCtx = shCanvas.getContext("2d");
    const grad = sCtx.createRadialGradient(64, 64, 6, 64, 64, 60);
    grad.addColorStop(0, "rgba(0, 0, 0, 0.52)");
    grad.addColorStop(0.55, "rgba(0, 0, 0, 0.22)");
    grad.addColorStop(1, "rgba(0, 0, 0, 0.0)");
    sCtx.fillStyle = grad;
    sCtx.fillRect(0, 0, 128, 128);
    const shTex = new THREE.CanvasTexture(shCanvas);
    const shGeo = new THREE.PlaneGeometry(0.92, 0.72);
    shGeo.rotateX(-Math.PI / 2);
    const shMesh = new THREE.Mesh(
      shGeo,
      new THREE.MeshBasicMaterial({
        map: shTex,
        transparent: true,
        depthWrite: false,
      })
    );
    shMesh.position.set(0, 0.002, 0);
    shMesh.renderOrder = 1;
    this.contactShadow = shMesh;
    lights.add(shMesh);

    const worldEl = document.getElementById("world");
    worldEl.object3D.add(lights);
  }

  _syncContactShadow() {
    if (!this.contactShadow) return;
    const rp = this.rootGroup.position;
    const sc = this.rootGroup.scale.x;
    const show =
      !this.state.passthroughActive &&
      this.state.explodeFactor <= 0.02 &&
      Math.abs(rp.y) < 0.05 &&
      Math.abs(this.rootGroup.rotation.x) < 0.1 &&
      Math.abs(this.rootGroup.rotation.z) < 0.1;
    this.contactShadow.visible = show;
    if (show) {
      this.contactShadow.position.set(rp.x, 0.002, rp.z);
      this.contactShadow.scale.setScalar(sc);
    }
  }

  _setupClipHelper() {
    const THREE = this.THREE;
    const group = new THREE.Group();
    const geo = new THREE.PlaneGeometry(0.95, 0.95);
    const edges = new THREE.EdgesGeometry(geo);
    const frame = new THREE.LineSegments(
      edges,
      new THREE.LineBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.9,
      })
    );
    const fill = new THREE.Mesh(
      geo,
      new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.08,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    group.add(frame, fill);
    group.visible = false;
    group.renderOrder = 25;
    this.clipHelper = group;
    // Attach clipHelper to world scene root so freehand controller world poses match 1:1.
    const worldEl = document.getElementById("world");
    worldEl.object3D.add(this.clipHelper);
  }

  _setupPinMarker() {
    const THREE = this.THREE;
    const group = new THREE.Group();
    group.name = "quiz-pin-marker";

    // High-contrast 3D anatomical exam pin (needle + amber/red pinhead) with depthTest: true
    // so nearer VR spatial panels cleanly occlude pins physically behind them.
    const needle = new THREE.Mesh(
      new THREE.CylinderGeometry(0.0022, 0.0008, 0.12, 10),
      new THREE.MeshBasicMaterial({ color: 0xfef3c7, depthTest: true, depthWrite: true })
    );
    needle.position.y = 0.06;

    const head = new THREE.Mesh(
      new THREE.SphereGeometry(0.015, 16, 16),
      new THREE.MeshBasicMaterial({
        color: 0xef4444,
        depthTest: true,
        depthWrite: true,
        toneMapped: false,
      })
    );
    head.position.y = 0.125;

    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(0.022, 0.0025, 8, 24),
      new THREE.MeshBasicMaterial({
        color: 0xf59e0b,
        depthTest: true,
        depthWrite: true,
        toneMapped: false,
      })
    );
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.005;

    group.add(needle, head, ring);
    group.visible = false;
    group.renderOrder = 16;
    this.pinMarker = group;
    this.rootGroup.add(group);
  }

  _setupGuideLines() {
    const THREE = this.THREE;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(6), 3));
    const mat = new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.58,
      depthWrite: false,
    });
    const lines = new THREE.LineSegments(geo, mat);
    lines.name = "dissection-guide-lines";
    lines.visible = false;
    lines.frustumCulled = false;
    lines.renderOrder = 12;
    this.guideLines = lines;
    this.rootGroup.add(lines);
  }

  _syncGuideLines() {
    if (!this.guideLines) return;
    const segments = [];
    const invRoot = this._tmpWorldMat.copy(this.rootGroup.matrixWorld).invert();
    const cHome = this._tmpVec3;
    const cLive = new this.THREE.Vector3();

    // 1. Guide lines for any detached / pulled-out organs
    for (const [structId, entry] of this.detachedTransforms.entries()) {
      const s = this.structuresById.get(structId);
      if (!s || !isStructureVisible(s, this.state)) continue;
      cHome.set(s.centroid[0], s.centroid[1], s.centroid[2]);
      if (entry.space === "world") {
        this._tmpInstMat.multiplyMatrices(invRoot, entry.matrix);
        cLive.copy(cHome).applyMatrix4(this._tmpInstMat);
      } else {
        cLive.copy(cHome).applyMatrix4(entry.matrix);
      }
      if (cHome.distanceToSquared(cLive) > 1e-4) {
        segments.push(cHome.x, cHome.y, cHome.z, cLive.x, cLive.y, cLive.z);
      }
    }

    // 2. Guide lines for Local Explode cluster
    if (this.state.mode === "local_explode" && this.state.explodeFactor > 0.02 && this.state.localExplode?.ids) {
      for (const structId of this.state.localExplode.ids) {
        if (this.detachedTransforms.has(structId)) continue;
        const s = this.structuresById.get(structId);
        if (!s || !isStructureVisible(s, this.state)) continue;
        const off = computeStructureOffset(
          s,
          "local_explode",
          this.state.explodeFactor,
          [0, 0, 0],
          null,
          this.state.localExplode
        );
        if (off[0] * off[0] + off[1] * off[1] + off[2] * off[2] > 1e-4) {
          segments.push(
            s.centroid[0],
            s.centroid[1],
            s.centroid[2],
            s.centroid[0] + off[0],
            s.centroid[1] + off[1],
            s.centroid[2] + off[2]
          );
        }
      }
    }

    if (segments.length === 0) {
      this.guideLines.visible = false;
      return;
    }

    this.guideLines.geometry.dispose();
    const geo = new this.THREE.BufferGeometry();
    geo.setAttribute("position", new this.THREE.BufferAttribute(new Float32Array(segments), 3));
    this.guideLines.geometry = geo;
    this.guideLines.visible = true;
  }

  setPinTarget(structureId, { ghostOthers = false } = {}) {
    this.pinnedStructureId = structureId;
    if (structureId === null || structureId === undefined) {
      if (this.pinMarker) this.pinMarker.visible = false;
      return;
    }
    const s = this.structuresById.get(structureId);
    if (!s || !this.pinMarker) return;
    if (ghostOthers) {
      this.state.selectedId = structureId;
      this.state.ghostOthers = true;
      this.applyVisibilityAndHighlights();
    }
    this._syncPinPosition();
    this.pinMarker.visible = true;
  }

  clearPin() {
    this.pinnedStructureId = null;
    if (this.pinMarker) this.pinMarker.visible = false;
  }

  _syncPinPosition() {
    if (this.pinnedStructureId === null || !this.pinMarker) return;
    const s = this.structuresById.get(this.pinnedStructureId);
    if (!s) return;
    const off = this.getStructureWorldOffset(s.id);
    const rec = this.systems.get(s.system_id);
    const activeLod = rec?.loadedLod || "lod1";
    const anchors =
      s.pin_anchors?.[activeLod] ||
      s.pin_anchors?.lod1 ||
      s.pin_anchors?.lod0 ||
      null;

    if (anchors && anchors.length > 0) {
      // Pick the surface anchor whose normal best faces the active camera.
      const camObj =
        this.sceneEl.camera || document.getElementById("cam")?.object3D || null;
      let chosen = anchors[0];
      if (camObj && anchors.length > 1) {
        const camPos = new this.THREE.Vector3();
        camObj.getWorldPosition(camPos);
        let bestDot = -Infinity;
        for (const a of anchors) {
          const ax = a.position[0] + off[0];
          const ay = a.position[1] + off[1];
          const az = a.position[2] + off[2];
          const vx = camPos.x - ax;
          const vy = camPos.y - ay;
          const vz = camPos.z - az;
          const vlen = Math.hypot(vx, vy, vz) || 1;
          const dot =
            (a.normal[0] * vx + a.normal[1] * vy + a.normal[2] * vz) / vlen;
          if (dot > bestDot) {
            bestDot = dot;
            chosen = a;
          }
        }
      }
      this.pinMarker.position.set(
        chosen.position[0] + off[0],
        chosen.position[1] + off[1],
        chosen.position[2] + off[2]
      );
      const nVec = new this.THREE.Vector3(
        chosen.normal[0],
        chosen.normal[1],
        chosen.normal[2]
      ).normalize();
      this.pinMarker.quaternion.setFromUnitVectors(this._upVec, nVec);
      return;
    }

    // Legacy v1 manifest fallback
    this.pinMarker.position.set(
      s.centroid[0] + off[0],
      s.bbox_max[1] + off[1],
      s.centroid[2] + off[2]
    );
    this.pinMarker.quaternion.identity();
  }

  _bindPointerControls() {
    const canvas = this.sceneEl.canvas;
    if (!canvas) return;

    canvas.addEventListener("contextmenu", (e) => e.preventDefault());

    canvas.addEventListener("pointerdown", (e) => {
      if (this._dissectionAnim) this._dissectionAnim.frameDesktop = false;
      this.orbit.dragging = true;
      this.orbit.panning = e.button === 2 || e.shiftKey;
      this.orbit.downX = e.clientX;
      this.orbit.downY = e.clientY;
      this.orbit.lastX = e.clientX;
      this.orbit.lastY = e.clientY;
      this.orbit.movedDist = 0;
      canvas.setPointerCapture?.(e.pointerId);
    });

    canvas.addEventListener("pointermove", (e) => {
      if (this.orbit.dragging) {
        const dx = e.clientX - this.orbit.lastX;
        const dy = e.clientY - this.orbit.lastY;
        this.orbit.lastX = e.clientX;
        this.orbit.lastY = e.clientY;
        this.orbit.movedDist += Math.hypot(dx, dy);

        if (this.orbit.panning) {
          const panSpeed = this.orbit.distance * 0.0014;
          const rightX = Math.cos(this.orbit.goalYaw);
          const rightZ = -Math.sin(this.orbit.goalYaw);
          this.orbit.goalTarget.x -= dx * panSpeed * rightX;
          this.orbit.goalTarget.z -= dx * panSpeed * rightZ;
          this.orbit.goalTarget.y += dy * panSpeed;
        } else {
          this.orbit.goalYaw -= dx * 0.0065;
          this.orbit.goalPitch = Math.max(
            -1.35,
            Math.min(1.35, this.orbit.goalPitch + dy * 0.0065)
          );
        }
        return;
      }

      const now = performance.now();
      if (now - this._lastHoverCheck >= 32) {
        this._lastHoverCheck = now;
        if (this.state.examMode) {
          if (this.state.hoveredId !== null) this.setHovered(null, null);
          return;
        }
        const hitId = this._pickAtClientPos(e.clientX, e.clientY);
        if (hitId !== this.state.hoveredId) {
          this.setHovered(hitId, { x: e.clientX, y: e.clientY });
        } else if (hitId !== null) {
          this.callbacks.onHoverMove?.(hitId, { x: e.clientX, y: e.clientY });
        }
      }
    });

    canvas.addEventListener("pointerup", (e) => {
      const wasClick = this.orbit.dragging && this.orbit.movedDist < 5 && e.button === 0;
      this.orbit.dragging = false;
      this.orbit.panning = false;
      if (wasClick) {
        const hitId = this._pickAtClientPos(e.clientX, e.clientY);
        if (this.state.peelingMode && !this.state.examMode && hitId !== null) {
          this.peelStructure(hitId);
        } else {
          this.selectStructure(hitId);
        }
      }
    });

    canvas.addEventListener("dblclick", (e) => {
      const hitId = this._pickAtClientPos(e.clientX, e.clientY);
      if (hitId !== null) {
        this.selectStructure(hitId, { focusCamera: true });
      }
    });

    canvas.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        if (this._dissectionAnim) this._dissectionAnim.frameDesktop = false;
        const scale = Math.exp(e.deltaY * 0.0011);
        this.orbit.goalDistance = Math.max(0.25, Math.min(7.5, this.orbit.goalDistance * scale));
      },
      { passive: false }
    );

    window.addEventListener("keydown", (e) => {
      if (e.target && ["INPUT", "SELECT", "TEXTAREA"].includes(e.target.tagName)) return;
      this._keys.add(e.code);
    });
    window.addEventListener("keyup", (e) => {
      this._keys.delete(e.code);
    });
    window.addEventListener("blur", () => {
      this._keys.clear();
    });
  }

  _applyDesktopCamera() {
    if (this.sceneEl.is("vr-mode") || this.state.passthroughActive) return;
    const camEl = document.getElementById("cam");
    if (!camEl?.object3D) return;

    const cp = Math.cos(this.orbit.pitch);
    const cx = this.orbit.target.x + this.orbit.distance * cp * Math.sin(this.orbit.yaw);
    const cy = this.orbit.target.y + this.orbit.distance * Math.sin(this.orbit.pitch);
    const cz = this.orbit.target.z + this.orbit.distance * cp * Math.cos(this.orbit.yaw);

    // Note: camEl.object3D is a THREE.Group (not a THREE.Camera), so Object3D.lookAt()
    // would point +Z toward the target and turn the child PerspectiveCamera (-Z) 180° away.
    // Matrix4.lookAt(eye, target, up) produces the proper camera-facing (-Z) orientation.
    camEl.object3D.position.set(cx, cy, cz);
    this._lookMat.lookAt(camEl.object3D.position, this.orbit.target, this._upVec);
    camEl.object3D.quaternion.setFromRotationMatrix(this._lookMat);
    this.telemetry.scaleFactor = Number((2.45 / this.orbit.distance).toFixed(2));
  }

  _registerTickLoop() {
    const self = this;
    const AFRAME = window.AFRAME;
    const compName = "av-frame-driver";

    if (AFRAME && !AFRAME.components[compName]) {
      AFRAME.registerComponent(compName, {
        tick(time, timeDelta) {
          this.el._avSceneDriver?.onTick(time, timeDelta);
        },
        tock() {
          this.el._avSceneDriver?.onTock();
        },
      });
    }

    this.sceneEl._avSceneDriver = {
      onTick: (_time, timeDelta) => self._stepFrame(timeDelta),
      onTock: () => self._capturePostRenderTelemetry(),
    };
    if (!this._frameDriverBound) {
      this._frameDriverBound = true;
      this.sceneEl.setAttribute(compName, "");
    }

    window.addEventListener("visibilitychange", () => {
      if (!document.hidden) {
        self.resetTelemetryWindow();
      }
    });
  }

  resetTelemetryWindow() {
    this._fpsFrames = 0;
    this._fpsWindowStart = performance.now();
    this._frameIntervals.length = 0;
    this._lastFrameTime = performance.now();
  }

  setShaderQuality(level) {
    const q = level >= 0.5 ? 1.0 : 0.0;
    this._shaderQualityUniform.value = q;
    this.telemetry.shaderQuality = q;
  }

  _stepFrame(aframeDeltaMs) {
    const now = performance.now();
    const rawDtMs =
      Number.isFinite(aframeDeltaMs) && aframeDeltaMs > 0 && aframeDeltaMs < 500
        ? aframeDeltaMs
        : Math.max(0.1, now - this._lastFrameTime);
    this._lastFrameTime = now;
    // Clamp only physics/camera dt; preserve rawDtMs for honest cadence telemetry.
    const dt = Math.min(0.1, rawDtMs / 1000);

    // Step smooth animated dissection transition (ease-in-out cubic)
    if (this._dissectionAnim) {
      const anim = this._dissectionAnim;
      const rawT = Math.min(1, (now - anim.startMs) / Math.max(1, anim.durationMs));
      const eased =
        rawT < 0.5 ? 4 * rawT * rawT * rawT : 1 - Math.pow(-2 * rawT + 2, 3) / 2;
      const curFactor = anim.fromFactor + (anim.toFactor - anim.fromFactor) * eased;
      this.state.mode = rawT >= 1 ? anim.endMode : anim.activeMode;
      this.state.explodeFactor = rawT >= 1 ? anim.toFactor : curFactor;
      this.applyDissectionState();
      if (anim.frameDesktop) {
        if (anim.isReassembling) {
          // Stay framed wide while body collapses, gliding smoothly closer as pieces converge.
          const camFactor = rawT >= 1 ? 0 : Math.pow(Math.max(0, curFactor), 0.72);
          this._frameDesktopForDissection(
            rawT >= 1 ? "assembled" : anim.activeMode,
            camFactor,
            { allowZoomIn: true }
          );
        } else {
          // Gently lead expansion so exploding parts stay comfortably inside the viewport.
          const camFactor =
            anim.fromFactor + (anim.toFactor - anim.fromFactor) * Math.min(1, eased * 1.25);
          this._frameDesktopForDissection(anim.activeMode, camFactor, { allowZoomIn: false });
        }
      }
      this.callbacks.onDissectionProgress?.(this.state.mode, this.state.explodeFactor);
      if (rawT >= 1) {
        this._dissectionAnim = null;
      }
    }

    // Step smooth Return-to-Body animations for detached organs
    if (this._returnAnims.size > 0) {
      const invRoot = this._tmpWorldMat.copy(this.rootGroup.matrixWorld).invert();
      const targetPos = new this.THREE.Vector3();
      const targetQuat = new this.THREE.Quaternion();
      const targetScale = new this.THREE.Vector3(1, 1, 1);
      const curPos = new this.THREE.Vector3();
      const curQuat = new this.THREE.Quaternion();
      const curScale = new this.THREE.Vector3();
      let changed = false;

      for (const [structId, anim] of [...this._returnAnims.entries()]) {
        const rawT = Math.min(1, (now - anim.startMs) / Math.max(1, anim.durationMs));
        const eased = 1 - Math.pow(1 - rawT, 3);
        const s = this.structuresById.get(structId);
        const sysOff = s ? this._liveSpreadOffsets.get(s.system_id) || [0, 0, 0] : [0, 0, 0];
        const baseOff = s
          ? computeStructureOffset(
              s,
              this.state.mode,
              this.state.explodeFactor,
              sysOff,
              this.state.drilldownIds,
              this.state.localExplode
            )
          : [0, 0, 0];
        const radialLiftY = this.state.mode === "radial" ? 0.68 * this.state.explodeFactor : 0;
        targetPos.set(baseOff[0], baseOff[1] + radialLiftY, baseOff[2]);
        targetQuat.identity();
        if (rawT >= 1) {
          this._returnAnims.delete(structId);
          this.detachedTransforms.delete(structId);
        } else {
          curPos.lerpVectors(anim.fromPos, targetPos, eased);
          curQuat.slerpQuaternions(anim.fromQuat, targetQuat, eased);
          curScale.lerpVectors(anim.fromScale, targetScale, eased);
          const m = new this.THREE.Matrix4().compose(curPos, curQuat, curScale);
          this.detachedTransforms.set(structId, { matrix: m, space: "body" });
        }
        changed = true;
      }
      if (changed) {
        this.applyDissectionState();
        this.callbacks.onHistoryChange?.(this.history.summary());
      }
    }

    // Smooth damped desktop camera orbit & keyboard pan (WASD / Arrow keys)
    if (!this.sceneEl.is("vr-mode") && !this.state.passthroughActive) {
      if (this._keys.size > 0) {
        const panRate = Math.max(0.75, this.orbit.distance * 0.55) * dt;
        const rightX = Math.cos(this.orbit.goalYaw);
        const rightZ = -Math.sin(this.orbit.goalYaw);
        if (this._keys.has("ArrowLeft") || this._keys.has("KeyA")) {
          this.orbit.goalTarget.x -= panRate * rightX;
          this.orbit.goalTarget.z -= panRate * rightZ;
        }
        if (this._keys.has("ArrowRight") || this._keys.has("KeyD")) {
          this.orbit.goalTarget.x += panRate * rightX;
          this.orbit.goalTarget.z += panRate * rightZ;
        }
        if (this._keys.has("ArrowUp") || this._keys.has("KeyW")) {
          this.orbit.goalTarget.y += panRate * 0.7;
        }
        if (this._keys.has("ArrowDown") || this._keys.has("KeyS")) {
          this.orbit.goalTarget.y = Math.max(0.05, this.orbit.goalTarget.y - panRate * 0.7);
        }
      }
      const k = 1 - Math.exp(-5.5 * dt);
      this.orbit.yaw += (this.orbit.goalYaw - this.orbit.yaw) * k;
      this.orbit.pitch += (this.orbit.goalPitch - this.orbit.pitch) * k;
      this.orbit.distance += (this.orbit.goalDistance - this.orbit.distance) * k;
      this.orbit.target.lerp(this.orbit.goalTarget, k);
      this._applyDesktopCamera();
    }

    if (rawDtMs < 500) {
      this._frameIntervals.push(rawDtMs);
      if (this._frameIntervals.length > 90) this._frameIntervals.shift();
      if (rawDtMs > 25) this.telemetry.longFrameCount += 1;
    }

    const xrFrame = this.sceneEl.renderer?.xr?.getFrame?.() || null;
    this.callbacks.onFrameTick?.(rawDtMs, dt, xrFrame);
  }

  _capturePostRenderTelemetry() {
    const now = performance.now();
    this._fpsFrames += 1;
    const elapsed = now - this._fpsWindowStart;
    if (elapsed >= 450) {
      const renderer = this.sceneEl.renderer;
      const info = renderer?.info?.render;
      this.telemetry.fps = Math.round((this._fpsFrames * 1000) / elapsed);
      this.telemetry.frameMs = Number((elapsed / this._fpsFrames).toFixed(1));
      if (this._frameIntervals.length > 0) {
        const sorted = [...this._frameIntervals].sort((a, b) => a - b);
        const pct = (p) =>
          Number(sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))].toFixed(1));
        this.telemetry.p50FrameMs = pct(0.5);
        this.telemetry.p95FrameMs = pct(0.95);
        this.telemetry.p99FrameMs = pct(0.99);
      }
      this.telemetry.drawCalls = info ? info.calls : 0;
      this.telemetry.triangles = info ? info.triangles : 0;
      if (renderer) {
        this.telemetry.pixelRatio = Number((renderer.getPixelRatio?.() || 1).toFixed(2));
        const sz = renderer.getDrawingBufferSize?.(new this.THREE.Vector2());
        if (sz) {
          this.telemetry.bufferWidth = sz.x;
          this.telemetry.bufferHeight = sz.y;
        }
        if (typeof renderer.xr?.getFoveation === "function") {
          const fov = renderer.xr.getFoveation();
          this.telemetry.foveation = Number.isFinite(fov) ? Number(fov.toFixed(2)) : null;
        }
      }
      this._fpsFrames = 0;
      this._fpsWindowStart = now;
      this.callbacks.onTelemetry?.(this.telemetry);
    }
  }

  /**
   * Register catalog manifest metadata before shards stream in from the Web Worker.
   */
  setManifest(manifest) {
    this.structuresById.clear();
    this.systemOrder = manifest.systems.map((s) => s.id);
    for (const sys of manifest.systems) {
      if (!this.state.systemVisible.has(sys.id)) {
        this.state.systemVisible.set(sys.id, true);
      }
      this.systems.set(sys.id, {
        def: sys,
        batchedMesh: null,
        solidMaterial: null,
        ghostMaterial: null,
        partsByBatchIndex: new Map(),
        batchIndexByStructureId: new Map(),
        partGeometries: new Map(),
        loadedLod: null,
      });
    }
    for (const s of manifest.structures) {
      this.structuresById.set(s.id, s);
    }
    // Precompute real X-width of each system from manifest bounds for dynamic non-overlapping Spread.
    this._systemBaseWidths.clear();
    const minMaxBySys = new Map();
    for (const s of manifest.structures) {
      let b = minMaxBySys.get(s.system_id);
      if (!b) {
        b = [Infinity, -Infinity];
        minMaxBySys.set(s.system_id, b);
      }
      if (s.bbox_min[0] < b[0]) b[0] = s.bbox_min[0];
      if (s.bbox_max[0] > b[1]) b[1] = s.bbox_max[0];
    }
    for (const [sysId, [mn, mx]] of minMaxBySys.entries()) {
      this._systemBaseWidths.set(sysId, Math.max(0.45, mx - mn));
    }
  }

  /**
   * Mount a decoded shard payload from `ShardWorkerLoader` into a single `THREE.BatchedMesh`.
   */
  mountSystemShard(systemId, lod, decoded) {
    const THREE = this.THREE;
    const rec = this.systems.get(systemId);
    if (!rec) return;

    // Dispose previous LOD BatchedMesh cleanly if upgrading/downgrading LOD.
    if (rec.batchedMesh) {
      this.rootGroup.remove(rec.batchedMesh);
      rec.batchedMesh.dispose();
      rec.batchedMesh = null;
      for (const oldGeo of rec.partGeometries.values()) {
        oldGeo.dispose();
      }
      rec.partGeometries.clear();
      rec.partsByBatchIndex.clear();
      rec.batchIndexByStructureId.clear();
      this.picker.removeSystem(systemId);
    }

    const baseColor = new THREE.Color(rec.def.default_color || "#cccccc");
    const activeClips = this.state.clipAxis === "off" ? [] : [this.clipPlane];

    if (!rec.solidMaterial) {
      rec.solidMaterial = createTissueBatchedMaterial(
        THREE,
        systemId,
        rec.def.default_color || "#cccccc",
        this._tissueUniforms,
        activeClips
      );
    } else {
      rec.solidMaterial.clippingPlanes = activeClips;
    }

    if (!rec.ghostMaterial) {
      // Single-pass FrontSide Fresnel X-Ray: halves rendered triangles vs DoubleSide
      // (2.51M vs 5.03M at LOD0) while giving crisp organ silhouettes.
      rec.ghostMaterial = new THREE.MeshStandardMaterial({
        color: baseColor,
        roughness: 0.65,
        metalness: 0.0,
        transparent: true,
        opacity: 0.18,
        depthWrite: false,
        side: THREE.FrontSide,
        clippingPlanes: activeClips,
      });
      rec.ghostMaterial.customProgramCacheKey = () => "av-xray-fresnel-v1";
      rec.ghostMaterial.onBeforeCompile = (shader) => {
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
    } else {
      rec.ghostMaterial.clippingPlanes = activeClips;
    }

    const maxInstances = Math.max(1, decoded.parts.length);
    const maxVertices = Math.max(3, decoded.totalVertices);
    const maxIndices = Math.max(3, decoded.totalIndices);

    const batched = new THREE.BatchedMesh(
      maxInstances,
      maxVertices,
      maxIndices,
      rec.solidMaterial
    );
    batched.name = `batch-${systemId}-${lod}`;
    batched.userData.systemId = systemId;
    batched.sortObjects = false; // Opaque anatomy does not need per-frame CPU sorting.
    batched.frustumCulled = false; // Expanded explosion envelope prevents false culling.
    batched.perObjectFrustumCulled = false; // Avoid stale bounds culling & O(N) CPU work per frame.

    const white = new THREE.Color(COLOR_WHITE);
    const identity = new THREE.Matrix4();

    for (const part of decoded.parts) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(part.positions, 3));
      geo.setAttribute("normal", new THREE.BufferAttribute(part.normals, 3));
      geo.setAttribute("avTissue", new THREE.BufferAttribute(part.tissue, 4, true));
      geo.setIndex(new THREE.BufferAttribute(part.indices, 1));
      geo.computeBoundingBox();
      geo.computeBoundingSphere();

      const geomId = batched.addGeometry(geo);
      const instanceId = batched.addInstance(geomId);
      batched.setMatrixAt(instanceId, identity);
      // Pre-initialize every instance color immediately to avoid lazy `_colorsTexture` recompile hitch.
      batched.setColorAt(instanceId, white);

      rec.partsByBatchIndex.set(instanceId, part.structureId);
      rec.batchIndexByStructureId.set(part.structureId, instanceId);
      rec.partGeometries.set(part.structureId, geo);
    }

    batched.computeBoundingBox();
    batched.computeBoundingSphere();

    rec.batchedMesh = batched;
    rec.loadedLod = lod;
    this.rootGroup.add(batched);

    this.picker.registerSystem(systemId, rec);
    this.applyDissectionState();
    this.applyVisibilityAndHighlights();
  }

  setPaletteMode(mode) {
    const clean = mode === "atlas" || mode === "system" ? mode : "realistic";
    this.state.palette = clean;
    this._tissueUniforms.paletteMode.value = paletteModeIndex(clean);
  }

  setShowFascia(show, { recordHistory = true } = {}) {
    const prev = this.state.showFascia;
    const next = Boolean(show);
    if (prev === next) return;
    this.state.showFascia = next;
    if (recordHistory) {
      this.history.push({
        type: "fascia",
        label: next ? "Show Fascia" : "Hide Fascia",
        before: prev,
        after: next,
      });
      this.callbacks.onHistoryChange?.(this.history.summary());
    }
    this.applyVisibilityAndHighlights();
  }

  setSystemVisible(systemId, visible, { recordHistory = true } = {}) {
    const prev = Boolean(this.state.systemVisible.get(systemId));
    const next = Boolean(visible);
    this.state.systemVisible.set(systemId, next);
    if (recordHistory && prev !== next) {
      this.history.push({
        type: "system_toggle",
        label: `${next ? "Show" : "Hide"} ${systemId}`,
        before: { systemId, visible: prev },
        after: { systemId, visible: next },
      });
      this.callbacks.onHistoryChange?.(this.history.summary());
    }
    this.applyVisibilityAndHighlights();
    if (this.state.mode === "spread") {
      this.applyDissectionState();
    }
  }

  setMaxDissectionLayer(layer, { recordHistory = true } = {}) {
    const clamped = Math.max(0, Math.min(6, Math.round(Number(layer))));
    const prev = this.state.maxDissectionLayer;
    if (clamped === prev) return;
    this.state.maxDissectionLayer = clamped;
    // Automatically reveal fascia when user drags layer slider all the way to 6 via layer slider?
    // Keep showFascia orthogonal unless layer < 6 hides fascia naturally.
    if (recordHistory) {
      this.history.push({
        type: "layer",
        label: `Layer depth ${clamped}`,
        coalesceKey: "dissection_layer",
        before: prev,
        after: clamped,
      });
      this.callbacks.onHistoryChange?.(this.history.summary());
    }
    this.applyVisibilityAndHighlights();
  }

  setPeelingMode(enabled) {
    this.state.peelingMode = Boolean(enabled);
  }

  setOrganGrabMode(enabled) {
    this.state.organGrabMode = Boolean(enabled);
  }

  setExamMode(enabled) {
    this.state.examMode = Boolean(enabled);
    if (this.state.examMode && this.state.hoveredId !== null) {
      this.setHovered(null, null);
    }
  }

  setSpreadLayout(layout, { activeSystemId = null } = {}) {
    this.state.spreadLayout = layout === "carousel" ? "carousel" : "gallery";
    if (activeSystemId) {
      this.state.carouselSystemId = activeSystemId;
    } else if (!this.state.carouselSystemId) {
      this.state.carouselSystemId = this._visibleSystemIds()[0] || null;
    }
    if (this.state.mode === "spread") {
      this.applyDissectionState();
    }
  }

  cycleCarousel(dir = 1) {
    const vis = this._visibleSystemIds();
    if (vis.length === 0) return null;
    const idx = Math.max(0, vis.indexOf(this.state.carouselSystemId));
    const nextIdx = (idx + dir + vis.length) % vis.length;
    this.state.carouselSystemId = vis[nextIdx];
    this.state.spreadLayout = "carousel";
    if (this.state.mode !== "spread") {
      this.animateDissection("spread", 1.0, { durationMs: 1800, frameDesktop: true });
    } else {
      this.applyDissectionState();
    }
    return this.state.carouselSystemId;
  }

  startLocalExplode(anchorId = null, factor = 0.85) {
    const targetId = anchorId ?? this.state.selectedId;
    if (targetId === null || targetId === undefined) return false;
    const cluster = collectLocalExplodeSet(targetId, this.structuresById, 0.24);
    this.state.localExplode = { anchorId: targetId, ...cluster };
    this.animateDissection("local_explode", factor, { durationMs: 2200, frameDesktop: false });
    this.focusStructure(targetId);
    return true;
  }

  /**
   * Place the body in Standing, Supine (lying on back), or Prone (lying face down) pose.
   * In Theatrum Anatomicum, recumbent poses align accurately onto the 1:1 dissection table.
   */
  setBodyPose(pose, { frameDesktop = true, recordHistory = true } = {}) {
    const clean = pose === "supine" || pose === "prone" ? pose : "standing";
    const prev = this.state.bodyPose;
    this.state.bodyPose = clean;

    const useTable =
      this.state.environment === "theatrum" && !this.state.passthroughActive;
    const xform = computeBodyPoseTransform(clean, this.theatrum?.tableTopAnchor || null, useTable);

    this.rootGroup.position.set(xform.position[0], xform.position[1], xform.position[2]);
    this.rootGroup.rotation.order = xform.order || "YXZ";
    this.rootGroup.rotation.set(xform.rotation[0], xform.rotation[1], xform.rotation[2]);
    this.rootGroup.updateMatrixWorld(true);
    this.refreshAxialClipPlane();
    this._syncContactShadow();
    this.applyDissectionState();

    if (frameDesktop && !this.sceneEl.is("vr-mode") && !this.state.passthroughActive) {
      this.orbit.goalTarget.set(
        xform.cameraTarget[0],
        xform.cameraTarget[1],
        xform.cameraTarget[2]
      );
      this.orbit.goalDistance = xform.cameraDistance;
      this.orbit.goalYaw = xform.cameraYaw;
      this.orbit.goalPitch = xform.cameraPitch;
    }

    if (recordHistory && prev !== clean) {
      this.history.push({
        type: "pose",
        label: `Pose: ${clean}`,
        before: prev,
        after: clean,
      });
      this.callbacks.onHistoryChange?.(this.history.summary());
    }
  }

  /**
   * Directly detach/position one organ via a world-space or body-space Matrix4 override
   * on its BatchedMesh instance (zero extra scene objects, survives LOD reloads).
   */
  setDetachedOrganMatrix(structureId, matrix, { space = "world" } = {}) {
    this._returnAnims.delete(structureId);
    this.detachedTransforms.set(structureId, {
      matrix: matrix.clone(),
      space,
    });
    this._applySingleInstanceMatrix(structureId);
    this.picker.markDirty(this.structuresById.get(structureId)?.system_id || null);
    this._syncGuideLines();
    this._syncFocusOverlay();
    this._syncPinPosition();
  }

  /**
   * Desktop-friendly organ extraction: pulls the selected organ out cleanly beside
   * the body for isolated 360° inspection and records an undoable history step.
   */
  pullOutOrgan(structureId, { recordHistory = true } = {}) {
    const s = this.structuresById.get(structureId);
    if (!s) return false;
    const prevEntry = this.detachedTransforms.get(structureId) || null;
    const prevWorld = this.getStructureWorldMatrix(structureId, new this.THREE.Matrix4());
    const nextWorld = prevWorld.clone();

    // Pull forward (+Z) and slightly outward along side (+X/-X) toward the viewer.
    const sideSign = s.centroid[0] >= 0 ? 1 : -1;
    const delta = new this.THREE.Matrix4().makeTranslation(sideSign * 0.28, 0.04, 0.38);
    nextWorld.premultiply(delta);

    this.setDetachedOrganMatrix(structureId, nextWorld, { space: "world" });
    if (recordHistory) {
      this.commitDetachedOrganHistory(structureId, prevEntry);
    }
    return true;
  }

  /**
   * Commit a single undoable `"detach"` history entry after an interactive VR organ grab
   * or desktop pull-out finishes.
   */
  commitDetachedOrganHistory(structureId, prevEntry = null) {
    const s = this.structuresById.get(structureId);
    const cur = this.detachedTransforms.get(structureId);
    if (!cur) return;
    this.history.push({
      type: "detach",
      label: `Move ${s?.name_en || `#${structureId}`}`,
      before: {
        structureId,
        entry: prevEntry ? { matrix: prevEntry.matrix.clone(), space: prevEntry.space } : null,
      },
      after: {
        structureId,
        entry: { matrix: cur.matrix.clone(), space: cur.space },
      },
    });
    this.callbacks.onHistoryChange?.(this.history.summary());
  }

  returnOrgan(structureId, { animate = true, recordHistory = true } = {}) {
    const existing = this.detachedTransforms.get(structureId);
    if (!existing) return false;
    const s = this.structuresById.get(structureId);

    if (recordHistory) {
      this.history.push({
        type: "return_organ",
        label: `Return ${s?.name_en || `#${structureId}`}`,
        before: { structureId, entry: { matrix: existing.matrix.clone(), space: existing.space } },
        after: { structureId, entry: null },
      });
      this.callbacks.onHistoryChange?.(this.history.summary());
    }

    if (!animate) {
      this._returnAnims.delete(structureId);
      this.detachedTransforms.delete(structureId);
      this.applyDissectionState();
      return true;
    }

    const bodyMat = this._entryToBodyMatrix(existing);
    const fromPos = new this.THREE.Vector3();
    const fromQuat = new this.THREE.Quaternion();
    const fromScale = new this.THREE.Vector3();
    bodyMat.decompose(fromPos, fromQuat, fromScale);
    this._returnAnims.set(structureId, {
      startMs: performance.now(),
      durationMs: 360,
      fromPos,
      fromQuat,
      fromScale,
    });
    return true;
  }

  returnAllOrgans({ animate = true, recordHistory = true } = {}) {
    if (this.detachedTransforms.size === 0) return false;
    const prevEntries = [];
    for (const [structureId, entry] of this.detachedTransforms.entries()) {
      prevEntries.push({
        structureId,
        entry: { matrix: entry.matrix.clone(), space: entry.space },
      });
    }
    if (recordHistory) {
      this.history.push({
        type: "return_all",
        label: `Return ${prevEntries.length} organ(s)`,
        before: prevEntries,
        after: [],
      });
      this.callbacks.onHistoryChange?.(this.history.summary());
    }
    for (const { structureId } of prevEntries) {
      this.returnOrgan(structureId, { animate, recordHistory: false });
    }
    return true;
  }

  isOrganDetached(structureId) {
    return this.detachedTransforms.has(structureId);
  }

  peelStructure(structureId, { recordHistory = true } = {}) {
    if (structureId === null || structureId === undefined) return false;
    if (this.state.lockedIds.has(structureId)) return false;
    if (this.state.hiddenIds.has(structureId)) return false;
    const s = this.structuresById.get(structureId);
    this.state.hiddenIds.add(structureId);
    if (this.state.selectedId === structureId) {
      this.selectStructure(null);
    }
    if (recordHistory) {
      this.history.push({
        type: "peel",
        label: `Peel ${s?.name_en || `#${structureId}`}`,
        before: { structureId, hidden: false },
        after: { structureId, hidden: true },
      });
      this.callbacks.onHistoryChange?.(this.history.summary());
    }
    this.applyVisibilityAndHighlights();
    return true;
  }

  toggleLockSelected({ recordHistory = true } = {}) {
    const id = this.state.selectedId;
    if (id === null) return false;
    const wasLocked = this.state.lockedIds.has(id);
    if (wasLocked) this.state.lockedIds.delete(id);
    else this.state.lockedIds.add(id);
    if (recordHistory) {
      const s = this.structuresById.get(id);
      this.history.push({
        type: "lock",
        label: `${wasLocked ? "Unlock" : "Lock"} ${s?.name_en || `#${id}`}`,
        before: { structureId: id, locked: wasLocked },
        after: { structureId: id, locked: !wasLocked },
      });
      this.callbacks.onHistoryChange?.(this.history.summary());
    }
    this.applyVisibilityAndHighlights();
    return !wasLocked;
  }

  undo() {
    const entry = this.history.undo();
    if (!entry) return null;
    this._applyHistorySnapshot(entry.type, entry.before);
    this.callbacks.onHistoryChange?.(this.history.summary());
    return entry;
  }

  redo() {
    const entry = this.history.redo();
    if (!entry) return null;
    this._applyHistorySnapshot(entry.type, entry.after);
    this.callbacks.onHistoryChange?.(this.history.summary());
    return entry;
  }

  _applyHistorySnapshot(type, val) {
    switch (type) {
      case "peel":
      case "hide":
        if (val.hidden) this.state.hiddenIds.add(val.structureId);
        else this.state.hiddenIds.delete(val.structureId);
        this.applyVisibilityAndHighlights();
        break;
      case "isolate":
        this.state.isolatedId = val;
        if (val !== null) this.state.ghostOthers = false;
        this.applyVisibilityAndHighlights();
        break;
      case "lock":
        if (val.locked) this.state.lockedIds.add(val.structureId);
        else this.state.lockedIds.delete(val.structureId);
        this.applyVisibilityAndHighlights();
        break;
      case "layer":
        this.state.maxDissectionLayer = val;
        this.applyVisibilityAndHighlights();
        break;
      case "fascia":
        this.state.showFascia = Boolean(val);
        this.applyVisibilityAndHighlights();
        break;
      case "system_toggle":
        this.state.systemVisible.set(val.systemId, Boolean(val.visible));
        this.applyVisibilityAndHighlights();
        if (this.state.mode === "spread") this.applyDissectionState();
        break;
      case "pose":
        this.setBodyPose(val, { frameDesktop: true, recordHistory: false });
        break;
      case "detach":
      case "return_organ":
        this._returnAnims.delete(val.structureId);
        if (val.entry) {
          this.detachedTransforms.set(val.structureId, {
            matrix: val.entry.matrix.clone(),
            space: val.entry.space,
          });
        } else {
          this.detachedTransforms.delete(val.structureId);
        }
        this.applyDissectionState();
        break;
      case "return_all":
        this._returnAnims.clear();
        this.detachedTransforms.clear();
        for (const item of val) {
          this.detachedTransforms.set(item.structureId, {
            matrix: item.entry.matrix.clone(),
            space: item.entry.space,
          });
        }
        this.applyDissectionState();
        break;
      default:
        break;
    }
  }

  _visibleSystemIds() {
    return this.systemOrder.filter((id) => Boolean(this.state.systemVisible.get(id)));
  }

  _entryToBodyMatrix(entry) {
    if (entry.space === "world") {
      this.rootGroup.updateMatrixWorld(true);
      const invRoot = this._tmpWorldMat.copy(this.rootGroup.matrixWorld).invert();
      return new this.THREE.Matrix4().multiplyMatrices(invRoot, entry.matrix);
    }
    return entry.matrix.clone();
  }

  _applySingleInstanceMatrix(structureId) {
    const s = this.structuresById.get(structureId);
    if (!s) return;
    const rec = this.systems.get(s.system_id);
    const batched = rec?.batchedMesh;
    const instId = rec?.batchIndexByStructureId.get(structureId);
    if (!batched || instId === undefined) return;
    const entry = this.detachedTransforms.get(structureId);
    if (entry) {
      const m = this._entryToBodyMatrix(entry);
      batched.setMatrixAt(instId, m);
    }
  }

  setDissection(mode, explodeFactor, { frameDesktop = false } = {}) {
    this._dissectionAnim = null;
    this.state.mode = mode;
    this.state.explodeFactor = explodeFactor;
    this.applyDissectionState();
    if (frameDesktop) {
      this._frameDesktopForDissection(mode, explodeFactor);
    }
  }

  /**
   * Smoothly animate dissection separation/reassembly with cubic ease-in-out
   * and gently pull back / return the desktop camera so the full exploded envelope stays framed.
   */
  animateDissection(targetMode, targetFactor, { durationMs = 4000, frameDesktop = true } = {}) {
    const isReassembling = targetMode === "assembled" || targetFactor <= 0.001;
    const activeMode = isReassembling
      ? this.state.mode === "assembled"
        ? "radial"
        : this.state.mode
      : targetMode;

    // When switching directly between radial and spread while already exploded, start cleanly from 0.
    const switchingOpenModes =
      !isReassembling &&
      this.state.mode !== "assembled" &&
      this.state.mode !== targetMode &&
      this.state.explodeFactor > 0.02;

    const fromFactor = switchingOpenModes ? 0 : this.state.explodeFactor;
    const toFactor = isReassembling ? 0 : Math.max(0, Math.min(1, targetFactor));
    const delta = Math.abs(toFactor - fromFactor);

    if (delta < 0.005) {
      this._dissectionAnim = null;
      this.state.mode = targetMode;
      this.state.explodeFactor = toFactor;
      this.applyDissectionState();
      if (frameDesktop) {
        this._frameDesktopForDissection(targetMode, toFactor, { allowZoomIn: isReassembling });
      }
      this.callbacks.onDissectionProgress?.(this.state.mode, this.state.explodeFactor);
      return;
    }

    const scaledDuration = Math.max(1200, Math.round(durationMs * Math.max(0.45, delta)));
    this._dissectionAnim = {
      startMs: performance.now(),
      durationMs: scaledDuration,
      fromFactor,
      toFactor,
      activeMode,
      endMode: isReassembling ? "assembled" : targetMode,
      isReassembling,
      frameDesktop: Boolean(frameDesktop),
    };
  }

  /**
   * Inject lightweight object-space procedural micro-grain (muscle fiber striations,
   * cortical bone pore variation, organic tissue mottling) + subtle Fresnel subsurface rim
   * directly into Three.js MeshStandardMaterial. Zero UV requirement and zero extra draw calls.
   */
  _applyAnatomicalRealismShader(material, systemId) {
    const mode =
      systemId === "muscular"
        ? 1
        : systemId === "skeletal"
          ? 2
          : systemId === "vascular"
            ? 3
            : systemId === "visceral"
              ? 4
              : 5;

    material.customProgramCacheKey = () => `av-anat-pbr-v2-${mode}`;
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uAvShaderQuality = this._shaderQualityUniform;
      shader.vertexShader = shader.vertexShader
        .replace(
          "#include <common>",
          "#include <common>\nvarying vec3 vAvLocalPos;"
        )
        .replace(
          "#include <begin_vertex>",
          "#include <begin_vertex>\nvAvLocalPos = transformed;"
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>
uniform float uAvShaderQuality;
varying vec3 vAvLocalPos;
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
{
  vec3 avP = vAvLocalPos;
  // Screen-space footprint (meters per pixel): smoothly mip-fades high-frequency
  // procedural detail as you zoom out so thin nerves, vessels, and muscles never shimmer.
  float avPxSize = length(fwidth(avP));
  float avDetailFade = (1.0 - smoothstep(0.0014, 0.0065, avPxSize)) * uAvShaderQuality;
  vec3 avTint = vec3(1.0);
  if (avDetailFade > 0.001) {
    float avDetail = 0.0;
    ${
      mode === 1
        ? `
    // Striated muscle fibers (anisotropic fine bundles along longitudinal axis)
    float fiberA = avNoise3(vec3(avP.x * 165.0, avP.y * 28.0, avP.z * 165.0));
    float fiberB = avNoise3(vec3(avP.x * 65.0, avP.y * 14.0, avP.z * 65.0));
    float striation = sin(avP.x * 240.0 + avP.z * 210.0 + fiberB * 5.0) * 0.5 + 0.5;
    avDetail = (fiberA * 0.55 + striation * 0.45) - 0.5;
    avTint = mix(vec3(0.84, 0.72, 0.72), vec3(1.12, 0.98, 0.94), avDetail + 0.5);
    `
        : mode === 2
          ? `
    // Cortical bone mineral micro-grain & subtle aged ivory tonal warmth
    float boneFine = avNoise3(avP * 110.0);
    float boneMacro = avNoise3(avP * 22.0);
    avDetail = (boneFine * 0.5 + boneMacro * 0.5) - 0.5;
    avTint = mix(vec3(0.90, 0.87, 0.80), vec3(1.07, 1.05, 1.01), avDetail + 0.5);
    `
          : mode === 3
            ? `
    // Vascular smooth glossy tissue with subtle depth tone
    float vN = avNoise3(avP * 55.0) - 0.5;
    avTint = mix(vec3(0.90, 0.82, 0.82), vec3(1.06, 0.98, 0.96), vN + 0.5);
    `
            : mode === 4
              ? `
    // Visceral organic lobular mottling (liver, lungs, GI tract)
    float orgA = avNoise3(avP * 48.0);
    float orgB = avNoise3(avP * 135.0);
    avDetail = (orgA * 0.65 + orgB * 0.35) - 0.5;
    avTint = mix(vec3(0.86, 0.79, 0.76), vec3(1.10, 1.03, 0.99), avDetail + 0.5);
    `
              : `
    // Fibrous connective / nervous sheen (kept gentle to avoid thin-strand aliasing)
    float nFib = avNoise3(vec3(avP.x * 75.0, avP.y * 28.0, avP.z * 75.0)) - 0.5;
    avTint = mix(vec3(0.94, 0.94, 0.92), vec3(1.05, 1.05, 1.02), nFib + 0.5);
    `
    }
    diffuseColor.rgb *= mix(vec3(1.0), avTint, avDetailFade);
  }
}`
        )
        .replace(
          "#include <roughnessmap_fragment>",
          `#include <roughnessmap_fragment>
{
  float avPxR = length(fwidth(vAvLocalPos));
  float avRFade = (1.0 - smoothstep(0.0014, 0.0065, avPxR)) * uAvShaderQuality;
  float avRVar = (avNoise3(vAvLocalPos * 90.0) - 0.5) * avRFade;
  // Geometric specular anti-aliasing: dampens sub-pixel normal shimmering on thin
  // nerves and capillaries at mid/far zoom while preserving full gloss up close.
  vec3 avDNx = dFdx(vNormal);
  vec3 avDNy = dFdy(vNormal);
  float avSpecAA = clamp((dot(avDNx, avDNx) + dot(avDNy, avDNy)) * 0.55, 0.0, 0.48);
  roughnessFactor = clamp(roughnessFactor + avRVar * 0.14 + avSpecAA, 0.22, 0.94);
}`
        )
        .replace(
          "#include <emissivemap_fragment>",
          `#include <emissivemap_fragment>
{
  // Subtle warm subsurface-like Fresnel edge glow, attenuated on sub-pixel thin strands
  vec3 avN = normalize(vNormal);
  vec3 avV = normalize(vViewPosition);
  vec3 avRNx = dFdx(vNormal);
  vec3 avRNy = dFdy(vNormal);
  float avRimAA = 1.0 - clamp((dot(avRNx, avRNx) + dot(avRNy, avRNy)) * 1.4, 0.0, 0.85);
  float avRim = pow(1.0 - clamp(abs(dot(avN, avV)), 0.0, 1.0), 2.8) * avRimAA;
  ${
    mode === 1 || mode === 3 || mode === 4
      ? "totalEmissiveRadiance += diffuseColor.rgb * vec3(0.28, 0.12, 0.09) * avRim;"
      : "totalEmissiveRadiance += diffuseColor.rgb * vec3(0.11, 0.11, 0.12) * avRim;"
  }
}`
        );
    };
  }

  _frameDesktopForDissection(mode, factor, { allowZoomIn = false } = {}) {
    if (this.sceneEl.is("vr-mode") || this.state.passthroughActive) return;
    if (mode === "assembled" || factor <= 0.005) {
      this.orbit.goalTarget.set(0, 0.88, 0);
      this.orbit.goalPitch = 0.08;
      this.orbit.goalDistance = 2.45;
      return;
    }
    if (mode === "spread") {
      this.orbit.goalTarget.set(0, 0.88 + factor * 0.02, 0);
      this.orbit.goalPitch = 0.08 + factor * 0.04;
      const desired = 2.45 + factor * 2.85;
      this.orbit.goalDistance = allowZoomIn
        ? Math.min(this.orbit.goalDistance, desired)
        : Math.max(this.orbit.goalDistance, desired);
      return;
    }
    if (mode === "radial") {
      // Lifted exploded envelope sits cleanly above y = 0 (y in [0.02, 2.75 m]);
      // keep camera in the open front bay of the Theatrum looking straight at the burst.
      this.orbit.goalTarget.set(0, 0.88 + factor * 0.42, 0);
      this.orbit.goalPitch = 0.08 + factor * 0.03;
      const desired = 2.45 + factor * 2.05;
      this.orbit.goalDistance = allowZoomIn
        ? Math.min(this.orbit.goalDistance, desired)
        : Math.max(this.orbit.goalDistance, desired);
    }
  }

  setEnvironment(env) {
    const next = env === "theatrum" ? "theatrum" : "studio";
    this.state.environment = next;
    if (this.state.passthroughActive) return;

    const isTheatrum = next === "theatrum";
    this.theatrum?.setVisible(isTheatrum);
    if (this.studioGrid) {
      this.studioGrid.visible = !isTheatrum;
    }
    const bgHex = isTheatrum ? 0x120d0a : 0x060910;
    const bgStr = isTheatrum ? "#120d0a" : "#060910";
    this.sceneEl.setAttribute("background", `color: ${bgStr}`);
    if (this.sceneEl.renderer) {
      this.sceneEl.renderer.setClearColor(bgHex, 1.0);
    }
    if (this.state.bodyPose === "supine" || this.state.bodyPose === "prone") {
      this.setBodyPose(this.state.bodyPose, { frameDesktop: true, recordHistory: false });
    } else {
      this._syncContactShadow();
    }
  }

  setTheatrumCenter(x, y, z) {
    this.theatrum?.setCenter(x, y, z);
  }

  setPassthroughVisuals(enabled) {
    this.state.passthroughActive = Boolean(enabled);
    const renderer = this.sceneEl.renderer;
    if (enabled) {
      if (this.studioGrid) this.studioGrid.visible = false;
      this.theatrum?.setVisible(false);
      this.sceneEl.removeAttribute("background");
      if (this.sceneEl.object3D) this.sceneEl.object3D.background = null;
      if (renderer) renderer.setClearColor(0x000000, 0.0);
      this._syncContactShadow();
    } else {
      this.setEnvironment(this.state.environment);
    }
  }

  _applyClipPlanesToMaterials(enabled) {
    const planes = enabled ? [this.clipPlane] : [];
    for (const rec of this.systems.values()) {
      if (rec.solidMaterial) rec.solidMaterial.clippingPlanes = planes;
      if (rec.ghostMaterial) rec.ghostMaterial.clippingPlanes = planes;
    }
    this.focusOverlayMat.clippingPlanes = planes;
  }

  setClipping(axis, pos, flip) {
    this.state.clipAxis = axis;
    this.state.clipPos = pos;
    this.state.clipFlip = flip;
    if (axis !== "freehand") {
      this.state.clipFrozen = false;
    }

    if (axis === "freehand") {
      this._applyClipPlanesToMaterials(true);
      if (this.clipHelper) this.clipHelper.visible = true;
      return;
    }

    const cfg = computeClippingPlane(axis, pos, flip);
    // Transform local body plane into rootGroup world space using full matrix
    // so clipping tracks position, uniform scale, and any future table/body rotation.
    this.rootGroup.updateMatrixWorld(true);
    const localNormal = new this.THREE.Vector3(cfg.normal[0], cfg.normal[1], cfg.normal[2]);
    const localPoint = new this.THREE.Vector3(cfg.center[0], cfg.center[1], cfg.center[2]);
    const localPlane = new this.THREE.Plane().setFromNormalAndCoplanarPoint(localNormal, localPoint);
    this.clipPlane.copy(localPlane).applyMatrix4(this.rootGroup.matrixWorld);

    this._applyClipPlanesToMaterials(cfg.enabled);

    if (this.clipHelper) {
      this.clipHelper.visible = cfg.enabled;
      if (cfg.enabled) {
        const worldPoint = localPoint.clone().applyMatrix4(this.rootGroup.matrixWorld);
        const worldQuat = new this.THREE.Quaternion();
        const worldScale = new this.THREE.Vector3();
        this.rootGroup.matrixWorld.decompose(new this.THREE.Vector3(), worldQuat, worldScale);
        this.clipHelper.position.copy(worldPoint);
        this.clipHelper.scale.setScalar(worldScale.x);
        this.clipHelper.quaternion.copy(worldQuat);
        if (axis === "x") {
          this.clipHelper.quaternion.multiply(
            new this.THREE.Quaternion().setFromAxisAngle(new this.THREE.Vector3(0, 1, 0), Math.PI / 2)
          );
        } else if (axis === "y") {
          this.clipHelper.quaternion.multiply(
            new this.THREE.Quaternion().setFromAxisAngle(new this.THREE.Vector3(1, 0, 0), Math.PI / 2)
          );
        }
      }
    }
  }

  refreshAxialClipPlane() {
    if (this.state.clipAxis === "x" || this.state.clipAxis === "y" || this.state.clipAxis === "z") {
      this.setClipping(this.state.clipAxis, this.state.clipPos, this.state.clipFlip);
    }
  }

  setFreehandClipFrozen(frozen) {
    this.state.clipFrozen = Boolean(frozen);
  }

  /**
   * Drive the freehand oblique clipping plane directly from the left Touch Plus controller pose.
   */
  updateFreehandClipPose(worldPos, worldQuat) {
    if (this.state.clipAxis !== "freehand" || this.state.clipFrozen) return;
    const THREE = this.THREE;
    // Plane normal points along controller local +Y (palm-normal / blade slice orientation)
    const normalVec = new THREE.Vector3(0, 1, 0).applyQuaternion(worldQuat).normalize();
    const cfg = computeFreehandClippingPlane(
      [worldPos.x, worldPos.y, worldPos.z],
      [normalVec.x, normalVec.y, normalVec.z],
      this.state.clipFlip
    );
    this.clipPlane.setComponents(cfg.normal[0], cfg.normal[1], cfg.normal[2], cfg.constant);
    this._applyClipPlanesToMaterials(true);

    if (this.clipHelper) {
      this.clipHelper.visible = true;
      this.clipHelper.position.copy(worldPos);
      // PlaneGeometry lies in XY with normal +Z; rotate +Z -> +Y (controller blade plane)
      const qAlign = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0));
      this.clipHelper.quaternion.copy(worldQuat).multiply(qAlign);
      this.clipHelper.scale.setScalar(0.55);
    }
  }

  /**
   * Activate Focus Drill-down on `structureId`: isolates its descendant/regional sub-assembly,
   * frames it comfortably in front of the viewer, switches explosion to `explode_local`,
   * and returns the owning system IDs so `app.js` can trigger a non-blocking LOD0 upgrade.
   */
  enterDrilldown(structureId, { inVr = false, viewerPos = [0, 1.45, 0], forwardDir = [0, 0, -1] } = {}) {
    const ids = collectDrilldownSet(structureId, this.structuresById);
    if (ids.size === 0) return { targetCount: 0, systemIds: [] };

    const targets = [];
    const sysSet = new Set();
    for (const id of ids) {
      const s = this.structuresById.get(id);
      if (s) {
        targets.push(s);
        sysSet.add(s.system_id);
      }
    }

    this.state.drilldownRootId = structureId;
    this.state.drilldownIds = ids;
    this.state.isolatedId = null;
    this.state.ghostOthers = false;
    this.state.mode = "drilldown";
    if (this.state.explodeFactor < 0.05) {
      this.state.explodeFactor = 0.25;
    }

    const framing = computeDrilldownFraming(targets, viewerPos, forwardDir, 0.85, 1.05);
    if (inVr) {
      this.setWorldPose(framing.rootPos, framing.scale);
    } else {
      this.orbit.goalTarget.set(framing.centroid[0], framing.centroid[1], framing.centroid[2]);
      this.orbit.goalDistance = Math.max(0.35, Math.min(2.0, framing.diag * 1.9 + 0.2));
    }

    this.applyDissectionState();
    this.applyVisibilityAndHighlights();
    return { targetCount: ids.size, systemIds: [...sysSet], framing };
  }

  exitDrilldown({ inVr = false } = {}) {
    this.state.drilldownRootId = null;
    this.state.drilldownIds = null;
    this.state.mode = "assembled";
    this.state.explodeFactor = 0;
    if (inVr) {
      this.setWorldPose([0, 0, -1.55], 1.0);
    } else {
      this.focusRegion(null);
    }
    this.applyDissectionState();
    this.applyVisibilityAndHighlights();
  }

  setHovered(structureId, pointerPos) {
    const prev = this.state.hoveredId;
    this.state.hoveredId = structureId;
    if (prev !== null) this._updateStructureColor(prev);
    if (structureId !== null) this._updateStructureColor(structureId);
    this.callbacks.onHover?.(structureId, pointerPos);
  }

  selectStructure(structureId, { focusCamera = false } = {}) {
    const prev = this.state.selectedId;
    this.state.selectedId = structureId;
    const prevRec = prev !== null ? this.structuresById.get(prev) : null;
    const nextRec = structureId !== null ? this.structuresById.get(structureId) : null;
    if (
      this.state.maxDissectionLayer < 6 ||
      (this.state.showFascia === false &&
        (prevRec?.primary_tissue === 4 || nextRec?.primary_tissue === 4))
    ) {
      this.applyVisibilityAndHighlights();
    } else {
      if (prev !== null) this._updateStructureColor(prev);
      if (structureId !== null) this._updateStructureColor(structureId);
    }
    this._syncFocusOverlay();
    if (focusCamera && structureId !== null) {
      this.focusStructure(structureId);
    }
    this.callbacks.onSelect?.(structureId);
  }

  isolateSelected() {
    if (this.state.selectedId === null) return;
    const prev = this.state.isolatedId;
    const next = prev === this.state.selectedId ? null : this.state.selectedId;
    this.state.isolatedId = next;
    if (this.state.isolatedId !== null) {
      this.state.ghostOthers = false;
    }
    const s = this.structuresById.get(this.state.selectedId);
    this.history.push({
      type: "isolate",
      label: next !== null ? `Isolate ${s?.name_en || `#${next}`}` : "Clear Isolate",
      before: prev,
      after: next,
    });
    this.callbacks.onHistoryChange?.(this.history.summary());
    this.applyVisibilityAndHighlights();
  }

  hideSelected() {
    if (this.state.selectedId === null) return;
    if (this.state.lockedIds.has(this.state.selectedId)) return;
    const id = this.state.selectedId;
    const s = this.structuresById.get(id);
    this.state.hiddenIds.add(id);
    this.state.isolatedId = null;
    this.history.push({
      type: "hide",
      label: `Hide ${s?.name_en || `#${id}`}`,
      before: { structureId: id, hidden: false },
      after: { structureId: id, hidden: true },
    });
    this.callbacks.onHistoryChange?.(this.history.summary());
    this.selectStructure(null);
    this.applyVisibilityAndHighlights();
  }

  toggleGhostOthers() {
    this.state.ghostOthers = !this.state.ghostOthers;
    if (this.state.ghostOthers) {
      this.state.isolatedId = null;
    }
    this.applyVisibilityAndHighlights();
  }

  resetVisibility() {
    this.state.isolatedId = null;
    this.state.drilldownRootId = null;
    this.state.drilldownIds = null;
    this.state.localExplode = null;
    this.state.ghostOthers = false;
    this.state.maxDissectionLayer = 6;
    this.state.peelingMode = false;
    this.state.hiddenIds.clear();
    this.state.lockedIds.clear();
    this._returnAnims.clear();
    this.detachedTransforms.clear();
    for (const id of this.systemOrder) {
      this.state.systemVisible.set(id, true);
    }
    if (this.state.bodyPose !== "standing") {
      this.setBodyPose("standing", { frameDesktop: true, recordHistory: false });
    }
    this.applyDissectionState();
    this.applyVisibilityAndHighlights();
    this.callbacks.onHistoryChange?.(this.history.summary());
  }

  focusStructure(structureId) {
    const s = this.structuresById.get(structureId);
    if (!s) return;
    const off = this.getStructureWorldOffset(structureId);
    this.orbit.goalTarget.set(
      s.centroid[0] + off[0],
      s.centroid[1] + off[1],
      s.centroid[2] + off[2]
    );
    const diag = Math.hypot(
      s.bbox_max[0] - s.bbox_min[0],
      s.bbox_max[1] - s.bbox_min[1],
      s.bbox_max[2] - s.bbox_min[2]
    );
    this.orbit.goalDistance = Math.max(0.32, Math.min(2.2, diag * 2.6 + 0.25));
  }

  getActiveSpreadOffset() {
    if (this.state.mode !== "spread" || this.state.explodeFactor <= 0.001) {
      return [0, 0, 0];
    }
    const targetSys =
      this.state.selectedId !== null
        ? this.structuresById.get(this.state.selectedId)?.system_id
        : this.state.carouselSystemId;
    if (!targetSys) return [0, 0, 0];
    return this._liveSpreadOffsets.get(targetSys) || [0, 0, 0];
  }

  focusRegion(preset) {
    if (!preset) {
      this.orbit.goalTarget.set(0, 0.88, 0);
      this.orbit.goalYaw = 0;
      this.orbit.goalPitch = 0.08;
      this.orbit.goalDistance =
        this.state.mode === "spread"
          ? 2.45 + this.state.explodeFactor * 2.85
          : this.state.mode === "radial"
            ? 2.45 + this.state.explodeFactor * 2.05
            : 2.45;
      return;
    }
    const spreadOff = this.getActiveSpreadOffset();
    const liftY = this.state.mode === "radial" ? 0.68 * this.state.explodeFactor : 0;
    this.orbit.goalTarget.set(
      preset.centroid[0] + spreadOff[0],
      preset.centroid[1] + spreadOff[1] + liftY,
      preset.centroid[2] + spreadOff[2]
    );
    const diag = Math.hypot(
      preset.bbox_max[0] - preset.bbox_min[0],
      preset.bbox_max[1] - preset.bbox_min[1],
      preset.bbox_max[2] - preset.bbox_min[2]
    );
    this.orbit.goalDistance = Math.max(0.45, Math.min(2.4, diag * 1.65));
  }

  applyDissectionState() {
    const visibleForSpread = this.systemOrder
      .filter((id) => Boolean(this.state.systemVisible.get(id)))
      .map((id) => ({ id, width: this._systemBaseWidths.get(id) ?? 0.68 }));
    this._liveSpreadOffsets = computeDynamicSpreadOffsets(
      visibleForSpread,
      this.state.explodeFactor,
      {
        layout: this.state.spreadLayout,
        activeSystemId: this.state.carouselSystemId,
        gapMeters: 0.24,
      }
    );

    const radialLiftY = this.state.mode === "radial" ? 0.68 * this.state.explodeFactor : 0;
    this.rootGroup.updateMatrixWorld(true);
    const invRoot = this._tmpWorldMat.copy(this.rootGroup.matrixWorld).invert();

    for (const rec of this.systems.values()) {
      const batched = rec.batchedMesh;
      if (!batched) continue;
      const sysOff = this._liveSpreadOffsets.get(rec.def.id) || [0, 0, 0];
      for (const [instanceId, structId] of rec.partsByBatchIndex.entries()) {
        const detached = this.detachedTransforms.get(structId);
        if (detached) {
          if (detached.space === "world") {
            this._tempMatrix.multiplyMatrices(invRoot, detached.matrix);
          } else {
            this._tempMatrix.copy(detached.matrix);
          }
          batched.setMatrixAt(instanceId, this._tempMatrix);
          continue;
        }
        const s = this.structuresById.get(structId);
        if (!s) continue;
        const off = computeStructureOffset(
          s,
          this.state.mode,
          this.state.explodeFactor,
          sysOff,
          this.state.drilldownIds,
          this.state.localExplode
        );
        this._tempMatrix.makeTranslation(off[0], off[1] + radialLiftY, off[2]);
        batched.setMatrixAt(instanceId, this._tempMatrix);
      }
    }
    this.picker.markDirty();
    this._syncContactShadow();
    this._syncGuideLines();
    this._syncFocusOverlay();
    this._syncPinPosition();
  }

  setVisualMode(mode) {
    this.state.visualMode = mode;
    this.applyVisibilityAndHighlights();
  }

  getWorldScale() {
    return this.rootGroup.scale.x;
  }

  setWorldPose(pos, scale) {
    this.rootGroup.position.set(pos[0], pos[1], pos[2]);
    this.rootGroup.scale.setScalar(scale);
    this.rootGroup.updateMatrixWorld(true);
    this.refreshAxialClipPlane();
    this._syncContactShadow();
  }

  /**
   * Unified world-space transform matrix for any structure (`batch.matrixWorld * instanceMatrix`).
   * Shared by picking, pins, labels, overlays, and camera framing.
   */
  getStructureWorldMatrix(structureId, outMatrix = new this.THREE.Matrix4()) {
    const s = this.structuresById.get(structureId);
    if (!s) return outMatrix.identity();
    const rec = this.systems.get(s.system_id);
    const batched = rec?.batchedMesh;
    const instanceId = rec?.batchIndexByStructureId.get(structureId);
    if (batched && instanceId !== undefined) {
      batched.updateMatrixWorld(true);
      batched.getMatrixAt(instanceId, this._tmpInstMat);
      return outMatrix.multiplyMatrices(batched.matrixWorld, this._tmpInstMat);
    }
    const off = this.getStructureWorldOffset(structureId);
    this.rootGroup.updateMatrixWorld(true);
    this._tmpInstMat.makeTranslation(off[0], off[1], off[2]);
    return outMatrix.multiplyMatrices(this.rootGroup.matrixWorld, this._tmpInstMat);
  }

  getStructureWorldOffset(structureId) {
    const s = this.structuresById.get(structureId);
    if (!s) return [0, 0, 0];
    const detached = this.detachedTransforms.get(structureId);
    if (detached) {
      const bodyMat = this._entryToBodyMatrix(detached);
      const c = new this.THREE.Vector3(s.centroid[0], s.centroid[1], s.centroid[2]);
      const moved = c.clone().applyMatrix4(bodyMat);
      return [moved.x - c.x, moved.y - c.y, moved.z - c.z];
    }
    const sysOff = this._liveSpreadOffsets.get(s.system_id) || [0, 0, 0];
    const off = computeStructureOffset(
      s,
      this.state.mode,
      this.state.explodeFactor,
      sysOff,
      this.state.drilldownIds,
      this.state.localExplode
    );
    if (this.state.mode === "radial") {
      return [off[0], off[1] + 0.68 * this.state.explodeFactor, off[2]];
    }
    return off;
  }

  pickWithRay(raycaster, { maxDistance = Infinity } = {}) {
    const clipPlane = this.state.clipAxis !== "off" ? this.clipPlane : null;
    const res = this.picker.pick(raycaster.ray, this.rootGroup, this.systems, {
      clipPlane,
      maxDistance,
    });
    this.telemetry.pickMsP95 = this.picker.pickMsP95;
    return res;
  }

  /**
   * Reference Three.js `BatchedMesh.raycast` implementation retained for parity
   * and speedup verification in `scripts/verify_m6.mjs`.
   */
  pickWithRayReference(raycaster, { maxDistance = Infinity } = {}) {
    const targets = [];
    for (const rec of this.systems.values()) {
      if (rec.batchedMesh && rec.batchedMesh.visible) {
        targets.push(rec.batchedMesh);
      }
    }
    if (targets.length === 0) return null;
    const hits = raycaster.intersectObjects(targets, false);
    const clipActive = this.state.clipAxis !== "off";
    for (const hit of hits) {
      if (hit.distance > maxDistance) break;
      if (clipActive && this.clipPlane.distanceToPoint(hit.point) < 0) continue;
      const sysId = hit.object?.userData?.systemId;
      const rec = this.systems.get(sysId);
      if (!rec || hit.batchId === undefined) continue;
      const structureId = rec.partsByBatchIndex.get(hit.batchId);
      if (structureId !== undefined) {
        return { structureId, point: hit.point.clone(), distance: hit.distance };
      }
    }
    return null;
  }

  applyVisibilityAndHighlights() {
    const ghostActive = this.state.ghostOthers && this.state.selectedId !== null;
    const visMode = this.state.visualMode;

    for (const [systemId, rec] of this.systems.entries()) {
      const batched = rec.batchedMesh;
      if (!batched) continue;

      const sysShown =
        this.state.isolatedId !== null ||
        (this.state.drilldownIds !== null && this.state.drilldownIds.size > 0) ||
        Boolean(this.state.systemVisible.get(systemId));
      batched.visible = sysShown;

      const useGhost =
        ghostActive ||
        visMode === "xray" ||
        (visMode === "ghost_skeleton" && systemId !== "skeletal");
      batched.material = useGhost ? rec.ghostMaterial : rec.solidMaterial;

      for (const [instanceId, structId] of rec.partsByBatchIndex.entries()) {
        const s = this.structuresById.get(structId);
        if (!s) continue;
        const vis = isStructureVisible(s, this.state);
        batched.setVisibleAt(instanceId, vis);
        this._setInstanceColor(batched, instanceId, structId);
      }
    }

    this.picker.markDirty();
    this._syncContactShadow();
    this._syncFocusOverlay();
    this._syncPinPosition();
  }

  _updateStructureColor(structId) {
    const s = this.structuresById.get(structId);
    if (!s) return;
    const rec = this.systems.get(s.system_id);
    if (!rec?.batchedMesh) return;
    const instanceId = rec.batchIndexByStructureId.get(structId);
    if (instanceId === undefined) return;
    this._setInstanceColor(rec.batchedMesh, instanceId, structId);
  }

  _setInstanceColor(batched, instanceId, structId) {
    if (structId === this.state.selectedId) {
      this._tempColor.setHex(COLOR_SELECT);
    } else if (structId === this.state.hoveredId) {
      this._tempColor.setHex(COLOR_HOVER);
    } else {
      this._tempColor.setHex(COLOR_WHITE);
    }
    batched.setColorAt(instanceId, this._tempColor);
  }

  _syncFocusOverlay() {
    if (this.focusOverlayMesh) {
      this.rootGroup.remove(this.focusOverlayMesh);
      this.focusOverlayMesh = null;
    }
    if (!this.state.ghostOthers || this.state.selectedId === null) {
      return;
    }
    const s = this.structuresById.get(this.state.selectedId);
    if (!s) return;
    const rec = this.systems.get(s.system_id);
    const geo = rec?.partGeometries.get(s.id);
    if (!geo) return;

    const off = this.getStructureWorldOffset(s.id);
    const mesh = new this.THREE.Mesh(geo, this.focusOverlayMat);
    mesh.position.set(off[0], off[1], off[2]);
    mesh.renderOrder = 2;
    this.focusOverlayMesh = mesh;
    this.rootGroup.add(mesh);
  }

  _pickAtClientPos(clientX, clientY) {
    const canvas = this.sceneEl.canvas;
    const camera = this.sceneEl.camera;
    if (!canvas || !camera) return null;

    const rect = canvas.getBoundingClientRect();
    this.pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;

    this.raycaster.setFromCamera(this.pointerNdc, camera);
    const hit = this.pickWithRay(this.raycaster);
    return hit ? hit.structureId : null;
  }
}
