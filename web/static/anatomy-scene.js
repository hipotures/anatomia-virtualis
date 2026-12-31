// A-Frame 1.8.0 / Three.js r184 GPU-batched anatomy renderer (`THREE.BatchedMesh`),
// desktop orbit/pan/zoom camera rig, clipping plane, ghosting, and `batchId` raycast picking.

import {
  appendSplitTriangles,
  SPLIT_MARGIN,
  STATIC_CUT_MARGIN,
  collectDrilldownSet,
  collectLocalExplodeSet,
  collectParentBranchSet,
  collectRegionLayerSet,
  collectWindowPeelSet,
  computeBodyPoseTransform,
  computeClippingPlane,
  computeDrilldownFraming,
  computeDynamicSpreadOffsets,
  computeFreehandClippingPlane,
  computeStructureOffset,
  computeSystemSpreadOffset,
  isCutaneousNerve,
  isStructureVisible,
} from "./dissection.js";
import {
  clampPointToBounds,
  constrainOrbitPose,
  getEnvironmentCameraBounds,
} from "./camera-bounds.js";
import { createStudioLights } from "./studio-lights.js";
import { buildLab, installLighting } from "./lighting.js";
import { surfaceTag } from "./cut-surface.js";
import { sectionPlanes } from "./sections.js";
import { eyeBounds } from "./eyes.js";
import { DissectionHistory } from "./dissection-history.js";
import {
  clipTissueSide,
  createGhostMaterial,
  createTissueBatchedMaterial,
  createTissuePaletteTexture,
  createGrainTexture,
  defaultTissueSide,
  paletteModeIndex,
} from "./materials.js";
import { AnatomyPicker } from "./picking.js";
import { TheatrumAnatomicum } from "./theatrum.js";
import {
  clampModelPoseToFloor,
  computeCanonicalAnatomyPivot,
  computeFloorStandingPose,
  computeHeightNormalizationScale,
} from "./vr-logic.js";

const COLOR_WHITE = 0xffffff;
const SWEEP_PIVOT_Y = .9, SWEEP_TRAVEL = .025, SWEEP_MIN_DOT = Math.cos(Math.PI / 60);
const SWEEP_CHORD = Math.sqrt(2 * (1 - SWEEP_MIN_DOT));
const COLOR_HOVER = 0x5eead4; // Crisp retro-tech teal hover sentinel
const COLOR_SELECT = 0x22d3ee; // High-contrast cyan selection sentinel (triggers cyan Fresnel rim)

// Front-to-back opaque draw order: superficial muscles populate depth buffer first so
// mobile tiled GPUs (Adreno LRZ / Early-Z) reject occluded interior bones/organs/vessels/nerves.
const SYSTEM_RENDER_ORDER = Object.freeze({
  muscular: 1,
  connective: 2,
  skeletal: 3,
  visceral: 4,
  vascular: 5,
  nervous: 6,
  lymphatic: 7,
});

// Support radius of a manifest bounding box along the unit plane normal.
function projectedRadius(box, nx, ny, nz) {
  return Math.abs(nx) * box.hx + Math.abs(ny) * box.hy + Math.abs(nz) * box.hz;
}

export class AnatomyScene {
  constructor(sceneEl, callbacks = {}) {
    this.sceneEl = sceneEl;
    this.callbacks = callbacks;
    this.THREE = window.AFRAME.THREE;

    this.rootGroup = new this.THREE.Group();
    this.rootGroup.name = "anatomy-root";
    // Inner canonical pivot container: offsets skeletal X/Z center to (0, 0) and feet minY to 0,
    // and applies uniform height normalization (default 1.75 m) so ALL user rotation, scaling,
    // grabbing, and floor placement on `rootGroup` spin cleanly around the central vertical axis.
    this.pivotGroup = new this.THREE.Group();
    this.pivotGroup.name = "anatomy-pivot";
    this.rootGroup.add(this.pivotGroup);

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
      peelMode: "window", // "single" | "window" | "brush"
      peelWindowRadius: 0.06, // 6 cm AABB-distance window peel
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
      hideCutaneous: false,
      showFascia: false, // Hide deep fascia envelopes by default to reveal red muscles + cream tendons
      heightPreset: "1.75", // "1.65" | "1.75" | "1.85" | "raw"
    };

    // Direct organ grab overrides (`structureId -> { matrix: THREE.Matrix4, space: "world" | "body" }`)
    this.detachedTransforms = new Map();
    this._returnAnims = new Map(); // structureId -> { startMs, durationMs, fromPos, fromQuat, fromScale }
    this.history = new DissectionHistory(100);
    this._systemBaseWidths = new Map(); // systemId -> width in meters
    this._liveSpreadOffsets = new Map(); // systemId -> [dx, dy, dz]
    this.guideLines = null;

    // Shared real-time sectioning plane across all anatomical materials.
    // Persistent plane arrays prevent per-frame material mutations and shader recompiles.
    this.clipPlane = new this.THREE.Plane(new this.THREE.Vector3(0, 0, -1), 100);
    this._singleClipArray = [this.clipPlane];
    this.clipPlanes = [];
    this._materialsClipMode = "off"; // "off" | "single" | "multi" | "split"
    this._materialsClipCount = 0;
    this._modelFootLocalY = 0;
    this._canonicalPivot = { pivotX: 0, pivotY: 0, pivotZ: 0, rawHeight: 1.7041, fullMinY: 0, fullMaxY: 1.7041 };
    this._heightNormScale = 1.0;
    this._activeStandingHeightM = 1.75;
    this.floorYOffset = 0;
    this._preDrilldownPose = null;
    this._structureBounds = new Map();
    this._clipCulledIds = new Set();
    this._splitCulledIdsA = new Set();
    this._splitCulledIdsB = new Set();
    this._lastCullPlane = new this.THREE.Plane(new this.THREE.Vector3(0, 0, -1), 1e9);
    this._cullPlaneValid = false;
    this._cullTmpLocalPlane = new this.THREE.Plane();
    this._cullTmpMat = new this.THREE.Matrix4();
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
    // Single-draw selected-structure highlight mesh used alongside the static fast-path
    // so selecting a part keeps all 7 systems on 1-draw non-batched meshes.
    this.selectedHighlightMesh = null;
    this.selectedHighlightMat = null;

    // Desktop orbit camera state (spherical coords around target in meters).
    this.orbit = {
      target: new this.THREE.Vector3(0, 0.88, 0),
      goalTarget: new this.THREE.Vector3(0, 0.88, 0),
      yaw: 0.0,
      goalYaw: 0.0,
      pitch: 0.08,
      goalPitch: 0.08,
      distance: 2.72,
      goalDistance: 2.72,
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

    const params = new URLSearchParams(location.search);
    this.telemetry = {
      cutShader: params.get("cutShader") === "simple" ? "simple" : "pbr",
      cutIndex: params.get("cutIndex") === "full" ? "full" : "incremental",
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
      clipCulledCount: 0,
      indexBytes: 0,
      indexCpuMs: 0,
      indexRebuilds: 0,
      clipTotalCount: 0,
      standingHeightM: 1.75,
      rawBakedHeightM: 1.7041,
    };
    this._immersiveRendering = false;
    this._shaderQualityUniform = { value: 1.0 };
    this._tissueUniforms = {
      simpleCuts: this.telemetry.cutShader === "simple",
      grain: { value: createGrainTexture(this.THREE) },
      detail: { value: screenDetail() },
      paletteTex: { value: createTissuePaletteTexture(this.THREE) },
      paletteMode: { value: paletteModeIndex("realistic") },
      shaderQuality: this._shaderQualityUniform,
      pca:{value:1}, transmission:{value:0},depth:{value:null},viewport:{value:new this.THREE.Vector4()},
      aoStrength: { value: 0.72 },
      curvStrength: { value: 0.65 },
      explodeFactor: { value: 0.0 },
      radialLiftY: { value: 0.0 },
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
    // Smooth 2-halves split-body cut state (plane stored in body-local space so move/scale tracks rigidly)
    this.splitState = null;
    this._splitPlaneA = new this.THREE.Plane();
    this._splitPlaneB = new this.THREE.Plane();
    this._splitPlanesA = [this._splitPlaneA];
    this._splitPlanesB = [this._splitPlaneB];
    this._lastPickedSplitHalf = null;
    this.selectedHighlightMeshB = null;
    this.selectedHighlightMatB = null;
    this._splitTmpN = new this.THREE.Vector3();
    this._splitTmpP = new this.THREE.Vector3();
    this._splitTmpShift = new this.THREE.Vector3();
    this._splitTmpLocalPlane = new this.THREE.Plane();
    this._splitRayA = new this.THREE.Ray();
    this._splitRayB = new this.THREE.Ray();
    this._splitClipA = new this.THREE.Plane();
    this._splitClipB = new this.THREE.Plane();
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
    installLighting(this);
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

    this.studio = createStudioLights(this, lights);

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
      !this.splitState &&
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
    this.pivotGroup.add(group);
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
    this.pivotGroup.add(lines);
  }

  _syncGuideLines() {
    if (!this.guideLines) return;
    const segments = [];
    this.pivotGroup.updateMatrixWorld(true);
    const invRoot = this._tmpWorldMat.copy(this.pivotGroup.matrixWorld).invert();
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
      if (this.state.compareIds && !this.state.compareIds.has(structureId)) { this.state.compareIds=null;this.applyVisibilityAndHighlights(); }
    this.state.selectedId = structureId;
      this.state.ghostOthers = true;
      this.applyVisibilityAndHighlights();
    }
    this._pinChoice = null;
    this._syncPinPosition();
  }

  clearPin() {
    this.pinnedStructureId = null;
    if (this.pinMarker) this.pinMarker.visible = false;
  }

  _syncPinPosition() {
    if (this.pinnedStructureId === null || !this.pinMarker) return;
    const s = this.structuresById.get(this.pinnedStructureId);
    if (!s) return;
    const T = this.THREE;
    const rec = this.systems.get(s.system_id);
    const index = rec?.batchIndexByStructureId.get(s.id);
    const marker = this.pinMarker;
    marker.visible = Boolean(
      rec?.batchedMesh &&
        (rec.systemShown ?? rec.batchedMesh.visible) &&
        index !== undefined &&
        rec.batchedMesh.getVisibleAt(index)
    );
    if (!marker.visible) return;
    const world = this.getStructureWorldMatrix(s.id);
    this.pivotGroup.updateMatrixWorld(true);
    const local = this.pivotGroup.matrixWorld.clone().invert().multiply(world);
    const candidates = s.pin_anchors?.[rec.loadedLod];
    const camera = this.sceneEl.camera.getWorldPosition(new T.Vector3());
    const normal = new T.Matrix3().getNormalMatrix(world);
    const points = candidates?.length ? candidates : [{
      position: [s.centroid[0], s.bbox_max[1], s.centroid[2]], normal: [0,1,0],
    }];
    const key = [s.id, rec.loadedLod, this.picker.version];
    const refresh = !this._pinChoice || this._pinChoice.key !== key.join("/");
    let best = -Infinity;
    let chosen;
    for (const a of points) {
      const point = new T.Vector3(...a.position).applyMatrix4(world);
      if (this.clipPlanes.some(p => p.distanceToPoint(point) < 0)) continue;
      const view = camera.clone().sub(point);
      const distance = view.length();
      const alignment = view.normalize().dot(new T.Vector3(...a.normal).applyNormalMatrix(normal));
      if (!refresh && a !== this._pinChoice.anchor) continue;
      const obscured = refresh && !this.state.ghostOthers &&
        this.pickWithRay(new T.Raycaster(camera, view.negate()), {maxDistance:distance-0.0005});
      const score = alignment - (obscured ? 3 : 0);
      if (score > best) { best = score; chosen = a; }
    }
    if (!chosen) { marker.visible = false; this._pinChoice = null; return; }
    this._pinChoice = {key:key.join("/"), anchor:chosen};
    marker.position.set(...chosen.position).applyMatrix4(local);
    marker.quaternion.setFromUnitVectors(this._upVec,
      new T.Vector3(...chosen.normal).applyNormalMatrix(new T.Matrix3().getNormalMatrix(local)));
  }

  _bindPointerControls() {
    const canvas = this.sceneEl.canvas;
    if (!canvas) return;

    canvas.addEventListener("contextmenu", (e) => e.preventDefault());

    this._desktopPeel = null; // { startX, startY, dragging, lastMs, stroke }
    this._activePeelStroke = null; // { layer, ids: number[], seen: Set<number> }
    this._depthStack = null; // { clientX, clientY, pickerVersion, hits, index }
    this._depthPickGhosted = false;
    this._lastPickRay = null; // cloned { origin, direction } for VR "Next Behind"
    this._touchPoints = new Map(); // pointerId -> { x, y }
    this._touchGesture = null;

    const getTouchMetrics = () => {
      const pts = [...this._touchPoints.values()];
      if (pts.length < 2) return null;
      const dx = pts[1].x - pts[0].x;
      const dy = pts[1].y - pts[0].y;
      return {
        midX: (pts[0].x + pts[1].x) * 0.5,
        midY: (pts[0].y + pts[1].y) * 0.5,
        dist: Math.max(12, Math.hypot(dx, dy)),
      };
    };

    const getZoomMax = () => {
      const aspect = this.sceneEl.camera?.aspect || (window.innerWidth / Math.max(1, window.innerHeight));
      return aspect < 1.0 || this.state.mode === "spread" ? 22.0 : 7.5;
    };

    const handleTouchEnd = (e) => {
      if (!this._touchPoints.has(e.pointerId)) return;
      this._touchPoints.delete(e.pointerId);
      const tg = this._touchGesture;
      if (!tg) return;

      if (this._touchPoints.size === 1) {
        const [rem] = this._touchPoints.values();
        tg.lastX = rem.x;
        tg.lastY = rem.y;
        tg.multiTouchUsed = true;
        return;
      }

      if (this._touchPoints.size > 1) {
        const m = getTouchMetrics();
        if (m) {
          tg.lastMidX = m.midX;
          tg.lastMidY = m.midY;
          tg.lastDist = m.dist;
        }
        return;
      }

      // All fingers lifted.
      this._touchGesture = null;
      const durationMs = performance.now() - tg.startMs;
      const isQuickTap = !tg.multiTouchUsed && durationMs < 250 && tg.maxTravel < 8;

      if (tg.mode === "brush-peel") {
        if (tg.strokeStarted) {
          const peeled = this.endPeelStroke();
          if (peeled > 0) this.callbacks.onPeelBatch?.(peeled, "brush");
        } else if (isQuickTap) {
          const hitId = this._pickAtClientPos(e.clientX, e.clientY);
          if (hitId !== null) {
            const count = this.peelAtHit(hitId, this.lastHit?.point || null, { mode: "single" });
            if (count > 0) this.callbacks.onPeelBatch?.(count, "brush");
          }
        }
        return;
      }

      if (isQuickTap) {
        const hitId = this._pickAtClientPos(e.clientX, e.clientY);
        if (this.state.peelingMode && !this.state.examMode && hitId !== null) {
          const count = this.peelAtHit(hitId, this.lastHit?.point || null, {
            mode: this.state.peelMode,
          });
          if (count > 0) this.callbacks.onPeelBatch?.(count, this.state.peelMode);
        } else {
          if (!this.callbacks.onPick?.(hitId, this.lastHit)) this.selectStructure(hitId);
        }
      }
    };

    canvas.addEventListener("pointerdown", (e) => {
      if (this._dissectionAnim) this._dissectionAnim.frameDesktop = false;

      if (e.pointerType === "touch") {
        window.__AV_MOBILE_UI__?.setCamPopover?.(false);
        this._touchPoints.set(e.pointerId, { x: e.clientX, y: e.clientY });
        canvas.setPointerCapture?.(e.pointerId);

        if (this._touchPoints.size === 1) {
          const isBrush =
            this.state.peelingMode && !this.state.examMode && this.state.peelMode === "brush";
          this._touchGesture = {
            mode: isBrush ? "brush-peel" : "tap-or-orbit",
            startX: e.clientX,
            startY: e.clientY,
            lastX: e.clientX,
            lastY: e.clientY,
            startMs: performance.now(),
            maxTravel: 0,
            multiTouchUsed: false,
            strokeStarted: false,
            peelLastMs: 0,
            lastMidX: e.clientX,
            lastMidY: e.clientY,
            lastDist: 0,
          };
        } else {
          // Second finger landed: cancel any pending tap/peel and switch to 2-finger gesture.
          if (this._touchGesture?.mode === "brush-peel" && this._touchGesture.strokeStarted) {
            const peeled = this.endPeelStroke();
            if (peeled > 0) this.callbacks.onPeelBatch?.(peeled, "brush");
          }
          const m = getTouchMetrics();
          this._touchGesture = {
            ...(this._touchGesture || {}),
            mode: "two-finger",
            multiTouchUsed: true,
            strokeStarted: false,
            lastMidX: m?.midX ?? e.clientX,
            lastMidY: m?.midY ?? e.clientY,
            lastDist: m?.dist ?? 12,
          };
        }
        return;
      }

      // In active Peel mode, LPM (without Shift) runs Click-Window/Single or Drag-Peel
      // without rotating the orbit camera; camera orbit stays on RMB / MMB / Shift+LMB.
      if (this.state.peelingMode && !this.state.examMode && e.button === 0 && !e.shiftKey) {
        const hitId = this._pickAtClientPos(e.clientX, e.clientY);
        const stroke = this.beginPeelStroke();
        const immediateBrush = this.state.peelMode === "brush";
        this._desktopPeel = {
          startX: e.clientX,
          startY: e.clientY,
          dragging: immediateBrush,
          lastMs: performance.now(),
          stroke,
          initialHitId: hitId,
          initialHitPoint: this.lastHit?.point ? this.lastHit.point.clone() : null,
        };
        if (immediateBrush && hitId !== null) {
          this.stepPeelStroke(hitId);
        }
        canvas.setPointerCapture?.(e.pointerId);
        return;
      }
      const selected = this.state.selectedId;
      if (!this.state.examMode && !this.state.peelingMode && this.isOrganDetached(selected) &&
          !this.state.lockedIds.has(selected) && this._pickAtClientPos(e.clientX,e.clientY) === selected) {
        const T=this.THREE, camera=this.sceneEl.camera;
        const center=new T.Vector3(...this.structuresById.get(selected).centroid).applyMatrix4(this.getStructureWorldMatrix(selected));
        const plane = new T.Plane().setFromNormalAndCoplanarPoint(camera.getWorldDirection(new T.Vector3()),this.lastHit.point);
        this.dragPart={selected,plane,center,contact:this.lastHit.point.clone(),matrix:this.getStructureWorldMatrix(selected),
          original:this.detachedTransforms.get(selected),x:e.clientX,y:e.clientY,rotate:e.button===2 || e.shiftKey};
        canvas.setPointerCapture(e.pointerId);
        return;
      }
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
      if (e.pointerType === "touch") {
        if (!this._touchPoints.has(e.pointerId) || !this._touchGesture) return;
        this._touchPoints.set(e.pointerId, { x: e.clientX, y: e.clientY });
        const tg = this._touchGesture;

        if (this._touchPoints.size >= 2) {
          const m = getTouchMetrics();
          if (!m) return;
          const dmx = m.midX - tg.lastMidX;
          const dmy = m.midY - tg.lastMidY;
          const scale = tg.lastDist / m.dist;
          tg.lastMidX = m.midX;
          tg.lastMidY = m.midY;
          tg.lastDist = m.dist;

          // Pinch zoom
          if (Math.abs(1 - scale) > 0.002 && Number.isFinite(scale)) {
            this.orbit.goalDistance = Math.max(
              0.25,
              Math.min(getZoomMax(), this.orbit.goalDistance * Math.max(0.75, Math.min(1.33, scale)))
            );
          }
          // In Brush Peel mode, 2-finger drag orbits so the user never needs to exit Peel.
          if (this.state.peelingMode && this.state.peelMode === "brush") {
            this.orbit.goalYaw -= dmx * 0.0065;
            this.orbit.goalPitch = Math.max(
              -1.35,
              Math.min(1.35, this.orbit.goalPitch + dmy * 0.0065)
            );
          } else {
            const panSpeed = this.orbit.distance * 0.0014;
            const rightX = Math.cos(this.orbit.goalYaw);
            const rightZ = -Math.sin(this.orbit.goalYaw);
            this.orbit.goalTarget.x -= dmx * panSpeed * rightX;
            this.orbit.goalTarget.z -= dmx * panSpeed * rightZ;
            this.orbit.goalTarget.y += dmy * panSpeed;
          }
          this._constrainOrbitGoals();
          return;
        }

        // Single-finger drag
        if (tg.multiTouchUsed) return;
        const dx = e.clientX - tg.lastX;
        const dy = e.clientY - tg.lastY;
        tg.lastX = e.clientX;
        tg.lastY = e.clientY;
        tg.maxTravel = Math.max(tg.maxTravel, Math.hypot(e.clientX - tg.startX, e.clientY - tg.startY));

        if (tg.mode === "brush-peel") {
          if (tg.maxTravel < 6) return;
          if (!tg.strokeStarted) {
            this.beginPeelStroke();
            tg.strokeStarted = true;
            const firstHit = this._pickAtClientPos(tg.startX, tg.startY);
            if (firstHit !== null) this.stepPeelStroke(firstHit);
          }
          const now = performance.now();
          if (now - tg.peelLastMs >= 33) {
            tg.peelLastMs = now;
            const hitId = this._pickAtClientPos(e.clientX, e.clientY);
            if (hitId !== null) this.stepPeelStroke(hitId);
          }
          return;
        }

        if (tg.maxTravel >= 5) {
          this.orbit.goalYaw -= dx * 0.0072;
          this.orbit.goalPitch = Math.max(
            -1.35,
            Math.min(1.35, this.orbit.goalPitch + dy * 0.0072)
          );
          this._constrainOrbitGoals();
        }
        return;
      }

      if (this._desktopPeel) {
        const dp = this._desktopPeel;
        const moved = Math.hypot(e.clientX - dp.startX, e.clientY - dp.startY);
        if (!dp.dragging && moved >= 5) {
          dp.dragging = true;
          // Anchor the drag stroke on the initial surface layer so holding/dragging
          // cannot drill straight through deeper layers.
          if (dp.initialHitId !== null) {
            this.stepPeelStroke(dp.initialHitId);
          }
        }
        if (dp.dragging) {
          const now = performance.now();
          if (now - dp.lastMs >= 33) { // ~30 Hz Drag-Peel throttle
            dp.lastMs = now;
            const hitId = this._pickAtClientPos(e.clientX, e.clientY);
            if (hitId !== null) this.stepPeelStroke(hitId);
          }
        }
        return;
      }
      if (this.dragPart) {
        const {selected,plane,contact,center,matrix,x,y,rotate}=this.dragPart;
        const T=this.THREE;
        let delta=new T.Matrix4();
        if (rotate) {
          const q=this.sceneEl.camera.getWorldQuaternion(new T.Quaternion());
          const turn=new T.Quaternion().setFromEuler(new T.Euler((e.clientY-y)*0.01,(e.clientX-x)*0.01,0));
          turn.premultiply(q).multiply(q.invert());
          delta.makeTranslation(...center.toArray()).multiply(new T.Matrix4().makeRotationFromQuaternion(turn))
            .multiply(new T.Matrix4().makeTranslation(...center.clone().negate().toArray()));
        } else {
          const rect=canvas.getBoundingClientRect();
          this.raycaster.setFromCamera({x:(e.clientX-rect.left)*2/rect.width-1,y:1-(e.clientY-rect.top)*2/rect.height},this.sceneEl.camera);
          const point=this.raycaster.ray.intersectPlane(plane,new T.Vector3());
          if (!point) return;
          delta.makeTranslation(...point.sub(contact).toArray());
        }
        this.setDetachedOrganMatrix(selected,delta.multiply(matrix));
        return;
      }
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
        this._constrainOrbitGoals();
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

    const finishPeel = () => {
      if (!this._desktopPeel) return;
      const dp = this._desktopPeel;
      this._desktopPeel = null;
      if (dp.dragging) {
        const peeled = this.endPeelStroke();
        if (peeled > 0) this.callbacks.onPeelBatch?.(peeled, "brush");
      } else {
        // Discarded empty drag stroke; perform single-click Window or Single peel.
        this._activePeelStroke = null;
        if (dp.initialHitId !== null) {
          const count = this.peelAtHit(dp.initialHitId, dp.initialHitPoint, {
            mode: this.state.peelMode,
          });
          if (count > 0) this.callbacks.onPeelBatch?.(count, this.state.peelMode);
        }
      }
    };
    const finishPart = () => {
      if (!this._desktopPeel) {
        // fall through
      } else {
        finishPeel();
        return;
      }
      if (!this.dragPart) return;
      const {selected,original}=this.dragPart;
      this.dragPart=null;
      this.commitDetachedOrganHistory(selected,original);
    };
    canvas.addEventListener("lostpointercapture", (e) => {
      if (e.pointerType === "touch") return handleTouchEnd(e);
      finishPart();
    });
    canvas.addEventListener("pointercancel", (e) => {
      if (e.pointerType === "touch") return handleTouchEnd(e);
    });
    canvas.addEventListener("pointerup", (e) => {
      if (e.pointerType === "touch") return handleTouchEnd(e);
      if (this._desktopPeel) return finishPeel();
      if (this.dragPart) return finishPart();
      const wasClick = this.orbit.dragging && this.orbit.movedDist < 5 && e.button === 0;
      this.orbit.dragging = false;
      this.orbit.panning = false;
      if (wasClick) {
        const hitId = this._pickAtClientPos(e.clientX, e.clientY);
        if (this.state.peelingMode && !this.state.examMode && hitId !== null) {
          const count = this.peelAtHit(hitId, this.lastHit?.point || null, {
            mode: this.state.peelMode,
          });
          if (count > 0) this.callbacks.onPeelBatch?.(count, this.state.peelMode);
        } else {
          if (!this.callbacks.onPick?.(hitId, this.lastHit)) this.selectStructure(hitId);
        }
      }
    });

    canvas.addEventListener("dblclick", (e) => {
      if (this.sceneEl.is("vr-mode") || this.state.passthroughActive) return;
      const hitId = this._pickAtClientPos(e.clientX, e.clientY);
      if (hitId !== null) {
        this.selectStructure(hitId, { focusCamera: true });
        return;
      }
      if (this._dissectionAnim) this._dissectionAnim.frameDesktop = false;
      this.rootGroup.updateMatrixWorld(true);
      const center = this._tmpVec3.set(0, 0.86, 0).applyMatrix4(this.rootGroup.matrixWorld);
      if (this.state.bodyPose === "standing") {
        this.orbit.goalTarget.x = center.x;
        this.orbit.goalTarget.z = center.z;
      } else {
        this.orbit.goalTarget.copy(center);
      }
      this._constrainOrbitGoals();
    });

    canvas.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        if (e.altKey && !this.state.examMode) {
          const step = e.deltaY >= 0 ? 1 : -1;
          this.cycleDepthPick(e.clientX, e.clientY, step);
          return;
        }
        if (this._dissectionAnim) this._dissectionAnim.frameDesktop = false;
        const bounds = this.getCameraBounds();
        const scale = Math.exp(e.deltaY * 0.0011);
        const curEff = this._effectiveOrbitDistance ?? this.orbit.goalDistance;
        const baseDist =
          e.deltaY < 0 ? Math.min(this.orbit.goalDistance, curEff) : this.orbit.goalDistance;
        let nextDist = Math.max(0.25, Math.min(7.5, baseDist * scale));
        if (bounds) {
          const constrained = constrainOrbitPose(
            [this.orbit.goalTarget.x, this.orbit.goalTarget.y, this.orbit.goalTarget.z],
            this.orbit.goalYaw,
            this.orbit.goalPitch,
            nextDist,
            bounds
          );
          if (e.deltaY > 0) {
            nextDist = Math.min(nextDist, Math.max(curEff, constrained.maxWallDistance));
          }
          this.orbit.goalTarget.set(
            constrained.target[0],
            constrained.target[1],
            constrained.target[2]
          );
          this.orbit.goalPitch = constrained.pitch;
        }
        this.orbit.goalDistance = nextDist;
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

  getCameraBounds() {
    const env = this.state.environment;
    const center =
      env === "theatrum" && this.theatrum?.group
        ? [
            this.theatrum.group.position.x,
            this.theatrum.group.position.y,
            this.theatrum.group.position.z,
          ]
        : env === "lab" && this.lab
          ? [this.lab.position.x, this.lab.position.y, this.lab.position.z]
          : [0, 0, 0];
    return getEnvironmentCameraBounds(env, {
      passthroughActive: this.state.passthroughActive,
      center,
    });
  }

  _constrainOrbitGoals() {
    const bounds = this.getCameraBounds();
    if (!bounds) return;
    const target = clampPointToBounds(
      [this.orbit.goalTarget.x, this.orbit.goalTarget.y, this.orbit.goalTarget.z],
      bounds,
      { forTarget: true }
    );
    const pose = constrainOrbitPose(
      target,
      this.orbit.goalYaw,
      this.orbit.goalPitch,
      this.orbit.goalDistance,
      bounds
    );
    this.orbit.goalTarget.set(pose.target[0], pose.target[1], pose.target[2]);
    this.orbit.goalPitch = pose.pitch;
  }

  _applyDesktopCamera() {
    if (this.sceneEl.is("vr-mode") || this.state.passthroughActive) return;
    const camEl = document.getElementById("cam");
    if (!camEl?.object3D) return;

    const bounds = this.getCameraBounds();
    const pose = constrainOrbitPose(
      [this.orbit.target.x, this.orbit.target.y, this.orbit.target.z],
      this.orbit.yaw,
      this.orbit.pitch,
      this.orbit.distance,
      bounds
    );
    this._effectiveOrbitDistance = pose.distance;
    if (bounds) {
      this.orbit.target.set(pose.target[0], pose.target[1], pose.target[2]);
      this.orbit.pitch = pose.pitch;
    }

    // Note: camEl.object3D is a THREE.Group (not a THREE.Camera), so Object3D.lookAt()
    // would point +Z toward the target and turn the child PerspectiveCamera (-Z) 180° away.
    // Matrix4.lookAt(eye, target, up) produces the proper camera-facing (-Z) orientation.
    camEl.object3D.position.set(pose.eye[0], pose.eye[1], pose.eye[2]);
    this._lookMat.lookAt(camEl.object3D.position, this.orbit.target, this._upVec);
    camEl.object3D.quaternion.setFromRotationMatrix(this._lookMat);
    this.telemetry.scaleFactor = Number((2.72 / Math.max(0.25, pose.distance)).toFixed(2));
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
      onTock: () => {
        self._capturePostRenderTelemetry();
        self.callbacks.afterFrame?.();
      },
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

  _createGhost(rec, { batched = false, splitB = false } = {}) {
    return createGhostMaterial(
      this.THREE,
      rec.def.default_color || (splitB ? "#7dd3fc" : "#cccccc"),
      this._tissueUniforms,
      splitB ? this._splitPlanesB : this.clipPlanes,
      { xr: this._immersiveRendering, batched, splitB }
    );
  }

  _clipSide(systemId) {
    return clipTissueSide(this.THREE, systemId, this._tissueUniforms.detail.value);
  }

  setImmersiveRendering(enabled) {
    if (this._immersiveRendering === enabled) return;
    this._immersiveRendering = enabled;
    this.studio.update();
    this._tissueUniforms.detail.value = enabled ? 0 : screenDetail();
    for (const [systemId, rec] of this.systems) {
      if (!rec.batchedMesh) continue;
      if (systemId === "vascular" && this.clipPlanes.length) {
        const materials = [rec.solidMaterial, rec.fastSolidMaterial, rec.splitSolidMatB];
        if (this.structuresById.get(this.state.selectedId)?.system_id === systemId)
          materials.push(this.selectedHighlightMat, this.selectedHighlightMatB);
        for (const mat of materials) {
          if (!mat) continue;
          mat.side = this._clipSide(systemId);
          mat.needsUpdate = true;
        }
      }
      rec.ghostMaterial.dispose();
      rec.fastGhostMaterial.dispose();
      rec.ghostMaterial = this._createGhost(rec, { batched: true });
      rec.fastGhostMaterial = this._createGhost(rec);
      if (rec.splitGhostMatB) {
        rec.splitGhostMatB.dispose();
        rec.splitGhostMatB = this._createGhost(rec, { splitB: true });
      }
      this._syncSystemRenderMode(systemId);
    }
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
      this.applyDissectionState(null, { fastOnly: rawT < 1 });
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

    // Step smooth 2-halves Split-Body separation / rejoining animation
    if (this.splitState) {
      const sp = this.splitState;
      if (!sp.closing && sp.pendingSystems.size) this._refineSplitSystem();
      const rawT = Math.min(1, ((sp.pausedAt ?? now) - sp.startMs) / Math.max(1, sp.durationMs));
      const eased = 1 - Math.pow(1 - rawT, 3);
      const nextGap = sp.startGap + (sp.targetGap - sp.startGap) * eased;
      const finish = rawT >= 1 && (sp.closing || sp.currentGap !== sp.targetGap);
      if (Math.abs(nextGap - sp.currentGap) > 1e-5 || finish) {
        sp.currentGap = rawT >= 1 ? sp.targetGap : nextGap;
        if (sp.closing && rawT >= 1) {
          this._finalizeClearSplit();
        } else {
          this._syncSplitHalves();
        }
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
      this._constrainOrbitGoals();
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
    this.studio.update();
    this.renderDepth();
  }

  _capturePostRenderTelemetry() {
    const now = performance.now();
    this._fpsFrames += 1;
    const elapsed = now - this._fpsWindowStart;
    if (elapsed >= 450) {
      const renderer = this.sceneEl.renderer;
      const info = renderer?.info?.render;
      const memory=renderer?.info?.memory;
    this.telemetry.geometryCount=memory?.geometries;
    this.telemetry.textureCount=memory?.textures;
    this.telemetry.geometryBytes=[...this.systems.values()].reduce((sum,rec)=>{
      const geo=rec.batchedMesh?.geometry;
      return geo?sum+geo.index.array.byteLength+Object.values(geo.attributes).reduce((n,a)=>n+a.array.byteLength,0):sum;
    },0);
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
      this.telemetry.drawCalls = info ? info.calls + (this.extraCalls||0) : 0;
      this.telemetry.triangles = info ? info.triangles + (this.extraTriangles||0) : 0;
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
    this._tissueUniforms.eyeLeft = { value: eyeBounds(this.THREE, manifest.structures, "l") };
    this._tissueUniforms.eyeRight = { value: eyeBounds(this.THREE, manifest.structures, "r") };
    this._tissueUniforms.eyeCover = { value: new this.THREE.Vector2() };
    this._hraIrises = ["L", "R"].map(side =>
      manifest.structures.find(s => s.za_name === "VH_F_iris_" + side));
    this.structuresById.clear();
    this.systemOrder = manifest.systems.map((s) => s.id);
    for (const sys of manifest.systems) {
      if (!this.state.systemVisible.has(sys.id)) {
        this.state.systemVisible.set(sys.id, true);
      }
      this.systems.set(sys.id, {
        def: sys,
        batchedMesh: null,
        fastMesh: null,
        splitMeshB: null,
        fastIndexArray: null,
        splitIndexArrayB: null,
        splitVertexSides: null,
        fastIndexDirty: true,
        fastSkipId: null,
        systemShown: true,
        solidMaterial: null,
        fastSolidMaterial: null,
        splitSolidMatB: null,
        ghostMaterial: null,
        fastGhostMaterial: null,
        splitGhostMatB: null,
        partsByBatchIndex: new Map(),
        batchIndexByStructureId: new Map(),
        partGeometries: new Map(),
        partIndexRanges: new Map(),
        loadedLod: null,
      });
    }
    this.hasCutaneousNerves = manifest.structures.some(isCutaneousNerve);
    this._canonicalPivot = computeCanonicalAnatomyPivot(manifest.structures);
    this._modelFootLocalY = 0; // Normalized to exact y = 0 inside rootGroup via pivotGroup
    this.telemetry.rawBakedHeightM = Number(this._canonicalPivot.rawHeight.toFixed(4));
    this._structureBounds.clear();
    for (const s of manifest.structures) {
      this.structuresById.set(s.id, s);
      if (s.bbox_min && s.bbox_max) {
        const cx = 0.5 * (s.bbox_min[0] + s.bbox_max[0]);
        const cy = 0.5 * (s.bbox_min[1] + s.bbox_max[1]);
        const cz = 0.5 * (s.bbox_min[2] + s.bbox_max[2]);
        const hx = s.bbox_max[0] - cx;
        const hy = s.bbox_max[1] - cy;
        const hz = s.bbox_max[2] - cz;
        const r = Math.hypot(hx, hy, hz);
        const sweep = SWEEP_CHORD * Math.hypot(cx, cy - SWEEP_PIVOT_Y, cz);
        this._structureBounds.set(s.id, { cx, cy, cz, hx, hy, hz, r, sweep });
      }
    }
    this.telemetry.clipTotalCount = manifest.structures.length;
    this._syncPivotAndHeight();
    console.info(
      `[Anatomia Virtualis] Baked height: ${this._canonicalPivot.rawHeight.toFixed(4)} m -> normalized: ${this._activeStandingHeightM.toFixed(2)} m (preset=${this.state.heightPreset}, pivot=[${this._canonicalPivot.pivotX.toFixed(4)}, ${this._canonicalPivot.pivotY.toFixed(4)}, ${this._canonicalPivot.pivotZ.toFixed(4)}])`
    );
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

  _releaseSplitMesh(rec) {
    if (rec.splitMeshB) {
      this.pivotGroup.remove(rec.splitMeshB);
      const sGeo = rec.splitMeshB.geometry;
      sGeo.deleteAttribute("position");
      sGeo.deleteAttribute("normal");
      sGeo.deleteAttribute("avTissue");
      sGeo.deleteAttribute("avExplode");
      sGeo.deleteAttribute("avAxis");
      sGeo.dispose();
      rec.splitMeshB = null;
      rec.splitIndexArrayB = null;
      rec.splitVertexSides = null;
    }
  }

  /**
   * Mount a decoded shard payload from `ShardWorkerLoader` into a single `THREE.BatchedMesh`.
   */
  mountSystemShard(systemId, lod, decoded) {
    const THREE = this.THREE;
    const rec = this.systems.get(systemId);
    if (!rec) return;

    // Drop the second half before disposing the shared vertex buffers.
    this._releaseSplitMesh(rec);
    if (rec.fastMesh) {
      this.pivotGroup.remove(rec.fastMesh);
      const fGeo = rec.fastMesh.geometry;
      // Detach shared VBO attributes before disposing fastMesh's own index buffer.
      fGeo.deleteAttribute("position");
      fGeo.deleteAttribute("normal");
      fGeo.deleteAttribute("avTissue");
      // avExplode belongs to this fast geometry. Dispose it with its index.
      fGeo.deleteAttribute("avAxis");
      fGeo.dispose();
      rec.fastMesh = null;
      rec.fastIndexArray = null;
    }
    if (rec.batchedMesh) {
      this.pivotGroup.remove(rec.batchedMesh);
      rec.batchedMesh.dispose();
      rec.batchedMesh = null;
      for (const oldGeo of rec.partGeometries.values()) {
        oldGeo.dispose();
      }
      rec.partGeometries.clear();
      rec.partIndexRanges.clear();
      rec.partsByBatchIndex.clear();
      rec.batchIndexByStructureId.clear();
      this.picker.removeSystem(systemId);
    }

    const activeClips = this.clipPlanes;
    const solidSide =
      activeClips.length > 0 ? this._clipSide(systemId) : defaultTissueSide(THREE, systemId);
    if (!rec.solidMaterial) {
      rec.solidMaterial = createTissueBatchedMaterial(
        THREE,
        systemId,
        rec.def.default_color || "#cccccc",
        this._tissueUniforms,
        activeClips,
        { batched: true }
      );
    } else {
      rec.solidMaterial.clippingPlanes = activeClips;
      rec.solidMaterial.side = solidSide;
    }

    if (!rec.fastSolidMaterial) {
      rec.fastSolidMaterial = createTissueBatchedMaterial(
        THREE,
        systemId,
        rec.def.default_color || "#cccccc",
        this._tissueUniforms,
        activeClips,
        { batched: false }
      );
    } else {
      rec.fastSolidMaterial.clippingPlanes = activeClips;
      rec.fastSolidMaterial.side = solidSide;
    }

    rec.ghostMaterial ??= this._createGhost(rec, { batched: true });
    rec.fastGhostMaterial ??= this._createGhost(rec);
    rec.ghostMaterial.clippingPlanes = activeClips;
    rec.fastGhostMaterial.clippingPlanes = activeClips;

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
    // Signed normalized shorts preserve offsets to 0.016 mm per axis.
    // Keep floats for catalogs with any offset outside the unit interval.
    const compact = !decoded.parts.some(part => this.structuresById.get(part.structureId)
      ?.explode_global?.some(v => Math.abs(v) > 1));
    const explodeData = compact ? new Int16Array(maxVertices * 3) : new Float32Array(maxVertices * 3);

    for (const part of decoded.parts) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(part.positions, 3));
      geo.setAttribute("normal", new THREE.BufferAttribute(part.normals, 3));
      geo.setAttribute("avTissue", new THREE.BufferAttribute(part.tissue, 4, true));
      const flow = part.flow || new Int8Array(part.tissue.length);
      if (!part.flow) {
        const structure = this.structuresById.get(part.structureId);
        const axis = structure?.fiber_axis || [0, 1, 0];
        const tag = surfaceTag(part.zaName, structure?.primary_tissue);
        const packed = axis.map((c) => Math.round(c * 127));
        for (let i = 0; i < flow.length; i += 4) {
          flow.set(packed, i);
          flow[i + 3] = part.tissue[i] === 2 ? 127 : tag;
        }
      }
      geo.setAttribute("avAxis", new THREE.BufferAttribute(flow, 4, true));
      geo.setIndex(new THREE.BufferAttribute(part.indices, 1));
      geo.userData.faceBounds=part.faceBounds;
      geo.userData.expands = part.expands;
      geo.computeBoundingBox();
      geo.computeBoundingSphere();

      const geomId = batched.addGeometry(geo);
      // Share the CPU vertex storage with the batch. Keep local indices for picking.
      const range=batched.getGeometryRangeAt(geomId);
      for(const name of ["position","normal","avTissue","avAxis"]){
        const src=batched.geometry.getAttribute(name);
        const first=range.vertexStart*src.itemSize;
        const end=first+range.vertexCount*src.itemSize;
        geo.setAttribute(name,new THREE.BufferAttribute(src.array.subarray(first,end),src.itemSize,src.normalized));
      }
      const offset = this.structuresById.get(part.structureId)?.explode_global || [0, 0, 0];
      const eg = compact ? offset.map(v => Math.round(v * 32767)) : offset;
      const vStart = range.vertexStart;
      const vEnd = vStart + range.vertexCount;
      for (let vi = vStart; vi < vEnd; vi++) {
        const o3 = vi * 3;
        explodeData[o3] = eg[0];
        explodeData[o3 + 1] = eg[1];
        explodeData[o3 + 2] = eg[2];
      }
      const instanceId = batched.addInstance(geomId);
      batched.setMatrixAt(instanceId, identity);
      // Pre-initialize every instance color immediately to avoid lazy `_colorsTexture` recompile hitch.
      batched.setColorAt(instanceId, white);

      rec.partsByBatchIndex.set(instanceId, part.structureId);
      rec.batchIndexByStructureId.set(part.structureId, instanceId);
      rec.partGeometries.set(part.structureId, geo);
      rec.partIndexRanges.set(part.structureId, {
        vertexStart: range.vertexStart,
        vertexCount: range.vertexCount,
        indexStart: range.indexStart,
        indexCount: range.indexCount,
        cutMargin: part.expands === false ? STATIC_CUT_MARGIN : SPLIT_MARGIN,
        box: this._structureBounds.get(part.structureId),
        instanceId,
        packedStart: -1,
      });
    }

    const rOrder = SYSTEM_RENDER_ORDER[systemId] || 4;
    batched.renderOrder = rOrder;

    // Build zero-copy shared-VBO single-draw fastMesh for Assembled, Spread & Radial Explode modes:
    // eliminates 2,799 per-eye sub-draws and 6-7 vertex texture fetches/vertex on Quest 3.
    const fastGeo = new THREE.BufferGeometry();
    fastGeo.setAttribute("position", batched.geometry.getAttribute("position"));
    fastGeo.setAttribute("normal", batched.geometry.getAttribute("normal"));
    fastGeo.setAttribute("avTissue", batched.geometry.getAttribute("avTissue"));
    fastGeo.setAttribute("avExplode", new THREE.BufferAttribute(explodeData, 3, compact));
    fastGeo.setAttribute("avAxis", batched.geometry.getAttribute("avAxis"));
    const srcIndex = batched.geometry.getIndex();
    const fastIndexArray = new srcIndex.array.constructor(srcIndex.array.length);
    fastGeo.setIndex(new THREE.BufferAttribute(fastIndexArray, 1).setUsage(THREE.DynamicDrawUsage));
    fastGeo.setDrawRange(0, 0);

    const fastMesh = new THREE.Mesh(fastGeo, rec.fastSolidMaterial);
    fastMesh.name = `fast-${systemId}-${lod}`;
    fastMesh.userData.systemId = systemId;
    fastMesh.userData.isAnatomyFastMesh = true;
    this.studio.caster(fastMesh);
    this.studio.caster(batched);
    fastMesh.frustumCulled = false;
    fastMesh.renderOrder = rOrder;
    fastMesh.visible = false;

    rec.batchedMesh = batched;
    rec.fastMesh = fastMesh;
    rec.fastIndexArray = fastIndexArray;
    rec.fastIndexDirty = true;
    rec.fastSkipId = null;
    rec.loadedLod = lod;
    this.pivotGroup.add(batched);
    this.pivotGroup.add(fastMesh);

    this.picker.registerSystem(systemId, rec);
    // Both destinations must exist before a mid-cut LOD swap rebuilds indices.
    if (this.splitState) this._ensureSplitMeshB(systemId);
    this.applyDissectionState(systemId);
    this.applyVisibilityAndHighlights(systemId);
    if (this.splitState) this._syncSplitHalves();
  }

  setPaletteMode(mode) {
    this.invalidateSection?.();
    const clean = mode === "atlas" || mode === "system" ? mode : "realistic";
    this.state.palette = clean;
    this._tissueUniforms.paletteMode.value = paletteModeIndex(clean);
  }

  setShowFascia(show, { recordHistory = true } = {}) {
    this.surface?.set(false);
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

  setCutaneousVisible(show) {
    const before = this.state.hideCutaneous;
    const after = !show;
    if (before === after) return;
    this.surface?.set(false);
    this.state.hideCutaneous = after;
    this.history.push({
      type: "cutaneous", before, after,
      label: show ? "Show cutaneous nerves" : "Hide cutaneous nerves",
    });
    this.callbacks.onHistoryChange?.(this.history.summary());
    this.applyVisibilityAndHighlights("nervous");
  }

  setSystemVisible(systemId, visible, { recordHistory = true } = {}) {
    this.surface?.set(false);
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
    this.surface?.set(false);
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
    this.surface?.set(false);
    this.state.peelingMode = Boolean(enabled);
    if (!enabled && this._desktopPeel) {
      this._desktopPeel = null;
      this.endPeelStroke();
    }
  }

  setPeelMode(mode) {
    if (mode === "single" || mode === "window" || mode === "brush") {
      this.state.peelMode = mode;
    }
  }

  setOrganGrabMode(enabled) {
    this.state.organGrabMode = Boolean(enabled);
  }

  setExamMode(enabled) {
    this.surface?.set(false);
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
    const cluster = collectLocalExplodeSet(targetId, this.structuresById, this.state.localRadius ?? 0.24);
    this.state.localExplode = { anchorId: targetId, ...cluster };
    this.animateDissection("local_explode", factor, { durationMs: 2200, frameDesktop: false });
    this.focusStructure(targetId);
    return true;
  }

  _placeBody(pose, spread) {
    const mr = this.state.passthroughActive;
    let table = null;
    if (mr) table = this.realTable;
    else if (!spread && this.state.environment === "lab") table = { position: [1.7, 0.85, -0.5], yaw: 0 };
    else if (!spread && this.state.environment === "theatrum") table = this.theatrum.tableTopAnchor;
    const xform = computeBodyPoseTransform(pose, table, Boolean(table));
    if ((mr || this.sceneEl.is("vr-mode")) && (!table || pose === "standing")) xform.position[2] -= 1.55;
    if (table && !mr && this.state.environment === "theatrum" && pose !== "standing") {
      xform.position[2] += this.theatrum.group.position.z;
    }
    this.rootGroup.position.set(xform.position[0], xform.position[1], xform.position[2]);
    this.rootGroup.rotation.order = xform.order || "YXZ";
    this.rootGroup.rotation.set(xform.rotation[0], xform.rotation[1], xform.rotation[2]);
    this.rootGroup.updateMatrixWorld(true);
    this.refreshAxialClipPlane();
    if (this.splitState) this._syncSplitHalves();
    return xform;
  }

  /** Place recumbent bodies on the room table, or in the centre of an open Spread. */
  setBodyPose(pose, { frameDesktop = true, recordHistory = true } = {}) {
    const clean = pose === "supine" || pose === "prone" ? pose : "standing";
    const prev = this.state.bodyPose;
    this.state.bodyPose = clean;
    this.rootGroup.scale.setScalar(1);
    const xform = this._placeBody(clean, this._roomSpreadActive());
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
      if (this._roomSpreadActive()) this._frameDesktopForDissection("spread", this.state.explodeFactor);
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
  scaleGrab(grab,distance) {
    if (!distance || distance < 0.02) {
      grab.scaleStart=null;
      return;
    }
    grab.scaleStart ??= {distance,original:grab.handToPart.clone()};
    const {original,distance:start}=grab.scaleStart;
    const relative=distance/start;
    const scale=new this.THREE.Vector3().setFromMatrixScale(original).x;
    const factor=Math.max(0.2,Math.min(8,scale*relative))/scale;
    // Scale around the grabbing hand in its own coordinate system.
    grab.handToPart.makeScale(factor,factor,factor).multiply(original);
  }

  setDetachedOrganMatrix(structureId, matrix, { space = "world" } = {}) {
    this.clearSplitCut({ animate: false });
    this._returnAnims.delete(structureId);
    this.detachedTransforms.set(structureId, {
      matrix: matrix.clone(),
      space,
    });
    this._applySingleInstanceMatrix(structureId);
    this._syncEyeCover();
    this.picker.markDirty(this.structuresById.get(structureId)?.system_id || null);
    this.invalidateSection?.();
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
    this.clearSplitCut({ animate: false });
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

  /**
   * Hide an array of structure IDs as a single undoable `"batch_peel"` history step.
   */
  peelBatch(ids, label = null) {
    const unique = [];
    for (const id of ids) {
      if (id === null || id === undefined) continue;
      if (this.state.lockedIds.has(id) || this.state.hiddenIds.has(id)) continue;
      this.state.hiddenIds.add(id);
      unique.push(id);
    }
    if (unique.length === 0) return 0;
    if (this.state.selectedId !== null && unique.includes(this.state.selectedId)) {
      this.selectStructure(null);
    }
    const text = label || (unique.length === 1
      ? `Peel ${this.structuresById.get(unique[0])?.name_en || `#${unique[0]}`}`
      : `Peel ${unique.length} parts`);
    this.history.push({
      type: "batch_peel",
      label: text,
      before: { ids: unique, hidden: false },
      after: { ids: unique, hidden: true },
    });
    this.callbacks.onHistoryChange?.(this.history.summary());
    this.applyVisibilityAndHighlights();
    return unique.length;
  }

  /**
   * Perform a single-click peel in `"single"`, `"window"` (6 cm AABB layer window),
   * or `"brush"` mode.
   */
  peelAtHit(structureId, worldPoint = null, { mode = this.state.peelMode } = {}) {
    if (structureId === null || structureId === undefined) return 0;
    if (mode !== "window" || !worldPoint) {
      return this.peelStructure(structureId) ? 1 : 0;
    }
    this.pivotGroup.updateMatrixWorld(true);
    const localPt = this._tmpWorldMat
      .copy(this.pivotGroup.matrixWorld)
      .invert();
    const pLocal = worldPoint.clone().applyMatrix4(localPt);
    const ids = collectWindowPeelSet(
      structureId,
      [pLocal.x, pLocal.y, pLocal.z],
      this.structuresById,
      (s) => isStructureVisible(s, this.state),
      (id) => this.state.lockedIds.has(id),
      this.state.peelWindowRadius || 0.06
    );
    return this.peelBatch(ids, `Window Peel (${ids.length})`);
  }

  /**
   * Begin a layer-locked Drag-Peel stroke. The first valid hit locks the stroke to
   * its `dissection_layer` so holding/dragging cannot drill straight through deeper layers.
   */
  beginPeelStroke() {
    this._activePeelStroke = { layer: null, ids: [], seen: new Set() };
    return this._activePeelStroke;
  }

  stepPeelStroke(structureId) {
    const stroke = this._activePeelStroke;
    if (!stroke || structureId === null || structureId === undefined) return false;
    if (stroke.seen.has(structureId)) return false;
    if (this.state.lockedIds.has(structureId) || this.state.hiddenIds.has(structureId)) return false;
    const s = this.structuresById.get(structureId);
    if (!s) return false;
    const layer = typeof s.dissection_layer === "number" ? s.dissection_layer : s.layer_depth ?? 3;
    if (stroke.layer === null) {
      stroke.layer = layer;
    } else if (layer !== stroke.layer) {
      // Prevent drilling through to deeper layers in a single continuous stroke.
      return false;
    }
    stroke.seen.add(structureId);
    stroke.ids.push(structureId);
    this.state.hiddenIds.add(structureId);
    if (this.state.selectedId === structureId) {
      this.selectStructure(null);
    }
    this.applyVisibilityAndHighlights();
    return true;
  }

  endPeelStroke() {
    const stroke = this._activePeelStroke;
    this._activePeelStroke = null;
    if (!stroke || stroke.ids.length === 0) return 0;
    const count = stroke.ids.length;
    const label =
      count === 1
        ? `Peel ${this.structuresById.get(stroke.ids[0])?.name_en || `#${stroke.ids[0]}`}`
        : `Brush Peel (${count})`;
    this.history.push({
      type: "batch_peel",
      label,
      before: { ids: stroke.ids, hidden: false },
      after: { ids: stroke.ids, hidden: true },
    });
    this.callbacks.onHistoryChange?.(this.history.summary());
    return count;
  }

  getBranchGroupInfo(structureId) {
    if (structureId === null || structureId === undefined) return { ids: [], count: 0 };
    const raw = collectParentBranchSet(structureId, this.structuresById);
    const ids = raw.filter(
      (id) =>
        !this.state.lockedIds.has(id) &&
        !this.state.hiddenIds.has(id) &&
        isStructureVisible(this.structuresById.get(id), this.state)
    );
    return { ids, count: ids.length, totalCount: raw.length };
  }

  getRegionLayerGroupInfo(structureId) {
    if (structureId === null || structureId === undefined) return { ids: [], count: 0 };
    const ids = collectRegionLayerSet(
      structureId,
      this.structuresById,
      (s) => isStructureVisible(s, this.state),
      (id) => this.state.lockedIds.has(id)
    );
    return { ids, count: ids.length };
  }

  hideBranch(structureId = this.state.selectedId) {
    const { ids } = this.getBranchGroupInfo(structureId);
    if (ids.length === 0) return 0;
    const s = this.structuresById.get(structureId);
    return this.peelBatch(ids, `Hide Branch ${s?.name_en || ""} (${ids.length})`.trim());
  }

  hideRegionLayer(structureId = this.state.selectedId) {
    const { ids } = this.getRegionLayerGroupInfo(structureId);
    if (ids.length === 0) return 0;
    const s = this.structuresById.get(structureId);
    const layer = s?.dissection_layer ?? s?.layer_depth ?? 3;
    return this.peelBatch(ids, `Hide ${s?.region_id || ""} L${layer} (${ids.length})`.trim());
  }

  hideGroupSelected() {
    const id = this.state.selectedId;
    if (id === null) return 0;
    const branch = this.getBranchGroupInfo(id);
    if (branch.totalCount > 1 && branch.count > 0) {
      return this.hideBranch(id);
    }
    return this.hideRegionLayer(id);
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
      case "batch_peel":
        for (const id of val.ids || []) {
          if (val.hidden) this.state.hiddenIds.add(id);
          else this.state.hiddenIds.delete(id);
        }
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
      case "cutaneous":
        this.state.hideCutaneous = Boolean(val);
        this.applyVisibilityAndHighlights("nervous");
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
      this.pivotGroup.updateMatrixWorld(true);
      const invRoot = this._tmpWorldMat.copy(this.pivotGroup.matrixWorld).invert();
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
    this._syncSystemRenderMode(s.system_id);
  }

  setDissection(mode, explodeFactor, { frameDesktop = false, fastOnly = false } = {}) {
    this.surface?.set(false);
    if (this.splitState && (mode !== "assembled" || explodeFactor > 0.01)) {
      this._finalizeClearSplit();
    }
    this._dissectionAnim = null;
    this.state.mode = mode;
    this.state.explodeFactor = explodeFactor;
    this.applyDissectionState(null, { fastOnly });
    if (frameDesktop) {
      this._frameDesktopForDissection(mode, explodeFactor);
    }
  }

  /**
   * Smoothly animate dissection separation/reassembly with cubic ease-in-out
   * and gently pull back / return the desktop camera so the full exploded envelope stays framed.
   */
  animateDissection(targetMode, targetFactor, { durationMs = 4000, frameDesktop = true } = {}) {
    this.surface?.set(false);
    if (this.splitState && (targetMode !== "assembled" || targetFactor > 0.01)) {
      this._finalizeClearSplit();
    }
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

  _getViewportAspect() {
    const cam = this.sceneEl.camera;
    const fallback = window.innerWidth / Math.max(1, window.innerHeight);
    return Math.max(0.35, cam?.aspect || fallback || 1.6);
  }

  _computeAspectFitDistance(width, height, depth = 0.45, pad = 1.24) {
    const cam = this.sceneEl.camera;
    const fovRad = ((cam?.fov || 46) * Math.PI) / 180;
    const tanHalf = Math.tan(fovRad * 0.5);
    const aspect = this._getViewportAspect();
    const fitV = (Math.max(0.18, height) * pad) / (2 * tanHalf);
    const fitH = (Math.max(0.18, width) * pad) / (2 * tanHalf * aspect);
    return Math.max(fitV, fitH) + depth * 0.5;
  }

  _computeSpreadEnvelope(factor = this.state.explodeFactor) {
    let minX = -0.4;
    let maxX = 0.4;
    let count = 0;
    for (const [sysId, off] of this._liveSpreadOffsets.entries()) {
      if (!this.state.systemVisible.get(sysId)) continue;
      const halfW = (this._systemBaseWidths.get(sysId) ?? 0.68) * 0.5;
      minX = Math.min(minX, off[0] - halfW);
      maxX = Math.max(maxX, off[0] + halfW);
      count += 1;
    }
    const width = count > 0 ? maxX - minX : 0.78 + factor * 4.4;
    return { width, height: 1.84 + factor * 0.16, depth: 0.55 };
  }

  _frameDesktopForDissection(mode, factor, { allowZoomIn = false } = {}) {
    if (this.sceneEl.is("vr-mode") || this.state.passthroughActive) return;
    const aspect = this._getViewportAspect();
    const isPortrait = aspect < 1.0;

    if (mode === "assembled" || factor <= 0.005) {
      if (mode === "assembled" && this.state.bodyPose !== "standing" && this.getCameraBounds()) {
        this.setBodyPose(this.state.bodyPose, { frameDesktop: true, recordHistory: false });
        return;
      }
      this.orbit.goalTarget.set(0, 0.88, 0);
      this.orbit.goalPitch = 0.08;
      this.orbit.goalDistance = isPortrait
        ? this._computeAspectFitDistance(0.78, 1.82, 0.45, 1.24)
        : 2.72;
      return;
    }
    if (mode === "spread") {
      this.orbit.goalTarget.set(0, 0.88 + factor * 0.02, 0);
      if (this.state.bodyPose !== "standing" && this._roomSpreadActive()) {
        this.orbit.goalYaw = 0;
        this.orbit.goalPitch = 0.85;
      } else {
        this.orbit.goalPitch = 0.08 + factor * 0.04;
      }
      let desired;
      if (isPortrait) {
        const env = this._computeSpreadEnvelope(factor);
        desired = Math.min(21.0, this._computeAspectFitDistance(env.width, env.height, env.depth, 1.12));
      } else {
        desired = 2.72 + factor * 2.85;
      }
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
      const desired = isPortrait
        ? Math.min(
            12.5,
            this._computeAspectFitDistance(
              0.78 + factor * 1.75,
              1.82 + factor * 1.0,
              0.45 + factor * 0.85,
              1.16
            )
          )
        : 2.72 + factor * 2.05;
      this.orbit.goalDistance = allowZoomIn
        ? Math.min(this.orbit.goalDistance, desired)
        : Math.max(this.orbit.goalDistance, desired);
    }
  }

  setEnvironment(env) {
    const next = ["lab","theatrum"].includes(env) ? env : "studio";
    this.state.environment = next;
    if (this.state.passthroughActive) return;

    const isTheatrum = next === "theatrum";
    if(next==="lab"&&!this.lab){
      this.lab=buildLab(this.THREE);
      document.getElementById("world").object3D.add(this.lab);
    }
    if(this.lab)this.lab.visible=next==="lab";
    this.theatrum?.setVisible(isTheatrum);
    // Populate depth with opaque anatomy and panels before shading the room.
    // Nested furniture groups reset Three.js group order, so order the meshes.
    const room = isTheatrum ? this.theatrum?.group : next === "lab" ? this.lab : null;
    room?.traverse((obj) => {
      if (obj.isMesh) obj.renderOrder = 30;
    });
    if (this.studioGrid) {
      this.studioGrid.visible = next==="studio";
    }
    const bgHex = isTheatrum ? 0x120d0a : 0x060910;
    const bgStr = isTheatrum ? "#120d0a" : "#060910";
    this.sceneEl.setAttribute("background", `color: ${bgStr}`);
    if (this.sceneEl.renderer) {
      this.sceneEl.renderer.setClearColor(bgHex, 1.0);
    }
    if (this.state.bodyPose === "supine" || this.state.bodyPose === "prone") {
      this.setBodyPose(this.state.bodyPose, { frameDesktop: true, recordHistory: false });
    } else if (this.state.mode === "spread" || this._roomSpread) {
      this.applyDissectionState();
    } else {
      this._syncContactShadow();
    }
    this._constrainOrbitGoals();
    this._applyDesktopCamera();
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
      if(this.lab)this.lab.visible=false;
      this.sceneEl.removeAttribute("background");
      if (this.sceneEl.object3D) this.sceneEl.object3D.background = null;
      if (renderer) renderer.setClearColor(0x000000, 0.0);
      this._syncContactShadow();
    } else {
      this.setEnvironment(this.state.environment);
    }
  }

  _applyClipPlanesToMaterials(enabled, { force = false } = {}) {
    const THREE = this.THREE;
    const hasSecondary =
      this.state.clipAxis !== "freehand" &&
      (this.state.sliceMm > 0 ||
        (this.state.secondAxis && this.state.secondAxis !== "off") ||
        Boolean(this.state.box));
    const planes = !enabled
      ? []
      : hasSecondary
        ? this.sectionPlanes()
        : this._singleClipArray;
    const nextMode = !enabled ? "off" : hasSecondary ? "multi" : "single";

    const wasClipped = this.clipPlanes.length > 0;
    this.clipPlanes = planes;
    if (wasClipped !== enabled && this.state.hoveredId !== null) {
      this._updateStructureColor(this.state.hoveredId);
      if (this.state.selectedId !== null) this._syncFocusOverlay();
    }
    // The disabled transition must also retire the visible cap and pending worker result.
    this.invalidateSection?.();

    // Fast path: persistent plane array already bound to materials -> zero material mutations,
    // zero shader recompiles. Plane motion invalidates rays separately from part bounds.
    if (
      !force &&
      this._materialsClipMode === nextMode &&
      this._materialsClipCount === planes.length &&
      nextMode !== "multi"
    ) {
      return;
    }

    this._materialsClipMode = nextMode;
    this._materialsClipCount = planes.length;
    this.picker.markDirty();
    for (const [systemId, rec] of this.systems.entries()) {
      const solidSide = enabled
        ? this._clipSide(systemId)
        : defaultTissueSide(THREE, systemId);
      if (rec.solidMaterial) {
        rec.solidMaterial.clippingPlanes = planes;
        rec.solidMaterial.side = solidSide;
      }
      if (rec.fastSolidMaterial) {
        rec.fastSolidMaterial.clippingPlanes = planes;
        rec.fastSolidMaterial.side = solidSide;
      }
      if (rec.ghostMaterial) rec.ghostMaterial.clippingPlanes = planes;
      if (rec.fastGhostMaterial) rec.fastGhostMaterial.clippingPlanes = planes;
    }
    this.focusOverlayMat.clippingPlanes = planes;
    if (this.selectedHighlightMat) {
      this.selectedHighlightMat.clippingPlanes = planes;
      const selSys = this.structuresById.get(this.state.selectedId)?.system_id;
      this.selectedHighlightMat.side = enabled
        ? this._clipSide(selSys)
        : defaultTissueSide(THREE, selSys);
    }
  }

  /**
   * Cull only structures whose entire bounding box stays on the clipped side.
   */
  _applyClipBoundsCulling({ force = false } = {}) {
    if (this.splitState) return;
    const active = this.state.clipAxis !== "off" && this.clipPlanes.length > 0;
    if (!active) {
      if (this._clipCulledIds.size === 0) {
        this._cullPlaneValid = false;
        this.telemetry.clipCulledCount = 0;
        return;
      }
      this._clipCulledIds.clear();
      this._cullPlaneValid = false;
      this.telemetry.clipCulledCount = 0;
      for (const [systemId, rec] of this.systems.entries()) {
        const batched = rec.batchedMesh;
        if (!batched) continue;
        for (const [instId, structId] of rec.partsByBatchIndex.entries()) {
          const s = this.structuresById.get(structId);
          if (s) batched.setVisibleAt(instId, isStructureVisible(s, this.state));
        }
        rec.fastIndexDirty = true;
        this._syncSystemRenderMode(systemId);
      }
      return;
    }

    this.pivotGroup.updateMatrixWorld(true);
    this._cullTmpMat.copy(this.pivotGroup.matrixWorld).invert();
    this._cullTmpLocalPlane.copy(this.clipPlane).applyMatrix4(this._cullTmpMat);

    // Bound the entire swept plane at each box, including rotation about the
    // middle of the body. The GPU and picker still use the exact current plane.
    const moving = this.state.clipAxis === "freehand";
    if (
      !force && moving && this._cullPlaneValid &&
      Math.abs(this._cullTmpLocalPlane.constant - this._lastCullPlane.constant +
        SWEEP_PIVOT_Y * (this._cullTmpLocalPlane.normal.y - this._lastCullPlane.normal.y)) < SWEEP_TRAVEL &&
      this._cullTmpLocalPlane.normal.dot(this._lastCullPlane.normal) > SWEEP_MIN_DOT
    ) {
      return;
    }
    this._lastCullPlane.copy(this._cullTmpLocalPlane);
    this._cullPlaneValid = true;

    const nx = this._cullTmpLocalPlane.normal.x;
    const ny = this._cullTmpLocalPlane.normal.y;
    const nz = this._cullTmpLocalPlane.normal.z;
    const d = this._cullTmpLocalPlane.constant;
    const canCullMode =
      this.state.mode === "assembled" ||
      this.state.explodeFactor <= 0.001 ||
      this.state.mode === "spread";

    for (const [systemId, rec] of this.systems.entries()) {
      const batched = rec.batchedMesh;
      if (!batched) continue;
      const sysOff =
        this.state.mode === "spread" && this.state.explodeFactor > 0.001
          ? this._liveSpreadOffsets.get(systemId) || [0, 0, 0]
          : null;
      let changed = false;

      for (const [structId, range] of rec.partIndexRanges) {
        let culled = false;
        if (canCullMode && !this.detachedTransforms.has(structId)) {
          const sp = range.box;
          if (sp) {
            const cx = sysOff ? sp.cx + sysOff[0] : sp.cx;
            const cy = sysOff ? sp.cy + sysOff[1] : sp.cy;
            const cz = sysOff ? sp.cz + sysOff[2] : sp.cz;
            let radius = projectedRadius(sp, nx, ny, nz);
            if (moving) {
              // The support radius can grow by at most chord * r as the plane
              // rotates. The circumscribed sphere bounds it in every direction.
              radius = Math.min(sp.r, radius + SWEEP_CHORD * sp.r);
              radius += SWEEP_TRAVEL + (sysOff
                ? SWEEP_CHORD * Math.hypot(cx, cy - SWEEP_PIVOT_Y, cz) : sp.sweep);
            }
            culled = nx * cx + ny * cy + nz * cz + d < -radius - range.cutMargin;
          }
        }
        const wasCulled = this._clipCulledIds.has(structId);
        if (culled !== wasCulled) {
          if (culled) this._clipCulledIds.add(structId);
          else this._clipCulledIds.delete(structId);
          const s = this.structuresById.get(structId);
          if (s && isStructureVisible(s, this.state)) {
            batched.setVisibleAt(range.instanceId, !culled);
            changed = true;
          }
        }
      }

      if (changed) {
        this.picker.markDirty(systemId);
        rec.fastIndexDirty = true;
        this._syncSystemRenderMode(systemId);
      }
    }

    this.telemetry.clipCulledCount = this._clipCulledIds.size;
  }

  sectionPlanes() { return sectionPlanes(this); }

  setClipping(axis, pos, flip) {
    this.surface?.set(false);
    if (this.splitState && axis !== "split") {
      this._finalizeClearSplit({ skipMaterialReset: axis !== "off" });
    }
    if (axis === "freehand" && this.state.clipAxis === axis && this.state.clipFlip !== flip) {
      this.clipPlane.negate();
    }
    this.picker.clipChanged();
    this.state.clipAxis = axis;
    this.state.clipPos = pos;
    this.state.clipFlip = flip;
    if (axis !== "freehand") {
      this.state.clipFrozen = false;
    }

    if (axis === "freehand") {
      this._applyClipPlanesToMaterials(true);
      this._applyClipBoundsCulling({ force: true });
      if (this.clipHelper) this.clipHelper.visible = true;
      return;
    }

    const cfg = computeClippingPlane(axis, pos, flip);
    // Transform local body plane into pivotGroup world space using full matrix
    // so clipping tracks position, uniform scale, height normalization, and rotation.
    this.pivotGroup.updateMatrixWorld(true);
    const localNormal = new this.THREE.Vector3(cfg.normal[0], cfg.normal[1], cfg.normal[2]);
    const localPoint = new this.THREE.Vector3(cfg.center[0], cfg.center[1], cfg.center[2]);
    const localPlane = new this.THREE.Plane().setFromNormalAndCoplanarPoint(localNormal, localPoint);
    this.clipPlane.copy(localPlane).applyMatrix4(this.pivotGroup.matrixWorld);

    this._applyClipPlanesToMaterials(cfg.enabled);
    this._applyClipBoundsCulling({ force: true });
    if (this.pinnedStructureId !== null) this._syncPinPosition();

    if (this.clipHelper) {
      this.clipHelper.visible = cfg.enabled;
      if (cfg.enabled) {
        const worldPoint = localPoint.clone().applyMatrix4(this.pivotGroup.matrixWorld);
        const worldQuat = new this.THREE.Quaternion();
        const worldScale = new this.THREE.Vector3();
        this.pivotGroup.matrixWorld.decompose(new this.THREE.Vector3(), worldQuat, worldScale);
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
   * Drive the freehand oblique clipping plane directly from the left Touch Plus controller or palm pose.
   * Zero per-frame material mutations, zero shader recompiles, debounced coarse CPU sphere culling.
   */
  updateFreehandClipPose(worldPos, worldQuat) {
    if (this.state.clipAxis !== "freehand" || this.state.clipFrozen) return;
    const THREE = this.THREE;
    // Plane normal points along controller local +Y (palm-normal / blade slice orientation)
    const normalVec = this._splitTmpN.set(0, 1, 0).applyQuaternion(worldQuat).normalize();
    const cfg = computeFreehandClippingPlane(
      [worldPos.x, worldPos.y, worldPos.z],
      [normalVec.x, normalVec.y, normalVec.z],
      this.state.clipFlip
    );
    const previous = this.clipPlane.normal;
    const moved = this.clipPlane.constant !== cfg.constant || previous.x !== cfg.normal[0] ||
      previous.y !== cfg.normal[1] || previous.z !== cfg.normal[2];
    this.clipPlane.setComponents(cfg.normal[0], cfg.normal[1], cfg.normal[2], cfg.constant);
    if (moved) {
      this.picker.clipChanged();
      if (this.state.sectionView) this.invalidateSection?.();
    }
    // Persistent plane reference is already bound; only updates if transitioning from off.
    if (this._materialsClipMode !== "single") {
      this._applyClipPlanesToMaterials(true);
    }
    this._applyClipBoundsCulling({ force: false });
    if (this.pinnedStructureId !== null) this._syncPinPosition();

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
   * Activate Focus Drill-down on `structureId`: hides unrelated structures, saves exact
   * prior pose/scale/rotation, frames the target organ at a sane inspection size (~0.55 m),
   * switches explosion to `explode_local`, and returns owning system IDs for LOD0 upgrade.
   */
  enterDrilldown(structureId, { inVr = false, viewerPos = [0, 1.45, 0], forwardDir = [0, 0, -1] } = {}) {
    const ids = collectDrilldownSet(structureId, this.structuresById);
    if (ids.size === 0) return { targetCount: 0, systemIds: [] };

    this.clearSplitCut({ animate: false });
    const targets = [];
    const sysSet = new Set();
    for (const id of ids) {
      const s = this.structuresById.get(id);
      if (s) {
        targets.push(s);
        sysSet.add(s.system_id);
      }
    }

    if (this.state.drilldownRootId === null) {
      this._preDrilldownPose = {
        pos: [this.rootGroup.position.x, this.rootGroup.position.y, this.rootGroup.position.z],
        rotation: this.rootGroup.quaternion.clone(),
        bodyPose: this.state.bodyPose,
        scale: this.getWorldScale(),
      };
    }

    this.state.drilldownRootId = structureId;
    this.state.drilldownIds = ids;
    this.state.drilldownHideOthers = true;
    this.state.isolatedId = null;
    this.state.ghostOthers = false;
    this.state.mode = "drilldown";
    if (this.state.explodeFactor < 0.05) {
      this.state.explodeFactor = 0.25;
    }

    const framing = computeDrilldownFraming(targets, viewerPos, forwardDir, 0.55, 0.95);
    if (inVr) {
      // Account for inner pivotGroup offset & height normalization scale cleanly
      const hs = this._heightNormScale;
      const pv = this._canonicalPivot;
      const rootScale = framing.scale / hs;
      const localC = [
        (framing.centroid[0] - pv.pivotX) * hs,
        (framing.centroid[1] - pv.pivotY) * hs,
        (framing.centroid[2] - pv.pivotZ) * hs,
      ];
      const flen = Math.hypot(forwardDir[0], forwardDir[1], forwardDir[2]) || 1.0;
      const anchor = [
        viewerPos[0] + (forwardDir[0] / flen) * 0.95,
        viewerPos[1] + (forwardDir[1] / flen) * 0.95 - 0.06,
        viewerPos[2] + (forwardDir[2] / flen) * 0.95,
      ];
      const rootPos = [
        anchor[0] - localC[0] * rootScale,
        anchor[1] - localC[1] * rootScale,
        anchor[2] - localC[2] * rootScale,
      ];
      this.setWorldPose(rootPos, rootScale, { yaw: 0, floorClamp: false });
    } else {
      const worldC = new this.THREE.Vector3(framing.centroid[0], framing.centroid[1], framing.centroid[2])
        .applyMatrix4(this.pivotGroup.matrixWorld);
      this.orbit.goalTarget.copy(worldC);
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
    const saved = this._preDrilldownPose;
    this._preDrilldownPose = null;
    if (inVr) {
      if (saved) {
        this.state.bodyPose = saved.bodyPose;
        this.rootGroup.quaternion.copy(saved.rotation);
        this.setWorldPose(saved.pos, saved.scale, { floorClamp: false });
      } else {
        this.setWorldPose([0, this.floorYOffset, -1.5], 1.0, { yaw: 0, floorClamp: true });
      }
    } else {
      this.focusRegion(null);
    }
    this.applyDissectionState();
    this.applyVisibilityAndHighlights();
  }

  setHovered(structureId, pointerPos) {
    const prev = this.state.hoveredId;
    this.state.hoveredId = structureId;
    // A cut reveals distant surfaces through the same opening. Tinting
    // them on every pointer crossing makes the interior appear to flash.
    // Keep tooltip tracking and reserve the tint for explicit selection.
    if (!this.clipPlanes.length) {
      if (prev !== null) this._updateStructureColor(prev);
      if (structureId !== null) this._updateStructureColor(structureId);
      if (this.state.selectedId !== null) this._syncFocusOverlay();
    }
    this.callbacks.onHover?.(structureId, pointerPos);
  }

  selectStructure(structureId, { focusCamera = false, fromDepthStack = false } = {}) {
    if (structureId != null) this.surface?.set(false);
    if (this.state.examMode) return;
    let forceApply = false;
    if (!fromDepthStack && this._depthPickGhosted) {
      this._depthPickGhosted = false;
      this.state.ghostOthers = false;
      forceApply = true;
    }
    if (!fromDepthStack) {
      this._depthStack = null;
    }
    const prev = this.state.selectedId;
    this.state.selectedId = structureId;
    const prevRec = prev !== null ? this.structuresById.get(prev) : null;
    const nextRec = structureId !== null ? this.structuresById.get(structureId) : null;
    if (
      forceApply ||
      this.state.maxDissectionLayer < 6 ||
      (this.state.hideCutaneous && (isCutaneousNerve(prevRec) || isCutaneousNerve(nextRec))) ||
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
    this._depthPickGhosted = false;
    this.state.ghostOthers = !this.state.ghostOthers;
    if (this.state.ghostOthers) {
      this.state.isolatedId = null;
    }
    this.applyVisibilityAndHighlights();
  }

  resetVisibility() {
    this.surface?.set(false);
    this.state.hideCutaneous = false;
    if (this.splitState) this._finalizeClearSplit();
    this.state.isolatedId = null;
    this.state.drilldownRootId = null;
    this.state.drilldownIds = null;
    this.state.localExplode = null;
    this.state.ghostOthers = false;
    this.state.maxDissectionLayer = 6;
    this.state.peelingMode = false;
    this.state.hiddenIds.clear();
    this.state.compareIds = null;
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
    this.orbit.goalTarget.set(...s.centroid).applyMatrix4(this.getStructureWorldMatrix(structureId));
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

  _computeRegionFocusBounds(preset) {
    const xs = [];
    const ys = [];
    const zs = [];
    if (preset?.id) {
      for (const s of this.structuresById.values()) {
        if (s.region_id !== preset.id || !s.centroid) continue;
        xs.push(s.centroid[0]);
        ys.push(s.centroid[1]);
        zs.push(s.centroid[2]);
      }
    }
    if (xs.length >= 12) {
      xs.sort((a, b) => a - b);
      ys.sort((a, b) => a - b);
      zs.sort((a, b) => a - b);
      // Trim anatomical outliers (e.g. Vagus nerve / Rotatores / "head of rib" ligaments)
      // via p5..p95 centroid bounds instead of raw union bbox.
      const q = (arr, p) => arr[Math.min(arr.length - 1, Math.max(0, Math.floor(arr.length * p)))];
      const minX = q(xs, 0.05), maxX = q(xs, 0.95);
      const minY = q(ys, 0.05), maxY = q(ys, 0.95);
      const minZ = q(zs, 0.05), maxZ = q(zs, 0.95);
      return {
        center: [0.5 * (minX + maxX), 0.5 * (minY + maxY), 0.5 * (minZ + maxZ)],
        size: [maxX - minX, maxY - minY, maxZ - minZ],
      };
    }
    return {
      center: preset.centroid,
      size: [
        preset.bbox_max[0] - preset.bbox_min[0],
        preset.bbox_max[1] - preset.bbox_min[1],
        preset.bbox_max[2] - preset.bbox_min[2],
      ],
    };
  }

  focusRegion(preset) {
    const aspect = this._getViewportAspect();
    const isPortrait = aspect < 1.0;
    if (!preset) {
      this.orbit.goalTarget.set(0, 0.88, 0);
      this.orbit.goalYaw = 0;
      this.orbit.goalPitch = 0.08;
      const f = this.state.explodeFactor;
      if (isPortrait) {
        if (this.state.mode === "spread" && f > 0.01) {
          const env = this._computeSpreadEnvelope(f);
          this.orbit.goalDistance = Math.min(
            21.0,
            this._computeAspectFitDistance(env.width, env.height, env.depth, 1.12)
          );
        } else if (this.state.mode === "radial" && f > 0.01) {
          this.orbit.goalTarget.set(0, 0.88 + f * 0.42, 0);
          this.orbit.goalDistance = Math.min(
            12.5,
            this._computeAspectFitDistance(
              0.78 + f * 1.75,
              1.82 + f * 1.0,
              0.45 + f * 0.85,
              1.16
            )
          );
        } else {
          this.orbit.goalDistance = this._computeAspectFitDistance(0.78, 1.82, 0.45, 1.24);
        }
      } else {
        this.orbit.goalDistance =
          this.state.mode === "spread"
            ? 2.72 + f * 2.85
            : this.state.mode === "radial"
              ? 2.72 + f * 2.05
              : 2.72;
      }
      return;
    }
    const { center, size } = this._computeRegionFocusBounds(preset);
    const spreadOff = this.getActiveSpreadOffset();
    const liftY = this.state.mode === "radial" ? 0.68 * this.state.explodeFactor : 0;

    this.pivotGroup.updateMatrixWorld(true);
    const worldCenter = new this.THREE.Vector3(
      center[0] + spreadOff[0],
      center[1] + spreadOff[1] + liftY,
      center[2] + spreadOff[2]
    ).applyMatrix4(this.pivotGroup.matrixWorld);
    this.orbit.goalTarget.copy(worldCenter);

    const worldScale = this.pivotGroup.matrixWorld.getMaxScaleOnAxis() || 1.0;
    const dist = this._computeAspectFitDistance(
      size[0] * worldScale,
      size[1] * worldScale,
      size[2] * worldScale,
      1.45
    );
    this.orbit.goalDistance = Math.max(0.38, Math.min(isPortrait ? 12.0 : 2.8, dist));
  }

  _roomSpreadActive() {
    return this.state.mode === "spread" && this.state.explodeFactor > 0.001 &&
      !this.state.passthroughActive && ["lab", "theatrum"].includes(this.state.environment);
  }

  applyDissectionState(onlySystemId = null, { fastOnly = false, spreadFocus = null } = {}) {
    this._syncEyeCover();
    // Undo and reference frames may restore detached parts without an interactive grab.
    if (this.splitState && this.detachedTransforms.size) this._finalizeClearSplit();
    const roomSpread = this._roomSpreadActive();
    if (this._roomSpread !== roomSpread || this._spreadEnvironment !== this.state.environment) {
      const changed = Boolean(this._roomSpread) !== roomSpread;
      this._roomSpread = roomSpread;
      this._spreadEnvironment = this.state.environment;
      this.lab?.setSpread(roomSpread);
      this.theatrum?.setSpread(roomSpread);
      if (changed && this.state.bodyPose !== "standing" && !this.state.passthroughActive) {
        this._placeBody(this.state.bodyPose, roomSpread);
      }
    }
    const visibleForSpread = this.systemOrder
      .filter((id) => Boolean(this.state.systemVisible.get(id)))
      .map((id) => ({ id, width: this._systemBaseWidths.get(id) ?? 0.68 }));
    this._liveSpreadOffsets = computeDynamicSpreadOffsets(
      visibleForSpread,
      this.state.explodeFactor,
      {
        layout: this.state.spreadLayout,
        focus: spreadFocus,
        activeSystemId: this.state.carouselSystemId,
        gapMeters: roomSpread ? 0.16 : 0.24,
        wrapCarousel: roomSpread,
      }
    );

    const radialLiftY = this.state.mode === "radial" ? 0.68 * this.state.explodeFactor : 0;
    this._tissueUniforms.explodeFactor.value =
      this.state.mode === "radial" ? this.state.explodeFactor : 0.0;
    this._tissueUniforms.radialLiftY.value = radialLiftY;
    this.pivotGroup.updateMatrixWorld(true);
    const invRoot = this._tmpWorldMat.copy(this.pivotGroup.matrixWorld).invert();

    let allSkippedCpu = fastOnly;
    for (const [systemId, rec] of this.systems.entries()) {
      if (onlySystemId && systemId !== onlySystemId) continue;
      const batched = rec.batchedMesh;
      if (!batched) continue;
      const sysOff = this._liveSpreadOffsets.get(rec.def.id) || [0, 0, 0];

      // During active GPU-shader Radial Explode / Spread animation or VR scrubbing,
      // skip the 2,799-instance CPU setMatrixAt loop for fastMesh systems (0 ms CPU);
      // update only the single selected structure (if any) so its highlight & label track smoothly.
      if (fastOnly && this._canUseFastMesh(systemId)) {
        const selId = this.state.selectedId;
        if (selId !== null) {
          const instId = rec.batchIndexByStructureId.get(selId);
          if (instId !== undefined && !this.detachedTransforms.has(selId)) {
            const s = this.structuresById.get(selId);
            if (s) {
              const off = computeStructureOffset(
                s,
                this.state.mode,
                this.state.explodeFactor,
                sysOff,
                this.state.drilldownIds,
                this.state.localExplode
              );
              this._tempMatrix.makeTranslation(off[0], off[1] + radialLiftY, off[2]);
              batched.setMatrixAt(instId, this._tempMatrix);
            }
          }
        }
        this._syncSystemRenderMode(systemId);
        continue;
      }

      allSkippedCpu = false;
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
      this._syncSystemRenderMode(systemId);
    }
    if (!allSkippedCpu) {
      this.picker.markDirty(onlySystemId);
      this.invalidateSection?.();
      if (!this.splitState && (this.state.clipAxis !== "off" || this._clipCulledIds.size > 0)) {
        this._applyClipBoundsCulling({ force: true });
      }
    }
    this._syncContactShadow();
    this._syncGuideLines();
    this._syncFocusOverlay();
    this._syncPinPosition();
  }

  setVisualMode(mode) {
    this.surface?.set(false);
    this.state.visualMode = mode;
    // Ghost and X-Ray change materials only. Keep the existing split indices.
    for (const id of this.systems.keys()) this._syncSystemRenderMode(id);
  }

  _syncPivotAndHeight() {
    const pv = this._canonicalPivot;
    const norm = computeHeightNormalizationScale(pv.rawHeight, this.state.heightPreset);
    this._heightNormScale = norm.scale;
    this._activeStandingHeightM = norm.heightMeters;
    this.pivotGroup.scale.setScalar(norm.scale);
    this.pivotGroup.position.set(
      -pv.pivotX * norm.scale,
      -pv.pivotY * norm.scale,
      -pv.pivotZ * norm.scale
    );
    this.rootGroup.updateMatrixWorld(true);
    this.pivotGroup.updateMatrixWorld(true);
    this.telemetry.standingHeightM = Number((norm.heightMeters * this.getWorldScale()).toFixed(2));
  }

  setHeightPreset(preset) {
    const valid = ["1.65", "1.75", "1.85", "raw"];
    const next = valid.includes(String(preset)) ? String(preset) : "1.75";
    this.state.heightPreset = next;
    this._syncPivotAndHeight();
    this.refreshAxialClipPlane();
    if (this.splitState) this._syncSplitHalves();
    this.picker.markDirty();
    this._syncContactShadow();
    this._syncFocusOverlay();
    this._syncPinPosition();
    return this._activeStandingHeightM;
  }

  getBaseStandingHeightMeters() {
    return this._activeStandingHeightM;
  }

  getStandingHeightMeters() {
    return this._activeStandingHeightM * this.getWorldScale();
  }

  getFloorYOffset() {
    return this.floorYOffset;
  }

  setFloorYOffset(yMeters, { reposition = true } = {}) {
    const clamped = Math.max(-0.5, Math.min(0.5, Number(yMeters) || 0));
    const delta = clamped - this.floorYOffset;
    this.floorYOffset = clamped;
    if (reposition && this.state.bodyPose === "standing" && this.state.drilldownRootId === null) {
      const p = this.rootGroup.position;
      const nextY = Math.max(this.floorYOffset, p.y + delta);
      this.setWorldPose([p.x, nextY, p.z], this.getWorldScale(), { floorClamp: true });
    }
    return this.floorYOffset;
  }

  trimFloorYOffset(deltaMeters) {
    return this.setFloorYOffset(this.floorYOffset + (Number(deltaMeters) || 0), { reposition: true });
  }

  getWorldScale() {
    return this.rootGroup.scale.x;
  }

  getModelFootLocalY() {
    return this._modelFootLocalY;
  }

  setWorldPose(pos, scale, { yaw = undefined, floorClamp = undefined, snapToFloor = false } = {}) {
    const isImmersive = Boolean(
      this.state.passthroughActive || this.sceneEl.is("vr-mode") || this.sceneEl.is("ar-mode")
    );
    const shouldClamp =
      floorClamp !== undefined
        ? Boolean(floorClamp)
        : isImmersive && this.state.bodyPose === "standing" && this.state.drilldownRootId === null;

    let targetPos = pos;
    if (shouldClamp) {
      const res = clampModelPoseToFloor(pos, scale, {
        minFootLocalY: this._modelFootLocalY,
        floorYOffset: this.floorYOffset,
        snapOnRelease: snapToFloor,
      });
      targetPos = res.pos;
    }

    this.rootGroup.position.set(targetPos[0], targetPos[1], targetPos[2]);
    this.rootGroup.scale.setScalar(scale);
    if (yaw !== undefined && Number.isFinite(yaw)) {
      this.rootGroup.rotation.order = "YXZ";
      this.rootGroup.rotation.set(0, yaw, 0);
    }
    this.rootGroup.updateMatrixWorld(true);
    this.pivotGroup.updateMatrixWorld(true);
    this.telemetry.standingHeightM = Number((this._activeStandingHeightM * scale).toFixed(2));
    this.refreshAxialClipPlane();
    if (!this.splitState && this.state.clipAxis === "freehand") {
      this._applyClipBoundsCulling({ force: false });
    }
    if (this.splitState) this._syncSplitHalves();
    if (!this.detachedTransforms.size) this.picker.markDirty();
    if (this.detachedTransforms.size) this.applyDissectionState();
    this._syncContactShadow();
  }

  snapToFloorIfNear({ snapThresholdM = 0.12 } = {}) {
    if (this.state.bodyPose !== "standing" || this.state.drilldownRootId !== null) return false;
    const p = this.rootGroup.position;
    const sc = this.getWorldScale();
    const res = clampModelPoseToFloor([p.x, p.y, p.z], sc, {
      minFootLocalY: this._modelFootLocalY,
      floorYOffset: this.floorYOffset,
      snapOnRelease: true,
      snapThresholdM,
    });
    if (res.clamped || res.snapped) {
      this.setWorldPose(res.pos, sc, { floorClamp: true });
      return true;
    }
    return false;
  }

  placeOnFloorInFrontOfViewer(headPos, headYawRad, { distanceM = 1.5, scale = 1.0 } = {}) {
    if (this.state.bodyPose !== "standing") {
      this.state.bodyPose = "standing";
    }
    const pose = computeFloorStandingPose(
      headPos,
      headYawRad,
      distanceM,
      this._modelFootLocalY,
      scale,
      this.floorYOffset
    );
    this.setWorldPose(pose.pos, pose.scale, { yaw: pose.yaw, floorClamp: true });
    return pose;
  }

  isSplitActive() {
    return Boolean(this.splitState && !this.splitState.closing);
  }

  _ensureSplitMeshB(systemId) {
    const THREE = this.THREE;
    const rec = this.systems.get(systemId);
    if (!rec?.fastMesh) return;
    const planeB = this._splitPlanesB;
    const splitSide = this._clipSide(systemId);
    if (!rec.splitSolidMatB) {
      rec.splitSolidMatB = createTissueBatchedMaterial(
        THREE,
        systemId,
        rec.def.default_color || "#cccccc",
        this._tissueUniforms,
        planeB,
        { batched: false }
      );
      rec.splitSolidMatB.side = splitSide;
    } else {
      rec.splitSolidMatB.clippingPlanes = planeB;
      rec.splitSolidMatB.side = splitSide;
    }
    rec.splitGhostMatB ??= this._createGhost(rec, { splitB: true });
    // The plane is fixed in atlas space during opening. Include hidden
    // structures so later reveals never overrun B or require resizing.
    let capacity = 0, overlap = false;
    for (const [id, range] of rec.partIndexRanges) {
      if (this._splitCulledIdsB.has(id)) continue;
      capacity += range.indexCount;
      if (!this._splitCulledIdsA.has(id)) overlap = true;
    }
    if (!overlap) this.splitState.pendingSystems.delete(systemId);
    if (rec.splitMeshB && rec.splitIndexArrayB.length < capacity) this._releaseSplitMesh(rec);
    if (!rec.splitMeshB) {
      // Share vertex buffers with half A, but submit a separate range of indices.
      const srcFastGeo = rec.fastMesh.geometry;
      const splitGeoB = new THREE.BufferGeometry();
      splitGeoB.setAttribute("position", srcFastGeo.getAttribute("position"));
      splitGeoB.setAttribute("normal", srcFastGeo.getAttribute("normal"));
      splitGeoB.setAttribute("avTissue", srcFastGeo.getAttribute("avTissue"));
      splitGeoB.setAttribute("avExplode", srcFastGeo.getAttribute("avExplode"));
      splitGeoB.setAttribute("avAxis", srcFastGeo.getAttribute("avAxis"));
      const srcIdx = rec.batchedMesh.geometry.getIndex();
      const splitIndexArrayB = new srcIdx.array.constructor(Math.max(3, capacity));
      splitGeoB.setIndex(new THREE.BufferAttribute(splitIndexArrayB, 1).setUsage(THREE.DynamicDrawUsage));
      splitGeoB.setDrawRange(0, 0);

      const meshB = new THREE.Mesh(splitGeoB, rec.splitSolidMatB);
      meshB.name = `splitB-${systemId}`;
      meshB.userData.systemId = systemId;
      meshB.userData.isAnatomySplitB = true;
      meshB.frustumCulled = false;
      meshB.renderOrder = rec.fastMesh.renderOrder;
      meshB.visible = false;
      rec.splitMeshB = meshB;
      rec.splitIndexArrayB = splitIndexArrayB;
      this.pivotGroup.add(meshB);
    }
    if (overlap) rec.splitVertexSides ??= new Uint8Array(rec.fastMesh.geometry.attributes.position.count);
  }

  _computeSplitCullSets() {
    this._splitCulledIdsA.clear();
    this._splitCulledIdsB.clear();
    const sp = this.splitState;
    if (!sp) return;
    const { x: nx, y: ny, z: nz } = sp.localPlane.normal;
    const d = sp.localPlane.constant;
    for (const [structId, box] of this._structureBounds.entries()) {
      const dist = nx * box.cx + ny * box.cy + nz * box.cz + d;
      const limit = projectedRadius(box, nx, ny, nz) + SPLIT_MARGIN;
      if (dist < -limit) this._splitCulledIdsA.add(structId);
      if (dist > limit) this._splitCulledIdsB.add(structId);
    }
    this.telemetry.clipCulledCount = Math.min(
      this._splitCulledIdsA.size,
      this._splitCulledIdsB.size
    );
  }

  _applySplitMaterialsOnce() {
    const THREE = this.THREE;
    if (this._materialsClipMode === "split") return;
    this._materialsClipMode = "split";
    this._materialsClipCount = 1;
    this.clipPlanes = this._splitPlanesA;
    for (const [systemId, rec] of this.systems.entries()) {
      const splitSide = this._clipSide(systemId);
      if (rec.fastSolidMaterial) {
        rec.fastSolidMaterial.clippingPlanes = this._splitPlanesA;
        rec.fastSolidMaterial.side = splitSide;
      }
      if (rec.solidMaterial) {
        rec.solidMaterial.clippingPlanes = this._splitPlanesA;
        rec.solidMaterial.side = splitSide;
      }
      if (rec.fastGhostMaterial) rec.fastGhostMaterial.clippingPlanes = this._splitPlanesA;
      if (rec.ghostMaterial) rec.ghostMaterial.clippingPlanes = this._splitPlanesA;
      if (rec.splitSolidMatB) {
        rec.splitSolidMatB.clippingPlanes = this._splitPlanesB;
        rec.splitSolidMatB.side = splitSide;
      }
      if (rec.splitGhostMatB) rec.splitGhostMatB.clippingPlanes = this._splitPlanesB;
    }
    this.focusOverlayMat.clippingPlanes = this._splitPlanesA;
    if (this.selectedHighlightMat) {
      this.selectedHighlightMat.clippingPlanes = this._splitPlanesA;
    }
    if (this.selectedHighlightMatB) {
      this.selectedHighlightMatB.clippingPlanes = this._splitPlanesB;
    }
  }

  setSplitCut(worldNormal, worldPoint, { gapMeters = 0.44, durationMs = 420 } = {}) {
    this.surface?.set(false);
    if (this.detachedTransforms.size) return false;
    const THREE = this.THREE;
    if (this.state.mode !== "assembled" || this.state.explodeFactor > 0.01) {
      this.setDissection("assembled", 0);
    }
    if (this._clipCulledIds.size > 0) {
      this._clipCulledIds.clear();
      this._cullPlaneValid = false;
    }
    this.pivotGroup.updateMatrixWorld(true);
    const invRoot = this._tmpWorldMat.copy(this.pivotGroup.matrixWorld).invert();
    const worldPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(
      new THREE.Vector3(worldNormal[0], worldNormal[1], worldNormal[2]).normalize(),
      new THREE.Vector3(worldPoint[0], worldPoint[1], worldPoint[2])
    );
    const localPlane = worldPlane.clone().applyMatrix4(invRoot);
    const localNormal = localPlane.normal.clone().normalize();
    const localPoint = new THREE.Vector3(worldPoint[0], worldPoint[1], worldPoint[2]).applyMatrix4(
      invRoot
    );

    this.state.clipAxis = "split";
    this.state.clipFrozen = false;
    if (this.clipHelper) this.clipHelper.visible = false;
    this._lastPickedSplitHalf = null;

    this.splitState = {
      localNormal,
      localPoint,
      localPlane,
      // In XR show the sphere-culled cut immediately. Spread the extra index
      // work over the opening animation, one system per frame.
      pendingSystems: new Set(this._immersiveRendering ? this.systems.keys() : []),
      targetGap: gapMeters,
      startGap: 0,
      currentGap: 0,
      startMs: performance.now(),
      durationMs,
      closing: false,
      planeA: this._splitPlaneA,
      planeB: this._splitPlaneB,
    };

    this._computeSplitCullSets();
    for (const systemId of this.systems.keys()) {
      this._ensureSplitMeshB(systemId);
    }
    this._materialsClipMode = "off"; // Force one-time material bind to split planes
    this._applySplitMaterialsOnce();
    this._syncSplitHalves();
    this.applyVisibilityAndHighlights();
    this._syncContactShadow();
    return true;
  }

  clearSplitCut({ animate = true, durationMs = 320 } = {}) {
    if (!this.splitState) return false;
    if (animate && this.splitState.currentGap > 0.01) {
      this.splitState.closing = true;
      this.splitState.startGap = this.splitState.currentGap;
      this.splitState.targetGap = 0;
      this.splitState.startMs = performance.now();
      this.splitState.durationMs = durationMs;
      return true;
    }
    this._finalizeClearSplit();
    return true;
  }

  _finalizeClearSplit({ skipMaterialReset = false } = {}) {
    this.splitState = null;
    this._splitCulledIdsA.clear();
    this._splitCulledIdsB.clear();
    this._lastPickedSplitHalf = null;
    this.telemetry.clipCulledCount = 0;
    if (this.selectedHighlightMeshB) {
      this.pivotGroup.remove(this.selectedHighlightMeshB);
      this.selectedHighlightMeshB = null;
    }
    for (const rec of this.systems.values()) {
      this._releaseSplitMesh(rec);
      if (rec.fastMesh) {
        rec.fastMesh.position.set(0, 0, 0);
      }
    }
    if (this.state.clipAxis === "split") {
      this.state.clipAxis = "off";
    }
    if (!skipMaterialReset) {
      this._applyClipPlanesToMaterials(false, { force: true });
    }
    this.applyVisibilityAndHighlights();
    this._syncContactShadow();
  }

  _syncSplitHalves() {
    const sp = this.splitState;
    if (!sp) return;
    this.pivotGroup.updateMatrixWorld(true);

    const halfGap = sp.currentGap * 0.5;
    const shift = this._splitTmpShift.copy(sp.localNormal).multiplyScalar(halfGap);

    // Half A: mutate persistent plane in place (zero per-frame material mutations!)
    this._splitTmpP.copy(sp.localPoint).add(shift);
    this._splitTmpLocalPlane.setFromNormalAndCoplanarPoint(sp.localNormal, this._splitTmpP);
    this._splitPlaneA.copy(this._splitTmpLocalPlane).applyMatrix4(this.pivotGroup.matrixWorld);

    // Half B: mutate persistent plane in place
    this._splitTmpN.copy(sp.localNormal).negate();
    this._splitTmpP.copy(sp.localPoint).sub(shift);
    this._splitTmpLocalPlane.setFromNormalAndCoplanarPoint(this._splitTmpN, this._splitTmpP);
    this._splitPlaneB.copy(this._splitTmpLocalPlane).applyMatrix4(this.pivotGroup.matrixWorld);

    this._applySplitMaterialsOnce();

    const ghostActive = this.state.ghostOthers && this.state.selectedId !== null;
    const visMode = this.state.visualMode;

    for (const [systemId, rec] of this.systems.entries()) {
      const useGhost =
        ghostActive ||
        visMode === "xray" ||
        (visMode === "ghost_skeleton" && systemId !== "skeletal");
      if (rec.fastMesh && rec.fastMesh.visible) {
        rec.fastMesh.position.set(shift.x, shift.y, shift.z);
      }
      if (rec.splitMeshB) {
        rec.splitMeshB.material = useGhost ? rec.splitGhostMatB : rec.splitSolidMatB;
        rec.splitMeshB.position.set(-shift.x, -shift.y, -shift.z);
        rec.splitMeshB.visible = Boolean(rec.fastMesh?.visible);
      }
    }

    this._syncFocusOverlay();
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
      if (this.splitState && !this.detachedTransforms.has(structureId)) {
        const sp = this.splitState;
        const useHalfB =
          structureId === this.state.selectedId && this._lastPickedSplitHalf
            ? this._lastPickedSplitHalf === "B"
            : (s.centroid[0] - sp.localPoint.x) * sp.localNormal.x +
                (s.centroid[1] - sp.localPoint.y) * sp.localNormal.y +
                (s.centroid[2] - sp.localPoint.z) * sp.localNormal.z <
              0;
        const sign = useHalfB ? -0.5 : 0.5;
        this._tmpInstMat.elements[12] += sp.localNormal.x * sp.currentGap * sign;
        this._tmpInstMat.elements[13] += sp.localNormal.y * sp.currentGap * sign;
        this._tmpInstMat.elements[14] += sp.localNormal.z * sp.currentGap * sign;
      }
      return outMatrix.multiplyMatrices(batched.matrixWorld, this._tmpInstMat);
    }
    const off = this.getStructureWorldOffset(structureId);
    this.pivotGroup.updateMatrixWorld(true);
    this._tmpInstMat.makeTranslation(off[0], off[1], off[2]);
    return outMatrix.multiplyMatrices(this.pivotGroup.matrixWorld, this._tmpInstMat);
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

  // A controller ray originates at the hand, but the apparent strand radius
  // depends on the viewer. Synthetic geometry probes have no viewing camera.
  _pickCamera(raycaster) {
    const xr = this.sceneEl.renderer.xr;
    return xr?.isPresenting ? xr.getCamera() : raycaster.camera;
  }

  pickWithRay(raycaster, { maxDistance = Infinity } = {}) {
    if (this.surface?.visible) return null;
    const camera = this._pickCamera(raycaster);
    if (this.splitState) {
      const sp = this.splitState;
      this.pivotGroup.updateMatrixWorld(true);
      const halfGap = sp.currentGap * 0.5;
      const shiftLocal = this._splitTmpShift.copy(sp.localNormal).multiplyScalar(halfGap);
      // World-space translation vector corresponding to local shift (+shiftLocal in pivotGroup)
      const p0 = this._splitTmpP.set(0, 0, 0).applyMatrix4(this.pivotGroup.matrixWorld);
      const p1 = this._splitTmpN.copy(shiftLocal).applyMatrix4(this.pivotGroup.matrixWorld);
      const wx = p1.x - p0.x;
      const wy = p1.y - p0.y;
      const wz = p1.z - p0.z;

      // Unshifted world clip planes for picker (picker holds unshifted body-space geometry)
      this._splitTmpLocalPlane.setFromNormalAndCoplanarPoint(sp.localNormal, sp.localPoint);
      this._splitClipA.copy(this._splitTmpLocalPlane).applyMatrix4(this.pivotGroup.matrixWorld);
      this._splitClipB.copy(this._splitClipA).negate();

      // Test Half A (shifted by +w -> test ray shifted by -w against unshifted body)
      this._splitRayA.origin.set(
        raycaster.ray.origin.x - wx,
        raycaster.ray.origin.y - wy,
        raycaster.ray.origin.z - wz
      );
      this._splitRayA.direction.copy(raycaster.ray.direction);
      const hitA = this.picker.pick(this._splitRayA, this.pivotGroup, this.systems, {
        clipPlane: [this._splitClipA],
        camera, viewShift: this._splitTmpShift.set(wx, wy, wz),
        maxDistance,
      });
      if (hitA) {
        hitA.point.x += wx;
        hitA.point.y += wy;
        hitA.point.z += wz;
        hitA.splitHalf = "A";
      }

      // Test Half B (shifted by -w -> test ray shifted by +w against unshifted body)
      const maxDistB = hitA ? Math.min(maxDistance, hitA.distance) : maxDistance;
      this._splitRayB.origin.set(
        raycaster.ray.origin.x + wx,
        raycaster.ray.origin.y + wy,
        raycaster.ray.origin.z + wz
      );
      this._splitRayB.direction.copy(raycaster.ray.direction);
      const hitB = this.picker.pick(this._splitRayB, this.pivotGroup, this.systems, {
        clipPlane: [this._splitClipB],
        camera, viewShift: this._splitTmpShift.set(-wx, -wy, -wz),
        maxDistance: maxDistB,
      });
      if (hitB) {
        hitB.point.x -= wx;
        hitB.point.y -= wy;
        hitB.point.z -= wz;
        hitB.splitHalf = "B";
      }

      this.telemetry.pickMsP95 = this.picker.pickMsP95;
      const best = hitB && (!hitA || hitB.distance < hitA.distance) ? hitB : hitA;
      if (best) this._lastPickedSplitHalf = best.splitHalf;
      return best || null;
    }

    const clipPlane = this.clipPlanes.length ? this.clipPlanes : null;
    const res = this.picker.pick(raycaster.ray, this.pivotGroup, this.systems, {
      clipPlane, camera,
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
    if (this.surface?.visible) return null;
    const targets = [];
    for (const rec of this.systems.values()) {
      if (rec.batchedMesh && (rec.systemShown ?? rec.batchedMesh.visible)) {
        targets.push(rec.batchedMesh);
      }
    }
    if (targets.length === 0) return null;
    const hits = raycaster.intersectObjects(targets, false);
    const clipActive = this.state.clipAxis !== "off";
    for (const hit of hits) {
      if (hit.distance > maxDistance) break;
      if (clipActive && this.clipPlanes.some(p => p.distanceToPoint(hit.point) < 0)) continue;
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

  _systemHasDetachedParts(systemId) {
    for (const structId of this.detachedTransforms.keys()) {
      if (this.structuresById.get(structId)?.system_id === systemId) return true;
    }
    for (const structId of this._returnAnims.keys()) {
      if (this.structuresById.get(structId)?.system_id === systemId) return true;
    }
    return false;
  }

  _canUseFastMesh(systemId) {
    const rec = this.systems.get(systemId);
    if (!rec?.fastMesh || !rec.batchedMesh) return false;
    // Fast single-draw path works for Assembled, Spread (uniform per-system shift),
    // AND Radial Explode (GPU vertex attribute `avExplode * uAvExplodeFactor`) at 80-90 FPS!
    const supportsFast =
      this.state.mode === "assembled" ||
      this.state.explodeFactor <= 0.0005 ||
      this.state.mode === "spread" ||
      this.state.mode === "radial";
    if (!supportsFast) return false;
    if (this._systemHasDetachedParts(systemId)) return false;
    // Cut hover is tooltip-only, including both shifted split halves.
    if (this.splitState || this.clipPlanes.length) return true;
    // Desktop hover changes rapidly on pointermove: let the single hovered system use batchedMesh
    // without rebuilding index buffers; VR never sets hoveredId so all 7 systems stay on fastMesh.
    if (
      this.state.hoveredId !== null &&
      this.structuresById.get(this.state.hoveredId)?.system_id === systemId
    ) {
      return false;
    }
    return true;
  }

  _refineSplitSystem() {
    const pending = this.splitState.pendingSystems;
    const id = pending.values().next().value;
    pending.delete(id);
    const rec = this.systems.get(id);
    if (!rec?.fastMesh) return;
    rec.fastIndexDirty = true;
    this._syncSystemRenderMode(id);
  }

  _rebuildFastMeshIndex(rec, skipId = null) {
    const batched = rec.batchedMesh;
    const fastMesh = rec.fastMesh;
    const fastIdx = rec.fastIndexArray;
    if (!batched || !fastMesh || !fastIdx) return;
    const srcIdx = batched.geometry.getIndex()?.array;
    if (!srcIdx) return;

    const started = performance.now();
    const split = this.splitState;
    const splitIdxB = split ? rec.splitIndexArrayB : null;
    const refine = split && !split.pendingSystems.has(rec.def.id);
    const positions = batched.geometry.getAttribute("position").array;
    const offsets = { a: 0, b: 0 };
    const full = this.telemetry.cutIndex === "full";
    let first = fastIdx.length, end = 0;

    for (const [instanceId, structId] of rec.partsByBatchIndex.entries()) {
      const r = rec.partIndexRanges.get(structId);
      if (!r || r.indexCount <= 0) continue;
      const previous = r.packedStart;
      r.packedStart = -1;
      if (structId === skipId || !batched.getVisibleAt(instanceId)) continue;

      // Source ranges are immutable for this LOD. Retain every part that still
      // occupies its old span, without changing draw order or adding draws.
      if (!split) {
        r.packedStart = offsets.a;
        offsets.a += r.indexCount;
        if (full || previous !== r.packedStart) {
          fastIdx.set(srcIdx.subarray(r.indexStart, r.indexStart + r.indexCount), r.packedStart);
          first = Math.min(first, r.packedStart);
          end = offsets.a;
        }
        continue;
      }

      const slice = srcIdx.subarray(r.indexStart, r.indexStart + r.indexCount);
      const keepA = !this._splitCulledIdsA.has(structId);
      const keepB = splitIdxB && !this._splitCulledIdsB.has(structId);
      if (refine && keepA && keepB) {
        appendSplitTriangles(
          slice, positions, r, split.localPlane, rec.splitVertexSides, fastIdx, splitIdxB, offsets
        );
        continue;
      }
      if (keepA) {
        fastIdx.set(slice, offsets.a);
        offsets.a += r.indexCount;
      }
      if (keepB) {
        splitIdxB.set(slice, offsets.b);
        offsets.b += r.indexCount;
      }
    }

    this._updateIndexRange(fastMesh.geometry, offsets.a, split ? 0 : first, split ? offsets.a : end);
    if (splitIdxB) this._updateIndexRange(rec.splitMeshB.geometry, offsets.b);

    rec.fastIndexDirty = false;
    rec.fastSkipId = skipId;
    this.telemetry.indexRebuilds++;
    this.telemetry.indexCpuMs += performance.now() - started;
  }

  _updateIndexRange(geometry, count, first = 0, end = count) {
    geometry.setDrawRange(0, count);
    if (end <= first) return;
    const index = geometry.getIndex();
    this.telemetry.indexBytes += (end - first) * index.array.BYTES_PER_ELEMENT;
    // Multiple changes can precede a render, especially for hidden systems.
    // Keep unflushed ranges until Three uploads the current buffer.
    for (const range of index.updateRanges) {
      first = Math.min(first, range.start);
      end = Math.max(end, range.start + range.count);
    }
    index.clearUpdateRanges();
    index.addUpdateRange(first, end - first);
    index.needsUpdate = true;
  }

  _syncSystemRenderMode(systemId) {
    const rec = this.systems.get(systemId);
    if (!rec?.batchedMesh) return;
    const sysShown = Boolean(rec.systemShown);
    const ghostActive = this.state.ghostOthers && this.state.selectedId !== null;
    const visMode = this.state.visualMode;
    const useGhost =
      ghostActive ||
      visMode === "xray" ||
      (visMode === "ghost_skeleton" && systemId !== "skeletal");

    rec.batchedMesh.material = useGhost ? rec.ghostMaterial : rec.solidMaterial;

    if (!sysShown) {
      rec.batchedMesh.visible = false;
      if (rec.fastMesh) rec.fastMesh.visible = false;
      if (rec.splitMeshB) rec.splitMeshB.visible = false;
      return;
    }

    if (this._canUseFastMesh(systemId)) {
      const selInSys =
        !ghostActive &&
        this.state.selectedId !== null &&
        this.structuresById.get(this.state.selectedId)?.system_id === systemId
          ? this.state.selectedId
          : null;
      if (rec.fastIndexDirty || rec.fastSkipId !== selInSys) {
        this._rebuildFastMeshIndex(rec, selInSys);
      }
      rec.fastMesh.material = useGhost ? rec.fastGhostMaterial : rec.fastSolidMaterial;
      if (this.splitState) {
        const halfGap = this.splitState.currentGap * 0.5;
        const ln = this.splitState.localNormal;
        rec.fastMesh.position.set(ln.x * halfGap, ln.y * halfGap, ln.z * halfGap);
        if (rec.splitMeshB) {
          rec.splitMeshB.material = useGhost ? rec.splitGhostMatB : rec.splitSolidMatB;
          rec.splitMeshB.position.set(-ln.x * halfGap, -ln.y * halfGap, -ln.z * halfGap);
          rec.splitMeshB.visible = true;
        }
      } else if (this.state.mode === "spread" && this.state.explodeFactor > 0.0005) {
        const sysOff = this._liveSpreadOffsets.get(systemId) || [0, 0, 0];
        rec.fastMesh.position.set(sysOff[0], sysOff[1], sysOff[2]);
        if (rec.splitMeshB) rec.splitMeshB.visible = false;
      } else {
        rec.fastMesh.position.set(0, 0, 0);
        if (rec.splitMeshB) rec.splitMeshB.visible = false;
      }
      rec.fastMesh.visible = true;
      rec.batchedMesh.visible = false;
    } else {
      if (rec.fastMesh) rec.fastMesh.visible = false;
      if (rec.splitMeshB) rec.splitMeshB.visible = false;
      rec.batchedMesh.visible = true;
    }
  }

  _syncEyeCover() {
    if (!this._hraIrises?.[0]) return;
    const cover = this._tissueUniforms.eyeCover.value;
    if (this.state.mode !== "assembled" || this.detachedTransforms.size) {
      cover.set(0, 0);
      return;
    }
    for (const [i, iris] of this._hraIrises.entries()) {
      cover.setComponent(i, iris && isStructureVisible(iris, this.state) ? 1 : 0);
    }
  }

  applyVisibilityAndHighlights(onlySystemId = null) {
    this._syncEyeCover();
    this.studio?.invalidate();
    for (const [systemId, rec] of this.systems.entries()) {
      if (onlySystemId && systemId !== onlySystemId) continue;
      const batched = rec.batchedMesh;
      if (!batched) continue;

      const sysShown =
        this.state.isolatedId !== null ||
        (this.state.drilldownIds !== null && this.state.drilldownIds.size > 0) ||
        Boolean(this.state.compareIds) || Boolean(this.state.systemVisible.get(systemId));
      rec.systemShown = sysShown;

      for (const [instanceId, structId] of rec.partsByBatchIndex.entries()) {
        const s = this.structuresById.get(structId);
        if (!s) continue;
        const vis = isStructureVisible(s, this.state) && !this._clipCulledIds.has(structId);
        batched.setVisibleAt(instanceId, vis);
        this._setInstanceColor(batched, instanceId, structId);
      }
      rec.fastIndexDirty = true;
      this._syncSystemRenderMode(systemId);
    }

    this.picker.markDirty(onlySystemId);
    this.invalidateSection?.();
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
    this._syncSystemRenderMode(s.system_id);
  }

  _setInstanceColor(batched, instanceId, structId) {
    if (structId === this.state.selectedId) {
      this._tempColor.setHex(COLOR_SELECT);
    } else if (!this.clipPlanes.length && structId === this.state.hoveredId) {
      this._tempColor.setHex(COLOR_HOVER);
    } else {
      this._tempColor.setHex(COLOR_WHITE);
    }
    batched.setColorAt(instanceId, this._tempColor);
  }

  _syncFocusOverlay() {
    if (this.focusOverlayMesh) {
      this.pivotGroup.remove(this.focusOverlayMesh);
      this.focusOverlayMesh = null;
    }
    if (this.selectedHighlightMesh) {
      this.pivotGroup.remove(this.selectedHighlightMesh);
      this.selectedHighlightMesh = null;
    }
    if (this.selectedHighlightMeshB) {
      this.pivotGroup.remove(this.selectedHighlightMeshB);
      this.selectedHighlightMeshB = null;
    }
    if (this.state.selectedId === null) {
      return;
    }
    const s = this.structuresById.get(this.state.selectedId);
    if (!s) return;
    const rec = this.systems.get(s.system_id);
    const geo = rec?.partGeometries.get(s.id);
    const instId = rec?.batchIndexByStructureId.get(s.id);
    if (!geo || !rec?.batchedMesh || instId === undefined) return;
    if (!(rec.systemShown ?? rec.batchedMesh.visible) || !rec.batchedMesh.getVisibleAt(instId)) {
      return;
    }

    if (this.state.ghostOthers) {
      const mesh = new this.THREE.Mesh(geo, this.focusOverlayMat);
      mesh.matrixAutoUpdate = false;
      rec.batchedMesh.getMatrixAt(instId, mesh.matrix);
      if (this.splitState) {
        const sp = this.splitState;
        const h = sp.currentGap * 0.5;
        mesh.matrix.elements[12] += sp.localNormal.x * h;
        mesh.matrix.elements[13] += sp.localNormal.y * h;
        mesh.matrix.elements[14] += sp.localNormal.z * h;
      }
      mesh.renderOrder = 2;
      this.focusOverlayMesh = mesh;
      this.pivotGroup.add(mesh);
      return;
    }

    // When the owning system renders via fastMesh (skipping selectedId), draw the single
    // selected structure in 1 draw call using the tissue cyan-Fresnel highlight material.
    if (rec.fastMesh?.visible) {
      if (!this.selectedHighlightMat) {
        this.selectedHighlightMat = createTissueBatchedMaterial(
          this.THREE,
          s.system_id,
          rec.def.default_color || "#cccccc",
          this._tissueUniforms,
          this.clipPlanes,
          { batched: false, forceSelected: true }
        );
      } else {
        this.selectedHighlightMat.userData.systemColor?.set(rec.def.default_color || "#cccccc");
        this.selectedHighlightMat.clippingPlanes = this.clipPlanes;
        this.selectedHighlightMat.side =
          this.clipPlanes.length > 0
            ? this._clipSide(s.system_id)
            : defaultTissueSide(this.THREE, s.system_id);
      }
      const mesh = new this.THREE.Mesh(geo, this.selectedHighlightMat);
      mesh.matrixAutoUpdate = false;
      rec.batchedMesh.getMatrixAt(instId, mesh.matrix);
      if (this.splitState) {
        const sp = this.splitState;
        const h = sp.currentGap * 0.5;
        mesh.matrix.elements[12] += sp.localNormal.x * h;
        mesh.matrix.elements[13] += sp.localNormal.y * h;
        mesh.matrix.elements[14] += sp.localNormal.z * h;
      }
      mesh.renderOrder = rec.fastMesh.renderOrder;
      this.studio.caster(mesh);
      this.selectedHighlightMesh = mesh;
      this.pivotGroup.add(mesh);

      // In Split-Body mode, also highlight the structure in Half B (handles bisected organs cleanly!)
      if (this.splitState) {
        const sp = this.splitState;
        const planesB = this._splitPlanesB;
        const splitSide = this._clipSide(s.system_id);
        if (!this.selectedHighlightMatB) {
          this.selectedHighlightMatB = createTissueBatchedMaterial(
            this.THREE,
            s.system_id,
            rec.def.default_color || "#cccccc",
            this._tissueUniforms,
            planesB,
            { batched: false, forceSelected: true }
          );
          this.selectedHighlightMatB.side = splitSide;
        } else {
          this.selectedHighlightMatB.userData.systemColor?.set(rec.def.default_color || "#cccccc");
          this.selectedHighlightMatB.clippingPlanes = planesB;
          this.selectedHighlightMatB.side = splitSide;
        }
        const meshB = new this.THREE.Mesh(geo, this.selectedHighlightMatB);
        meshB.matrixAutoUpdate = false;
        rec.batchedMesh.getMatrixAt(instId, meshB.matrix);
        const h = sp.currentGap * 0.5;
        meshB.matrix.elements[12] -= sp.localNormal.x * h;
        meshB.matrix.elements[13] -= sp.localNormal.y * h;
        meshB.matrix.elements[14] -= sp.localNormal.z * h;
        meshB.renderOrder = rec.fastMesh.renderOrder;
        this.selectedHighlightMeshB = meshB;
        this.pivotGroup.add(meshB);
      }
    }
  }

  pickAllWithRay(raycaster, { maxDistance = Infinity, maxHits = 24 } = {}) {
    if (this.surface?.visible) return [];
    const camera = this._pickCamera(raycaster);
    if (this.splitState) {
      const sp = this.splitState;
      this.pivotGroup.updateMatrixWorld(true);
      const halfGap = sp.currentGap * 0.5;
      const shiftLocal = this._splitTmpShift.copy(sp.localNormal).multiplyScalar(halfGap);
      const p0 = this._splitTmpP.set(0, 0, 0).applyMatrix4(this.pivotGroup.matrixWorld);
      const p1 = this._splitTmpN.copy(shiftLocal).applyMatrix4(this.pivotGroup.matrixWorld);
      const wx = p1.x - p0.x;
      const wy = p1.y - p0.y;
      const wz = p1.z - p0.z;
      this._splitTmpLocalPlane.setFromNormalAndCoplanarPoint(sp.localNormal, sp.localPoint);
      this._splitClipA.copy(this._splitTmpLocalPlane).applyMatrix4(this.pivotGroup.matrixWorld);
      this._splitClipB.copy(this._splitClipA).negate();

      this._splitRayA.origin.set(raycaster.ray.origin.x - wx, raycaster.ray.origin.y - wy, raycaster.ray.origin.z - wz);
      this._splitRayA.direction.copy(raycaster.ray.direction);
      const hitsA = this.picker.pickAll(this._splitRayA, this.pivotGroup, this.systems, {
        camera, viewShift: this._splitTmpShift.set(wx, wy, wz),
        clipPlane: [this._splitClipA], maxDistance, maxHits,
      });
      for (const h of hitsA) { h.point.x += wx; h.point.y += wy; h.point.z += wz; }

      this._splitRayB.origin.set(raycaster.ray.origin.x + wx, raycaster.ray.origin.y + wy, raycaster.ray.origin.z + wz);
      this._splitRayB.direction.copy(raycaster.ray.direction);
      const hitsB = this.picker.pickAll(this._splitRayB, this.pivotGroup, this.systems, {
        camera, viewShift: this._splitTmpShift.set(-wx, -wy, -wz),
        clipPlane: [this._splitClipB], maxDistance, maxHits,
      });
      for (const h of hitsB) { h.point.x -= wx; h.point.y -= wy; h.point.z -= wz; }

      const byId = new Map();
      for (const h of [...hitsA, ...hitsB]) {
        const prev = byId.get(h.structureId);
        if (!prev || h.distance < prev.distance) byId.set(h.structureId, h);
      }
      const merged = [...byId.values()].sort((a, b) => a.distance - b.distance || a.structureId - b.structureId);
      if (merged.length > maxHits) merged.length = maxHits;
      return merged;
    }

    const clipPlane = this.clipPlanes.length ? this.clipPlanes : null;
    return this.picker.pickAll(raycaster.ray, this.pivotGroup, this.systems, {
      clipPlane, maxDistance, maxHits, camera,
    });
  }

  /**
   * On-demand Alt+Scroll depth-stack cycling under desktop pointer `(clientX, clientY)`.
   * Ghosts occluding structures temporarily while viewing an occluded hit (`index > 0`).
   */
  cycleDepthPick(clientX, clientY, delta = 1) {
    const canvas = this.sceneEl.canvas;
    const camera = this.sceneEl.camera;
    if (!canvas || !camera || this.state.examMode) return null;

    const moved =
      !this._depthStack ||
      this._depthStack.pickerVersion !== this.picker.version ||
      Math.hypot(clientX - this._depthStack.clientX, clientY - this._depthStack.clientY) > 6;

    if (moved) {
      const rect = canvas.getBoundingClientRect();
      this.pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      this.pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      this.raycaster.setFromCamera(this.pointerNdc, camera);
      const hits = this.pickAllWithRay(this.raycaster, { maxHits: 24 });
      if (hits.length === 0) {
        this._depthStack = null;
        return null;
      }
      this._lastPickRay = {
        origin: this.raycaster.ray.origin.clone(),
        direction: this.raycaster.ray.direction.clone(),
      };
      this._depthStack = {
        clientX,
        clientY,
        pickerVersion: this.picker.version,
        hits,
        index: 0,
      };
    }

    const ds = this._depthStack;
    if (!ds || ds.hits.length === 0) return null;
    ds.index = (ds.index + delta + ds.hits.length) % ds.hits.length;
    const chosen = ds.hits[ds.index];
    if (ds.index > 0 && !this.state.ghostOthers) {
      this._depthPickGhosted = true;
      this.state.ghostOthers = true;
      this.state.isolatedId = null;
      this.applyVisibilityAndHighlights();
    } else if (ds.index === 0 && this._depthPickGhosted) {
      this._depthPickGhosted = false;
      this.state.ghostOthers = false;
      this.applyVisibilityAndHighlights();
    }
    this.selectStructure(chosen.structureId, { fromDepthStack: true });
    const info = {
      structureId: chosen.structureId,
      index: ds.index,
      total: ds.hits.length,
      clientX,
      clientY,
    };
    this.callbacks.onDepthPick?.(info);
    return info;
  }

  /**
   * VR/Inspector "Next Behind": advances to the next deeper structure along the last
   * pick ray (or camera -> selected structure centroid) without running per-frame pickAll.
   */
  selectNextBehind() {
    if (this.state.examMode) return null;
    const T = this.THREE;
    let origin = this._lastPickRay?.origin;
    let direction = this._lastPickRay?.direction;
    if ((!origin || !direction) && this.state.selectedId !== null) {
      const s = this.structuresById.get(this.state.selectedId);
      const camObj = this.sceneEl.camera || this.sceneEl.object3D;
      if (s && camObj) {
        origin = camObj.getWorldPosition(new T.Vector3());
        const target = new T.Vector3(...s.centroid).applyMatrix4(this.getStructureWorldMatrix(s.id));
        direction = target.sub(origin).normalize();
      }
    }
    if (!origin || !direction) return null;

    this.raycaster.set(origin, direction);
    const hits = this.pickAllWithRay(this.raycaster, { maxHits: 24 });
    if (hits.length <= 1) return null;

    const curIdx = hits.findIndex((h) => h.structureId === this.state.selectedId);
    const nextIdx = curIdx >= 0 ? (curIdx + 1) % hits.length : 1;
    const chosen = hits[nextIdx];
    if (nextIdx > 0 && !this.state.ghostOthers) {
      this._depthPickGhosted = true;
      this.state.ghostOthers = true;
      this.state.isolatedId = null;
      this.applyVisibilityAndHighlights();
    } else if (nextIdx === 0 && this._depthPickGhosted) {
      this._depthPickGhosted = false;
      this.state.ghostOthers = false;
      this.applyVisibilityAndHighlights();
    }
    this.selectStructure(chosen.structureId, { fromDepthStack: true });
    const info = { structureId: chosen.structureId, index: nextIdx, total: hits.length };
    this.callbacks.onDepthPick?.(info);
    return info;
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
    this.lastHit = hit;
    if (hit) {
      this._lastPickRay = {
        origin: this.raycaster.ray.origin.clone(),
        direction: this.raycaster.ray.direction.clone(),
      };
    }
    return hit ? hit.structureId : null;
  }
}

function screenDetail() {
  return globalThis.matchMedia?.("(pointer: coarse), (max-width: 900px)")?.matches ? 1 : 2;
}
