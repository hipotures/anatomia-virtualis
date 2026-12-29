// Three curved opaque canvas-backed spatial UI panels (`nav`, `ctrl`, `info`) for Meta Quest 3.
// Follows FlightShadow's verified Quest 3 cockpit rules:
// - 100% opaque materials (`transparent: false, depthTest: true, depthWrite: true`) for crisp AR/VR
//   legibility and true hardware depth occlusion of world-space labels behind nearer panels.
// - Roll-free observer-facing orientation helper.
// - On-panel A-Z VR search keyboard (LA/PL/EN) with zero desktop keyboard required.

import { registrationLabel } from "./api.js";
import { bodyPresetLabel } from "./i18n.js";
import {
  FRAME_BUDGET_72HZ_MS,
  QUALITY_PROFILES,
  VR_KEYBOARD_ROWS,
  computePanelArcLayout,
} from "./vr-logic.js";

const SANS = '"IBM Plex Sans", system-ui, sans-serif';
const MONO = '"IBM Plex Mono", ui-monospace, monospace';
const PANEL_RENDER_ORDER = 20;

export function computeObserverFacingLocalQuat(
  THREE,
  panelWorldPos,
  headWorldPos,
  parentWorldQuat,
  maxPitchRad = 0.56
) {
  const dx = headWorldPos.x - panelWorldPos.x;
  const dy = headWorldPos.y - panelWorldPos.y;
  const dz = headWorldPos.z - panelWorldPos.z;
  const horizDist = Math.hypot(dx, dz);

  const yaw = horizDist > 1e-4 ? Math.atan2(dx, dz) : 0;
  const rawPitch = horizDist > 1e-4 ? -Math.atan2(dy, horizDist) : 0;
  const pitch = Math.max(-maxPitchRad, Math.min(maxPitchRad, rawPitch));

  const worldQuat = new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, yaw, 0, "YXZ"));
  if (!parentWorldQuat) return worldQuat;
  return parentWorldQuat.clone().invert().multiply(worldQuat);
}

function drawText(ctx, str, x, y, opts = {}) {
  ctx.font = `${opts.weight || 500} ${opts.size || 22}px ${opts.font || SANS}`;
  ctx.fillStyle = opts.color || "#e2e8f0";
  ctx.textAlign = opts.align || "left";
  ctx.textBaseline = opts.base || "alphabetic";
  ctx.fillText(str, x, y);
}

function clipText(ctx, str, maxWidth) {
  let s = String(str ?? "");
  if (ctx.measureText(s).width <= maxWidth) return s;
  while (s.length > 2 && ctx.measureText(`${s}…`).width > maxWidth) {
    s = s.slice(0, -1);
  }
  return `${s}…`;
}

class SpatialPanel {
  constructor(THREE, name, wM, hM, pw, ph, title, paintFn) {
    this.name = name;
    this.wM = wM;
    this.hM = hM;
    this.pw = pw;
    this.ph = ph;
    this.title = title;
    this.paintFn = paintFn;
    this.widgets = [];
    this.dirty = true;
    this.isGrabbed = false;

    this.canvas = document.createElement("canvas");
    this.canvas.width = pw;
    this.canvas.height = ph;
    this.ctx = this.canvas.getContext("2d");

    this.tex = new THREE.CanvasTexture(this.canvas);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.tex.anisotropy = 4;

    const mat = new THREE.MeshBasicMaterial({
      map: this.tex,
      transparent: false,
      side: THREE.DoubleSide,
      toneMapped: false,
      depthTest: true,
      depthWrite: true,
    });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(wM, hM), mat);
    this.mesh.name = `vr-panel-${name}`;
    this.mesh.renderOrder = PANEL_RENDER_ORDER;
    this.mesh.userData.avPanel = this;
  }

  addButton(id, x, y, w, h, label, opts = {}) {
    this.widgets.push({
      id,
      type: "button",
      x,
      y,
      w,
      h,
      label,
      active: Boolean(opts.active),
      accent: opts.accent || null,
      onClick: opts.onClick,
    });
  }

  addSlider(id, x, y, w, h, value, onChange) {
    this.widgets.push({
      id,
      type: "slider",
      x,
      y,
      w,
      h,
      value,
      onChange,
    });
  }

  hitTestUv(uv) {
    const px = uv.x * this.pw;
    const py = (1 - uv.y) * this.ph;
    for (let i = this.widgets.length - 1; i >= 0; i--) {
      const w = this.widgets[i];
      if (px >= w.x && px <= w.x + w.w && py >= w.y && py <= w.y + w.h) {
        return { widget: w, px, py };
      }
    }
    return null;
  }

  redraw(hoverId) {
    this.dirty = false;
    this.widgets = [];
    const c = this.ctx;

    // 100% opaque Sharp Retro-Tech dark canvas backing
    c.fillStyle = "#070b13";
    c.fillRect(0, 0, this.pw, this.ph);
    c.strokeStyle = this.isGrabbed ? "#fbbf24" : "#3b587a";
    c.lineWidth = this.isGrabbed ? 6 : 4;
    c.strokeRect(2, 2, this.pw - 4, this.ph - 4);

    // Draggable header bar
    const dragId = `${this.name}:drag`;
    const dragHover = hoverId === dragId || this.isGrabbed;
    c.fillStyle = this.isGrabbed
      ? "#3d2e0b"
      : dragHover
        ? "#102840"
        : "#0f172a";
    c.fillRect(4, 4, this.pw - 8, 52);
    c.fillStyle = this.isGrabbed ? "#fbbf24" : "#38bdf8";
    c.fillRect(4, 4, this.pw - 8, 3);

    drawText(c, "⠿", 18, 39, { size: 22, weight: 700, color: dragHover ? "#fbbf24" : "#64748b" });
    drawText(c, this.title, 48, 38, { size: 21, weight: 700, color: "#f8fafc" });
    drawText(c, this.isGrabbed ? "MOVING" : "GRAB TO MOVE", this.pw - 18, 36, {
      size: 14,
      font: MONO,
      align: "right",
      color: this.isGrabbed ? "#fbbf24" : "#64748b",
    });

    this.widgets.push({
      id: dragId,
      type: "drag_handle",
      x: 4,
      y: 4,
      w: this.pw - 8,
      h: 52,
      panel: this,
    });

    this.paintFn(c, this, hoverId);

    // Draw registered buttons & sliders with The Mechanics crisp rectangular geometry
    for (const w of this.widgets) {
      if (w.type === "button") {
        const isHover = hoverId === w.id;
        c.fillStyle = w.active
          ? "#0c3554"
          : isHover
            ? "#17253a"
            : "#0d1422";
        c.fillRect(w.x, w.y, w.w, w.h);
        c.strokeStyle = w.active
          ? "#38bdf8"
          : isHover
            ? "#5eead4"
            : "#334155";
        c.lineWidth = w.active || isHover ? 2.5 : 1.5;
        c.strokeRect(w.x, w.y, w.w, w.h);

        if (w.accent) {
          c.fillStyle = w.accent;
          c.fillRect(w.x + 6, w.y + 8, 8, w.h - 16);
        }

        const tx = w.accent ? w.x + 22 : w.x + w.w / 2;
        const align = w.accent ? "left" : "center";
        const maxW = w.accent ? w.w - 30 : w.w - 12;
        c.font = `600 ${w.h < 42 ? 16 : 18}px ${SANS}`;
        drawText(c, clipText(c, w.label, maxW), tx, w.y + w.h / 2 + 6, {
          size: w.h < 42 ? 16 : 18,
          weight: 600,
          align,
          color: w.active ? "#f0f9ff" : "#e2e8f0",
        });
      } else if (w.type === "slider") {
        const isHover = hoverId === w.id;
        c.fillStyle = "#0f172a";
        c.fillRect(w.x, w.y + w.h / 2 - 8, w.w, 16);
        c.strokeStyle = isHover ? "#5eead4" : "#334155";
        c.lineWidth = 2;
        c.strokeRect(w.x, w.y + w.h / 2 - 8, w.w, 16);

        const fillW = Math.max(0, Math.min(w.w, w.w * w.value));
        c.fillStyle = "#38bdf8";
        c.fillRect(w.x, w.y + w.h / 2 - 8, fillW, 16);

        const knobX = w.x + fillW;
        c.fillStyle = isHover ? "#fbbf24" : "#f8fafc";
        c.fillRect(knobX - 7, w.y + 4, 14, w.h - 8);
      }
    }

    this.tex.needsUpdate = true;
  }
}

export class VrPanelRig {
  constructor(THREE, panelsParentObj, model) {
    this.THREE = THREE;
    this.parentObj = panelsParentObj;
    this.model = model; // live callbacks & reactive getters from app.js

    this.group = new THREE.Group();
    this.group.name = "vr-cockpit-panels";
    this.group.visible = false;
    this.parentObj.add(this.group);

    this.hoverWidgetId = null;
    this.panels = {
      nav: new SpatialPanel(THREE, "nav", 0.72, 0.86, 760, 900, "NAVIGATION & TA2 SEARCH", (c, p) =>
        this._paintNav(c, p)
      ),
      ctrl: new SpatialPanel(THREE, "ctrl", 0.74, 0.54, 780, 580, "DISSECTION & VR DECK", (c, p) =>
        this._paintCtrl(c, p)
      ),
      info: new SpatialPanel(THREE, "info", 0.72, 0.86, 760, 900, "TELEMETRY & INSPECTOR", (c, p) =>
        this._paintInfo(c, p)
      ),
    };

    for (const panel of Object.values(this.panels)) {
      this.group.add(panel.mesh);
    }

    // World-space selected-structure 3D callout card + leader line + anchor dot.
    // The card is placed cleanly outside the body envelope (never clipping into muscles/organs)
    // while keeping hardware depthTest so closer VR panels still occlude it naturally.
    this.labelCanvas = document.createElement("canvas");
    this.labelCanvas.width = 512;
    this.labelCanvas.height = 96;
    this.labelTex = new THREE.CanvasTexture(this.labelCanvas);
    this.labelTex.colorSpace = THREE.SRGBColorSpace;
    this.labelSprite = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.labelTex,
        transparent: false,
        depthTest: true,
        depthWrite: true,
        toneMapped: false,
      })
    );
    this.labelSprite.scale.set(0.36, 0.068, 1);
    this.labelSprite.visible = false;
    this.labelSprite.renderOrder = 15;
    this.parentObj.add(this.labelSprite);

    this._leaderPositions = new Float32Array(6);
    const leaderGeo = new THREE.BufferGeometry();
    leaderGeo.setAttribute(
      "position",
      new THREE.BufferAttribute(this._leaderPositions, 3).setUsage(THREE.DynamicDrawUsage)
    );
    this.labelLeaderLine = new THREE.Line(
      leaderGeo,
      new THREE.LineBasicMaterial({
        color: 0xf59e0b,
        transparent: true,
        opacity: 0.82,
        depthTest: false,
        depthWrite: false,
      })
    );
    this.labelLeaderLine.frustumCulled = false;
    this.labelLeaderLine.renderOrder = 14;
    this.labelLeaderLine.visible = false;
    this.parentObj.add(this.labelLeaderLine);

    this.labelAnchorDot = new THREE.Mesh(
      new THREE.SphereGeometry(0.008, 10, 10),
      new THREE.MeshBasicMaterial({
        color: 0xf59e0b,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
      })
    );
    this.labelAnchorDot.renderOrder = 15;
    this.labelAnchorDot.visible = false;
    this.parentObj.add(this.labelAnchorDot);

    this._tmpAnchor = new THREE.Vector3();
    this._labelAllowed = false;
    this._labelsEnabled = true;
    this._lastLabelKey = null;
    this._hasLabelTarget = false;
  }

  getMeshes() {
    return Object.values(this.panels).filter((p) => p.mesh.visible).map((p) => p.mesh);
  }

  _syncLabelVisibility() {
    const show = this._labelsEnabled && this._labelAllowed && this._hasLabelTarget;
    this.labelSprite.visible = show;
    this.labelLeaderLine.visible = show;
    this.labelAnchorDot.visible = show;
  }

  setVisible(visible) {
    this.group.visible = visible;
    this._syncLabelVisibility();
    if (visible) {
      this.markDirty();
    }
  }

  setLabelAllowed(allowed) {
    this._labelAllowed = Boolean(allowed);
    this._syncLabelVisibility();
  }

  setLabelsEnabled(enabled) {
    this._labelsEnabled = Boolean(enabled);
    this._syncLabelVisibility();
    this.markDirty("ctrl");
  }

  areLabelsEnabled() {
    return this._labelsEnabled;
  }

  markDirty(panelName = null) {
    if (panelName && this.panels[panelName]) {
      this.panels[panelName].dirty = true;
      return;
    }
    for (const p of Object.values(this.panels)) {
      p.dirty = true;
    }
  }

  setHoverWidget(widgetId) {
    if (widgetId === this.hoverWidgetId) return;
    this.hoverWidgetId = widgetId;
    this.markDirty();
  }

  recenter(headWorldPos, headYawRad) {
    const layout = computePanelArcLayout(
      [headWorldPos.x, headWorldPos.y, headWorldPos.z],
      headYawRad
    );
    for (const [key, cfg] of Object.entries(layout)) {
      const panel = this.panels[key];
      panel.mesh.position.set(cfg.pos[0], cfg.pos[1], cfg.pos[2]);
      panel.mesh.quaternion.setFromEuler(
        new this.THREE.Euler(cfg.pitch, cfg.yaw, 0, "YXZ")
      );
    }
    this.markDirty();
  }

  updateSelectionLabel(structure, worldMatrix, placement = null) {
    if (!structure || this.model.isExamMode?.()) {
      this._hasLabelTarget = false;
      this._lastLabelKey = null;
      this._syncLabelVisibility();
      return;
    }
    const name = this.model.formatName(structure);
    const key = `${structure.id}|${this.model.getLang()}|${name}`;
    if (key !== this._lastLabelKey) {
      this._lastLabelKey = key;
      const c = this.labelCanvas.getContext("2d");
      c.fillStyle = "#070b13";
      c.fillRect(0, 0, 512, 96);
      c.strokeStyle = "#f59e0b";
      c.lineWidth = 4;
      c.strokeRect(2, 2, 508, 92);

      c.font = `700 26px ${SANS}`;
      drawText(c, clipText(c, name, 480), 18, 42, { size: 26, weight: 700, color: "#fef3c7" });
      const sub = `${structure.name_la} · ${structure.ta2_code ? `TA2 ${structure.ta2_code}` : structure.system_id}`;
      c.font = `500 18px ${MONO}`;
      drawText(c, clipText(c, sub, 480), 18, 76, { size: 18, font: MONO, color: "#94a3b8" });
      this.labelTex.needsUpdate = true;
    }

    this._hasLabelTarget = true;
    const anchor = this._tmpAnchor
      .set(
        structure.centroid[0],
        0.5 * (structure.centroid[1] + structure.bbox_max[1]),
        structure.centroid[2]
      )
      .applyMatrix4(worldMatrix);

    // Place callout card outside the body envelope along viewer-relative lateral + forward axes
    // so it never clips inside muscles, bones, or head, connected by a thin amber leader line.
    const bodyCenter = placement?.bodyCenter || anchor;
    const headPos = placement?.headPos || null;
    const scale = Math.max(0.35, placement?.worldScale || 1.0);
    const exploded = Boolean(placement?.exploded);

    let toVx = 0;
    let toVz = 1;
    if (headPos) {
      const tx = headPos.x - bodyCenter.x;
      const tz = headPos.z - bodyCenter.z;
      const tLen = Math.hypot(tx, tz);
      if (tLen > 0.05) {
        toVx = tx / tLen;
        toVz = tz / tLen;
      }
    }
    const rightX = toVz;
    const rightZ = -toVx;
    const relX = anchor.x - bodyCenter.x;
    const relZ = anchor.z - bodyCenter.z;
    const lateral = relX * rightX + relZ * rightZ;
    const forward = relX * toVx + relZ * toVz;
    const sideSign = lateral >= -0.02 ? 1 : -1;

    let lx;
    let ly;
    let lz;
    if (!exploded) {
      const outLat = Math.max(Math.abs(lateral) + 0.14 * scale, 0.44 * scale) + 0.18;
      const outFwd = Math.max(forward, 0.14 * scale) + 0.16 * scale;
      lx = bodyCenter.x + rightX * (sideSign * outLat) + toVx * outFwd;
      ly = Math.max(0.24, anchor.y + 0.04 * scale);
      lz = bodyCenter.z + rightZ * (sideSign * outLat) + toVz * outFwd;
    } else {
      const outLat = 0.18 + 0.12 * scale;
      const outFwd = 0.18 * scale;
      lx = anchor.x + rightX * (sideSign * outLat) + toVx * outFwd;
      ly = Math.max(0.24, anchor.y + 0.08 * scale);
      lz = anchor.z + rightZ * (sideSign * outLat) + toVz * outFwd;
    }

    this.labelSprite.position.set(lx, ly, lz);
    this.labelAnchorDot.position.copy(anchor);

    const edgeOff = sideSign * 0.175;
    const p = this._leaderPositions;
    p[0] = anchor.x;
    p[1] = anchor.y;
    p[2] = anchor.z;
    p[3] = lx - rightX * edgeOff;
    p[4] = ly;
    p[5] = lz - rightZ * edgeOff;
    this.labelLeaderLine.geometry.attributes.position.needsUpdate = true;

    this._syncLabelVisibility();
  }

  redrawIfDirty() {
    if (!this.group.visible) return;
    for (const p of Object.values(this.panels)) {
      if (p.dirty) p.redraw(this.hoverWidgetId);
    }
  }

  _paintNav(c, p) {
    const m = this.model;
    // Language switcher row
    drawText(c, m.t("namesOnly"), 20, 92, { size: 15, font: MONO, color: "#94a3b8" });
    const langs = ["la", "pl", "en"];
    langs.forEach((lang, i) => {
      p.addButton(`nav:lang:${lang}`, 140 + i * 92, 68, 84, 34, lang.toUpperCase(), {
        active: m.getLang() === lang,
        onClick: () => m.setLang(lang),
      });
    });

    drawText(c, m.t("languageShort"), 428, 92, { size: 15, font: MONO, color: "#94a3b8" });
    ["en", "pl"].forEach((lang, i) => {
      p.addButton("nav:ui:" + lang, 562 + i * 92, 68, 84, 34, lang.toUpperCase(), {
        active: m.getUiLang() === lang,
        onClick: () => m.setUiLang(lang),
      });
    });

    // Search input display box
    c.fillStyle = "#0d1626";
    c.fillRect(20, 112, p.pw - 40, 48);
    c.strokeStyle = "#38bdf8";
    c.lineWidth = 2;
    c.strokeRect(20, 112, p.pw - 40, 48);
    const q = m.getSearchQuery();
    drawText(c, q ? q : "Type with A-Z keys below…", 34, 144, {
      size: 22,
      font: MONO,
      color: q ? "#f8fafc" : "#64748b",
    });

    // On-panel A-Z VR keyboard
    let y = 172;
    for (let r = 0; r < VR_KEYBOARD_ROWS.length; r++) {
      const row = VR_KEYBOARD_ROWS[r];
      const gap = 6;
      const totalW = p.pw - 40;
      const keyW = Math.floor((totalW - gap * (row.length - 1)) / row.length);
      let x = 20;
      for (const key of row) {
        p.addButton(`nav:key:${key}`, x, y, keyW, 42, key, {
          onClick: () => m.pressVrKey(key),
        });
        x += keyW + gap;
      }
      y += 48;
    }

    // Live Search Results (top 4)
    const results = m.getSearchResults();
    y += 8;
    drawText(c, `RESULTS (${results.length})`, 20, y, { size: 15, font: MONO, color: "#94a3b8" });
    y += 10;
    if (results.length === 0) {
      drawText(c, q ? "No matching TA2 structures." : "Search Latin, Polish, or English names.", 20, y + 26, {
        size: 17,
        color: "#64748b",
      });
      y += 176;
    } else {
      for (let i = 0; i < 4; i++) {
        const hit = results[i];
        if (hit) {
          const tag = hit.ta2_code ? ` [${hit.ta2_code}]` : "";
          p.addButton(`nav:res:${hit.id}`, 20, y, p.pw - 40, 38, `${m.formatName(hit)}${tag}`, {
            onClick: () => m.selectStructure(hit.id),
          });
        }
        y += 44;
      }
    }

    // Systems toggles (2 columns)
    drawText(c, "ANATOMICAL SYSTEMS", 20, y + 14, { size: 15, font: MONO, color: "#94a3b8" });
    y += 24;
    const systems = m.getSystems();
    const colW = Math.floor((p.pw - 52) / 2);
    systems.forEach((sys, i) => {
      const col = i % 2;
      const row = Math.floor(i / 2);
      const bx = 20 + col * (colW + 12);
      const by = y + row * 46;
      p.addButton(`nav:sys:${sys.id}`, bx, by, colW, 40, m.formatName(sys), {
        active: m.isSystemVisible(sys.id),
        accent: sys.default_color,
        onClick: () => m.toggleSystem(sys.id),
      });
    });

    const surface = m.getSurface?.();
    const cutaneous = m.hasCutaneousNerves?.();
    const lastRow = y + 3 * 46;
    const skinWidth = cutaneous ? 126 : colW;
    if (cutaneous && systems.length === 7) {
      p.addButton("nav:cutaneous", 32 + colW, lastRow, surface ? colW - skinWidth - 8 : colW, 40,
        m.t("lblCutaneous"), { active: !m.getSceneState().hideCutaneous, onClick: m.toggleCutaneous });
    }
    if (surface && systems.length === 7) {
      p.addButton("nav:surface", 32 + 2 * colW - skinWidth, lastRow, skinWidth, 40, "Skin view", {
        active: surface.requested,
        onClick: () => surface.set(!surface.requested),
      });
    }

    // Regional Presets strip at bottom
    const ry = p.ph - 62;
    const presets = [
      { id: "body", label: bodyPresetLabel(m.getLang()), preset: null },
      ...m.getRegions().slice(0, 5).map((r) => ({ id: r.id, label: m.formatName(r), preset: r })),
    ];
    const pwBtn = Math.floor((p.pw - 40 - 6 * (presets.length - 1)) / presets.length);
    presets.forEach((item, i) => {
      p.addButton(`nav:reg:${item.id}`, 20 + i * (pwBtn + 6), ry, pwBtn, 42, item.label, {
        onClick: () => m.focusRegion(item.preset),
      });
    });
  }

  _paintCtrl(c, p) {
    const m = this.model;
    const s = m.getSceneState();

    // Row 1: Dissection modes and light preset
    drawText(c, "DISSECTION MODE", 20, 86, { size: 15, font: MONO, color: "#94a3b8" });
    const modes = [
      ["assembled", "Assembled"],
      ["radial", "Radial Explode"],
      ["spread", "System Spread"],
    ];
    modes.forEach(([id, label], i) => {
      p.addButton(`ctrl:mode:${id}`, 20 + i * 186, 96, 178, 44, label, {
        active: s.mode === id,
        onClick: () => m.setDissectionMode(id),
      });
    });

    const bright = s.lighting === "bright";
    p.addButton("ctrl:lighting", 578, 96, 178, 44, bright ? "Light: All sides" : "Light: Realistic", {
      active: !bright,
      onClick: () => m.cycleLighting(),
    });

    // Row 2: Draggable Explode slider
    drawText(c, "EXPLOSION FACTOR", 20, 170, { size: 15, font: MONO, color: "#94a3b8" });
    drawText(c, `${Math.round(s.explodeFactor * 100)}%`, p.pw - 20, 170, {
      size: 18,
      font: MONO,
      align: "right",
      color: "#38bdf8",
    });
    p.addSlider("ctrl:explode", 20, 180, p.pw - 40, 42, s.explodeFactor, (val) =>
      m.setExplodeFactor(val)
    );

    // Row 3: Clip Plane (Off / Freehand / Freeze) + Visual Mode + Theatrum / MR
    drawText(c, "FREEHAND CLIP, VISUAL & ENVIRONMENT", 20, 250, {
      size: 15,
      font: MONO,
      color: "#94a3b8",
    });
    p.addButton("ctrl:clip:off", 20, 260, 74, 42, s.clipAxis === "split" ? "Rejoin" : "Off", {
      active: s.clipAxis === "off",
      onClick: () => m.setClipAxis("off"),
    });
    p.addButton("ctrl:clip:freehand", 100, 260, 118, 42, "Freehand", {
      active: s.clipAxis === "freehand",
      onClick: () => m.setClipAxis("freehand"),
    });
    p.addButton("ctrl:clip:freeze", 224, 260, 102, 42, s.clipFrozen ? "Unfreeze" : "Freeze", {
      active: s.clipAxis === "freehand" && s.clipFrozen,
      onClick: () => m.toggleFreezeClip(),
    });
    p.addButton("ctrl:vis", 332, 260, 128, 42, `Vis:${m.getVisualMode()}`, {
      active: m.getVisualMode() !== "normal",
      onClick: () => m.cycleVisualMode(),
    });
    const palLabel =
      s.palette === "atlas" ? "Pal:Atlas" : s.palette === "system" ? "Pal:Sys" : "Pal:Real";
    p.addButton("ctrl:pal", 464, 260, 108, 42, palLabel, {
      active: s.palette !== "system",
      onClick: () => m.cyclePaletteMode(),
    });
    const isMr = Boolean(s.passthroughActive);
    if (isMr) {
      const occlLabel = m.getEnvOcclusionLabel?.() || "Depth";
      const occlMode = m.getEnvOcclusionMode?.() || "depth";
      p.addButton("ctrl:env_occl", 576, 260, 96, 42, `Occl:${occlLabel}`, {
        active: occlMode !== "off",
        onClick: () => m.cycleEnvOcclusionMode?.(),
      });
    } else {
      const envLabel =
        s.environment === "lab" ? "Lab" : s.environment === "theatrum" ? "Hall" : "Studio";
      p.addButton("ctrl:theatrum", 576, 260, 96, 42, envLabel, {
        active: s.environment !== "studio",
        onClick: () => (m.cycleEnvironment ? m.cycleEnvironment() : m.toggleTheatrum()),
      });
    }
    p.addButton("ctrl:mr", 676, 260, 84, 42, isMr ? "VR" : "MR", {
      active: isMr,
      onClick: () => m.toggleXrPassthrough(),
    });

    // Row 4: Interactive Dissection Tools (Peel, Organ Grab, Undo, Pose, Return Organs)
    drawText(c, "DISSECTION TOOLS & POSE", 20, 326, { size: 15, font: MONO, color: "#94a3b8" });
    const detachedCount = m.getDetachedCount?.() || 0;
    const canUndo = Boolean(m.canUndo?.());
    p.addButton("ctrl:peel", 20, 336, 74, 40, "Peel", {
      active: Boolean(s.peelingMode),
      onClick: () => m.togglePeelingMode?.(),
    });
    const pmLabel =
      s.peelMode === "brush" ? "Brsh" : s.peelMode === "single" ? "1×" : "Win";
    p.addButton("ctrl:peel_mode", 98, 336, 56, 40, pmLabel, {
      active: Boolean(s.peelingMode),
      onClick: () => m.cyclePeelMode?.(),
    });
    p.addButton("ctrl:grab", 160, 336, 152, 40, "Organ Grab", {
      active: Boolean(s.organGrabMode),
      onClick: () => m.toggleOrganGrabMode?.(),
    });
    p.addButton("ctrl:redo", 382, 336, 56, 40, "↷", {onClick:()=>m.redo()});
    p.addButton("ctrl:undo", 320, 336, 56, 40, "↶", {
      active: canUndo,
      onClick: () => m.undo?.(),
    });
    const poseLabel =
      s.bodyPose === "supine" ? "Pose:Supine" : s.bodyPose === "prone" ? "Pose:Prone" : "Pose:Stand";
    p.addButton("ctrl:pose", 446, 336, 156, 40, poseLabel, {
      active: s.bodyPose !== "standing",
      onClick: () => m.cycleBodyPose?.(),
    });
    p.addButton("ctrl:return", 610, 336, 150, 40, detachedCount > 0 ? `Return (${detachedCount})` : "Return", {
      active: detachedCount > 0,
      onClick: () => m.returnAllOrgans?.(),
    });

    // Row 5: Quality Profile (Auto 72Hz / High / Balanced / Perf)
    drawText(c, "QUALITY PROFILE", 20, 402, { size: 15, font: MONO, color: "#94a3b8" });
    const profiles = Object.values(QUALITY_PROFILES);
    profiles.forEach((prof, i) => {
      p.addButton(`ctrl:q:${prof.id}`, 20 + i * 186, 412, 178, 40, prof.label, {
        active: m.getQualityProfile() === prof.id,
        onClick: () => m.setQualityProfile(prof.id),
      });
    });

    // Row 6: MR Floor Calibration, Room Mesh Wireframe & 1:1 Height Selector
    const labelsOn = this._labelsEnabled;
    const hPreset = s.heightPreset || "1.75";
    const hBtnLabel = hPreset === "raw" ? "H: Raw" : `H: ${hPreset}m`;
    if (isMr) {
      p.addButton("ctrl:floor_cal", 20, 464, 152, 42, "Touch Floor", {
        onClick: () => m.startFloorCalibration?.(),
      });
      p.addButton("ctrl:floor_down", 180, 464, 118, 42, "Floor -2cm", {
        onClick: () => m.trimFloor?.(-0.02),
      });
      p.addButton("ctrl:floor_up", 306, 464, 118, 42, "Floor +2cm", {
        onClick: () => m.trimFloor?.(0.02),
      });
      p.addButton("ctrl:mesh_wire", 432, 464, 140, 42, "Room Wire", {
        onClick: () => m.showRoomMeshWireframe?.(),
      });
      p.addButton("ctrl:height", 580, 464, 180, 42, hBtnLabel, {
        active: hPreset !== "raw",
        onClick: () => m.cycleHeightPreset?.(),
      });

      // Row 7 (MR): Labels / Place on Floor / Set Table / Reset Body / Exit MR
      p.addButton("ctrl:labels", 20, 518, 142, 44, labelsOn ? "Labels: ON" : "Labels: OFF", {
        active: labelsOn,
        onClick: () => m.toggleLabels?.(),
      });
      p.addButton("ctrl:floor", 170, 518, 142, 44, "Place Floor", {
        onClick: () => m.snapToFloor?.(),
      });
      p.addButton("ctrl:table", 320, 518, 142, 44, "Set Table", {
        onClick: () => m.setTable(),
      });
      p.addButton("ctrl:reset", 470, 518, 142, 44, "Reset Body", {
        onClick: () => m.resetAll(),
      });
      p.addButton("ctrl:exit", 620, 518, 140, 44, "Exit MR", {
        onClick: () => m.exitVr(),
      });
    } else {
      // Row 6 (VR): Labels / Height / Snap Floor / Recenter
      p.addButton("ctrl:labels", 20, 464, 178, 42, labelsOn ? "Labels: ON" : "Labels: OFF", {
        active: labelsOn,
        onClick: () => m.toggleLabels?.(),
      });
      p.addButton("ctrl:height", 206, 464, 178, 42, hBtnLabel, {
        active: hPreset !== "raw",
        onClick: () => m.cycleHeightPreset?.(),
      });
      p.addButton("ctrl:floor", 392, 464, 178, 42, "Place Floor", {
        onClick: () => m.snapToFloor?.(),
      });
      p.addButton("ctrl:recenter", 578, 464, 182, 42, "Recenter (A)", {
        onClick: () => m.recenterPanels(),
      });

      // Row 7 (VR): Reset Body / Exit VR
      p.addButton("ctrl:reset", 20, 518, 364, 44, "Reset Body", {
        onClick: () => m.resetAll(),
      });
      p.addButton("ctrl:exit", 396, 518, 364, 44, "Exit VR", {
        onClick: () => m.exitVr(),
      });
    }
  }

  _paintInfo(c, p) {
    const m = this.model;
    const tel = m.getTelemetry();
    const q = m.getQualityState();

    // Dynamic XR Frame Budget Bar (uses session refreshHz or explicit 72 Hz fallback)
    const targetHz = q.settings.targetRefreshHz || 72;
    const budgetMs = 1000 / targetHz;
    drawText(c, `${targetHz} HZ BUDGET (${budgetMs.toFixed(1)} MS · ${q.settings.refreshSource || "72hz"})`, 20, 90, {
      size: 14,
      font: MONO,
      color: "#94a3b8",
    });
    drawText(c, `${q.avgFrameMs.toFixed(1)} ms (${tel.fps} FPS)`, p.pw - 20, 90, {
      size: 18,
      font: MONO,
      align: "right",
      color: q.avgFrameMs <= budgetMs ? "#34d399" : "#fbbf24",
    });

    const barX = 20;
    const barY = 102;
    const barW = p.pw - 40;
    const barH = 26;
    c.fillStyle = "#0f172a";
    c.fillRect(barX, barY, barW, barH);
    const ratio = Math.min(1, q.avgFrameMs / 20.0);
    c.fillStyle =
      q.avgFrameMs <= budgetMs * 0.9 ? "#10b981" : q.avgFrameMs <= budgetMs * 1.05 ? "#f59e0b" : "#ef4444";
    c.fillRect(barX, barY, barW * ratio, barH);
    // Target budget marker line
    const targetX = barX + barW * (budgetMs / 20.0);
    c.fillStyle = "#f8fafc";
    c.fillRect(targetX - 1, barY - 4, 3, barH + 8);

    // Compact telemetry grid
    const fovText = tel.foveation !== null && tel.foveation !== undefined ? tel.foveation.toFixed(2) : "n/a";
    const stats = [
      `DC: ${tel.drawCalls}`,
      `TRIS: ${(tel.triangles / 1000).toFixed(0)}k`,
      `SCALE: ${m.getWorldScale().toFixed(2)}×`,
      `LOD: ${q.settings.lod.toUpperCase()}`,
      `FOV: ${fovText} · p95 ${(q.p95FrameMs || q.avgFrameMs).toFixed(1)}ms`,
      `MDRAW: ${tel.multiDrawSupported ? "ON" : "FALLBACK"}`,
    ];
    stats.forEach((txt, i) => {
      const col = i % 3;
      const row = Math.floor(i / 3);
      drawText(c, txt, 20 + col * 245, 158 + row * 24, {
        size: 16,
        font: MONO,
        color: "#cbd5e1",
      });
    });

    // Mandatory XR CAPABILITIES live runtime diagnostic readout
    const diag = m.getXrDiagnostics?.() || {
      handsText: "IDLE (0)",
      depthText: "OFF",
      roomMeshText: "UNSUPPORTED",
      refSpace: "local-floor",
      heightM: tel.standingHeightM || 1.75,
      floorTrimCm: 0,
    };
    c.fillStyle = "#0b1424";
    c.fillRect(20, 198, p.pw - 40, 62);
    c.strokeStyle = "#1e3a5f";
    c.lineWidth = 1.5;
    c.strokeRect(20, 198, p.pw - 40, 62);
    drawText(c, "XR CAPABILITIES", 30, 216, { size: 13, font: MONO, weight: 700, color: "#38bdf8" });
    drawText(
      c,
      `H: ${Number(diag.heightM || 1.75).toFixed(2)}m · Floor ${diag.floorTrimCm >= 0 ? "+" : ""}${diag.floorTrimCm}cm · ${diag.refSpace}`,
      p.pw - 30,
      216,
      { size: 13, font: MONO, align: "right", color: "#94a3b8" }
    );
    drawText(
      c,
      clipText(
        c,
        `Hands: ${diag.handsText} · Depth Occl: ${diag.depthText} · Room Mesh: ${diag.roomMeshText}`,
        p.pw - 60
      ),
      30,
      244,
      { size: 15, font: MONO, color: "#e2e8f0" }
    );

    // Keep diagnostic controls out of active quizzes.
    const quiz = m.getQuizSummary();
    const quizTab = m.getInfoTab() === "quiz" || quiz.active || quiz.finished;
    const debug = !quizTab && m.getInfoTab() === "debug";
    const watch = !quizTab && m.getInfoTab() === "watch" && !m.getSceneState().passthroughActive;
    p.addButton("info:tab:inspector", 20, 270, 140, 42, "Inspector", {
      active: !quizTab && !debug && !watch,
      onClick: () => m.setInfoTab("inspector"),
    });
    p.addButton("info:tab:quiz", 168, 270, 135, 42, "Pin Quiz", {
      active: quizTab,
      onClick: () => m.setInfoTab("quiz"),
    });
    if (!quiz.active && !quiz.finished) {
      p.addButton("info:tab:debug", 311, 270, 110, 42, "Debug", {
        active: debug,
        onClick: () => m.setInfoTab("debug"),
      });
      if (m.supportsWatch !== false && !m.getSceneState().passthroughActive) {
        p.addButton("info:tab:watch", 429, 270, 105, 42, "Demo", {
          active: watch, onClick: () => m.setInfoTab("watch"),
        });
      }
    }
    const sseCode = m.getSseCode();
    drawText(c, sseCode ? `SSE: ${sseCode}` : "SSE: OFF", p.pw - 20, 296, {
      size: 15,
      font: MONO,
      align: "right",
      color: sseCode ? "#34d399" : "#64748b",
    });

    if (watch) {
      const { mode, options, start, select, title, pause, message, previewLabel, preview,
        receipt, retryLabel, retry } = m.watchMenu();
      drawText(c, title, 20, 375, { size: 26, weight: 700 });
      p.addButton("info:watch:preview", 508, 337, 232, 54, previewLabel, { onClick: preview });
      drawText(c, m.t("settingsMenuLang"), 20, 446, { size: 20 });
      ["en", "pl"].forEach((lang, i) => {
        p.addButton("info:watch:ui:" + lang, 414 + i * 166, 408, 158, 54, i ? "Polski" : "English", {
          active: m.getUiLang() === lang, onClick: () => m.setUiLang(lang),
        });
      });
      options.forEach(({ value, label }, i) => {
        p.addButton("info:watch:" + value, 20 + i * 243, 486, 232, 60, label,
          { active: value === mode, onClick: () => select(value) });
      });
      for (const [i, id] of ["quick", "full"].entries()) {
        p.addButton("info:watch:" + id, 20 + i * 365, 570, 355, 68, i ? "▶ 4 min" : "▶ 90 s",
          { active: true, onClick: () => start(id) });
      }
      drawText(c, "A · " + pause + "       B · Stop", 20, 695, { size: 22, color: "#fbbf24" });
      drawText(c, message, 20, 750, { size: 18 });
      if (!retryLabel) p.addButton("info:watch:practice", 364, 656, 376, 54, m.t("practice"),
        { onClick: () => start("practice") });
      if (receipt) {
        receipt.split(" · ").forEach((line, i) => {
          c.font = "16px " + MONO;
          drawText(c, clipText(c, line, 714), 20, 786 + i * 27, { size: 16, font: MONO });
        });
      }
      if (retryLabel) p.addButton("info:watch:retry", 488, 656, 252, 50, retryLabel, { onClick: retry });
      return;
    }
    if (debug) {
      this._paintBenchmark(c, p);
      return;
    }
    if (quizTab) {
      this._paintQuizSection(c, p, quiz);
      return;
    }

    if (m.isExamMode?.()) {
      drawText(c, "EXAM MODE ACTIVE", 20, 344, { size: 18, font: MONO, color: "#f59e0b" });
      drawText(c, "Inspector details are hidden during quiz.", 20, 382, {
        size: 20,
        color: "#fde68a",
      });
      return;
    }

    // Selected Structure Inspector
    const detail = m.getSelectedDetail();
    const sState = m.getSceneState();
    drawText(c, "SELECTED STRUCTURE", 20, 336, { size: 15, font: MONO, color: "#94a3b8" });

    if (!detail) {
      drawText(c, "Point & pull Trigger on any organ", 20, 378, { size: 22, color: "#cbd5e1" });
      drawText(c, "or use A-Z search on the left panel.", 20, 410, { size: 20, color: "#64748b" });

      drawText(c, "TOUCH PLUS SHORTCUTS", 20, 488, { size: 15, font: MONO, color: "#38bdf8" });
      const help = [
        "L-Stick: Move    R-Stick: Orbit/Spin Body",
        "R-Trigger Swipe: Sword-Cut & Split 2 Halves",
        "R-Trig+A: Labels ON/OFF · R-Trig+B: Rejoin/Undo",
        "L-Grip: Body · R-Grip: Organ · 2-Grip: Scale",
        "A: Recenter · B: Expl/Spread/Body · X: Vis · Y: UI",
      ];
      help.forEach((line, i) => {
        drawText(c, line, 20, 522 + i * 32, { size: 17, font: MONO, color: "#94a3b8" });
      });
      return;
    }

    const s = detail.structure;
    c.font = `700 28px ${SANS}`;
    drawText(c, clipText(c, m.formatName(s), p.pw - 40), 20, 374, {
      size: 28,
      weight: 700,
      color: "#fef3c7",
    });
    drawText(c, `LA: ${clipText(c, s.name_la, p.pw - 90)}`, 20, 412, { size: 20, color: "#e2e8f0" });
    drawText(c, `PL: ${clipText(c, s.name_pl, p.pw - 90)}`, 20, 442, { size: 20, color: "#cbd5e1" });
    drawText(c, `EN: ${clipText(c, s.name_en, p.pw - 90)}`, 20, 472, { size: 20, color: "#cbd5e1" });

    const sideWarning = (s.laterality === "left" && s.bbox_max[0] < 0) ||
      (s.laterality === "right" && s.bbox_min[0] > 0);
    const metaLine = `${s.ta2_code ? `TA2 ${s.ta2_code}` : "No TA2"} · ${s.system_id} · ${s.region_id} · ${s.laterality}` +
      (sideWarning ? " · CHECK SOURCE SIDE" : "");
    drawText(c, clipText(c, metaLine, p.pw - 40), 20, 506, {
      size: 16,
      font: MONO,
      color: "#38bdf8",
    });

    // Actions row
    const btnW = 172;
    p.addButton("info:isolate", 20, 526, btnW, 48, "Isolate", {
      active: sState.isolatedId === s.id,
      onClick: () => m.isolateSelected(),
    });
    p.addButton("info:hide", 202, 526, btnW, 48, "Hide", {
      onClick: () => m.hideSelected(),
    });
    p.addButton("info:ghost", 384, 526, btnW, 48, "Ghost Others", {
      active: sState.ghostOthers,
      onClick: () => m.toggleGhostOthers(),
    });
    const inDrill = sState.drilldownRootId !== null;
    p.addButton("info:focus", 566, 526, btnW, 48, inDrill ? "Exit Drill" : "Drill-down", {
      active: inDrill,
      onClick: () => m.toggleDrilldown(),
    });

    // Group & depth-stack row
    const grp = m.getGroupCounts?.(s.id) || { branchCount: 0, branchTotal: 0, regionLayerCount: 0 };
    const layerIdx = s.dissection_layer ?? s.layer_depth ?? 3;
    const gBtnW = 232;
    p.addButton(
      "info:hide_branch",
      20,
      582,
      gBtnW,
      44,
      grp.branchTotal > 1 ? `Branch (${grp.branchCount})` : "Hide Group",
      {
        onClick: () => m.hideGroupSelected?.(),
      }
    );
    p.addButton("info:hide_layer", 262, 582, gBtnW, 44, `Region L${layerIdx} (${grp.regionLayerCount})`, {
      onClick: () => m.hideRegionLayerSelected?.(),
    });
    p.addButton("info:next_behind", 504, 582, gBtnW, 44, "Next Behind", {
      onClick: () => m.selectNextBehind?.(),
    });

    // Provenance & License block
    if (detail.study?.nerves?.length) {
      p.addButton("info:nerves", 384, 635, 354, 42, "Trace nerves", {
        active: m.studyOverlay?.mode === "nerves",
        onClick: () => m.toggleStudy("nerves"),
      });
    }
    if (detail.study?.landmarks?.length) {
      const n = m.studyOverlay?.landmark ?? -1;
      p.addButton("info:previous-mark", 20, 635, 150, 42, "Previous", { onClick: () => m.nextLandmark(-1) });
      p.addButton("info:next-mark", 180, 635, 385, 42,
        `Landmark ${n + 1}/${detail.study.landmarks.length} ›`, { onClick: () => m.nextLandmark(1) });
      p.addButton("info:clear-mark", 575, 635, 160, 42, "Clear", { onClick: () => m.nextLandmark(-n - 1) });
    } else if (detail.study?.attachments?.length) {
      p.addButton("info:attachments", 20, 635, 354, 42, "Attachments", {
        active: m.studyOverlay?.mode === "attachments",
        onClick: () => m.toggleStudy("attachments"),
      });
    } else {
      drawText(c, "PROVENANCE & ATTRIBUTION", 20, 668, { size: 15, font: MONO, color: "#94a3b8" });
    }
    const fitLabel = registrationLabel(s);
    const license = "License: " + s.license_tag + (fitLabel ? " · " + m.t(fitLabel) : "");
    drawText(c, license, 20, 700, { size: 18, font: MONO, color: "#e2e8f0" });
    drawText(c, clipText(c, detail.attribution?.title || s.attribution_id, p.pw - 40), 20, 730, {
      size: 17,
      color: "#cbd5e1",
    });
    drawText(c, `ID: ${clipText(c, s.za_name, p.pw - 180)}`, 20, 760, {
      size: 15,
      font: MONO,
      color: "#64748b",
    });
  }

  _paintBenchmark(c, p) {
    const m = this.model, test = m.getBenchmark();
    const mr = m.getSceneState().passthroughActive;
    const mono = { size: 16, font: MONO, color: "#94a3b8" };
    const accent = { ...mono, weight: 700, color: "#38bdf8" };
    drawText(c, `${mr ? "MR" : "VR"} TEST · Hold pinch 1 s to stop`, 20, 354, accent);
    const time = Math.floor(test.seconds / 60) + ":" + String(test.seconds % 60).padStart(2, "0");
    const length = `${test.count} stages / ~${time} + loading`;
    drawText(c, length, 740, 354, { ...mono, align: "right" });
    if (test.running) {
      const countdown = test.phase === "countdown";
      const title = countdown ? "Face forward" : `${test.index + 1} / ${test.count}   ${test.label}`;
      drawText(c, title, 20, 404, { size: 26, weight: 700 });
      drawText(c, test.phase === "settle" ? "Preparing" : `${test.remaining} s`, 740, 404,
        { size: 20, align: "right", color: "#fbbf24" });
      c.fillStyle = "#1e293b";
      c.fillRect(20, 424, 720, 10);
      c.fillStyle = "#38bdf8";
      c.fillRect(20, 424, 720 * test.results.length / test.count, 10);
      drawText(c, "Stay still. Press B or either trigger to stop.", 20, 477, { size: 20 });
      p.addButton("info:test:stop", 20, 502, 720, 60, "Stop test", {
        accent: "#fbbf24", onClick: () => m.stopBenchmark(),
      });
    } else {
      drawText(c, "Stay seated or standing. Look straight ahead after Start.", 20, 400, { size: 20 });
      drawText(c, "The atlas moves. Your view stays head-tracked.", 20, 434, { size: 20 });
      drawText(c, mr ? "Depth / Off / Hands / Mesh  ·  Same cut and pose"
                     : "Studio / Lab / Theatrum  ·  Same head close-up", 20, 473, mono);
      p.addButton("info:test:start", 20, 502, 720, 60, `Start ${mr ? "MR" : "VR"} test`, {
        active: true, onClick: () => m.startBenchmark(),
      });
    }
    if (test.logError) {
      drawText(c, "Telemetry upload failed. Check the server log.", 20, 601,
        { size: 19, color: "#fbbf24" });
    } else {
      drawText(c, test.running ? "RECORDING" : test.message || "AUTOMATIC TELEMETRY", 20, 601, accent);
    }
    if (test.run) drawText(c, test.run, 740, 601, { ...mono, align: "right" });
    if (!test.results.length) {
      ["Full rotation, head and chest close-ups", "Ghost, X-Ray, peeling, radial explode and spread",
       "Freehand cut, split body and quality profiles", "Stop at any time to restore your scene."]
        .forEach((line, i) => drawText(c, line, 20, 652 + 40 * i, { size: 19, color: "#cbd5e1" }));
      return;
    }
    drawText(c, test.running ? "LAST STAGES" : "SLOWEST STAGES", 20, 647, mono);
    drawText(c, "FPS      P95 MS", 740, 647, { ...mono, align: "right" });
    const rows = test.running ? test.results.slice(-5) : [...test.results].sort((a, b) => a.fps - b.fps).slice(0, 5);
    rows.forEach((row, i) => {
      const y = 686 + i * 40;
      drawText(c, row.label, 20, y, { size: 20 });
      drawText(c, row.fps.toFixed(1), 620, y, { ...accent, align: "right" });
      drawText(c, row.p95.toFixed(1), 740, y, { ...mono, align: "right" });
    });
  }

  _paintQuizSection(c, p, quiz) {
    const m = this.model;
    if (!quiz.active && !quiz.finished) {
      drawText(c, "3D PIN QUIZ (EGZAMIN SZPILKOWY)", 20, 344, { size: 17, font: MONO, color: "#38bdf8" });
      drawText(c, "Choose a 5-question mode to start in VR:", 20, 382, { size: 20, color: "#cbd5e1" });
      p.addButton("quiz:exam",20,552,350,48,m.examSelected() ? "Exam · No hints" : "Practice · Hints",{onClick:()=>m.toggleExam()});
      p.addButton("quiz:start:identify", 20, 408, 350, 56, "Identify the Pin (5Q)", {
        onClick: () => m.startQuiz("identify_pin", ""),
      });
      p.addButton("quiz:start:find", 390, 408, 350, 56, "Find Structure 3D (5Q)", {
        onClick: () => m.startQuiz("find_structure", ""),
      });
      p.addButton("quiz:start:skel", 20, 482, 350, 50, "Skeletal Pin Quiz", {
        onClick: () => m.startQuiz("identify_pin", "skeletal"),
      });
      p.addButton("quiz:start:musc", 390, 482, 350, 50, "Muscular Pin Quiz", {
        onClick: () => m.startQuiz("identify_pin", "muscular"),
      });
      return;
    }

    if (quiz.finished) {
      drawText(c, "QUIZ COMPLETE", 20, 354, { size: 22, font: MONO, color: "#34d399" });
      drawText(c, `Final Score: ${quiz.score} / ${quiz.total}`, 20, 406, {
        size: 34,
        weight: 700,
        color: "#f8fafc",
      });
      p.addButton("quiz:again", 20, 452, 240, 52, "Play Again", {
        active: true,
        onClick: () => m.startQuiz(quiz.mode || "identify_pin", ""),
      });
      p.addButton("quiz:done", 276, 452, 220, 52, "Close Quiz", {
        onClick: () => m.stopQuiz(),
      });
      return;
    }

    const q = quiz.question;
    drawText(
      c,
      `${quiz.mode === "identify_pin" ? "IDENTIFY THE PIN" : "FIND IN 3D"}  (${quiz.index + 1}/${quiz.total})`,
      20,
      340,
      { size: 17, font: MONO, color: "#f59e0b" }
    );
    drawText(c, `SCORE: ${quiz.score}`, p.pw - 20, 340, {
      size: 18,
      font: MONO,
      align: "right",
      color: "#34d399",
    });

    if (quiz.lastOutcome) {
      const ok = quiz.lastOutcome.correct;
      drawText(c, ok ? "PREVIOUS: CORRECT" : `PREVIOUS: MISSED (${quiz.lastOutcome.expectedNameEn})`, 20, 374, {
        size: 16,
        font: MONO,
        color: ok ? "#34d399" : "#f87171",
      });
    }

    if (quiz.mode === "identify_pin") {
      let y = 398;
      for (let i = 0; i < q.choices.length; i++) {
        const ch = q.choices[i];
        p.addButton(`quiz:ch:${ch.structure_id}`, 20, y, p.pw - 40, 56, `${i + 1}. ${m.formatName(ch)}`, {
          onClick: () => m.submitQuizChoice(ch.structure_id, quiz.index),
        });
        y += 66;
      }
      p.addButton("quiz:stop", 20, y + 12, 200, 46, "End Quiz", {
        onClick: () => m.stopQuiz(),
      });
    } else {
      c.font = `700 28px ${SANS}`;
      drawText(c, clipText(c, m.formatName(q), p.pw - 40), 20, 424, {
        size: 28,
        weight: 700,
        color: "#fef3c7",
      });
      drawText(c, "Laser-pick the matching 3D structure with Trigger.", 20, 464, {
        size: 18,
        color: "#94a3b8",
      });
      for (let i = 0; i < quiz.hintLevel; i++) {
        drawText(c, `Hint ${i + 1}: ${q.hints[i]}`, 20, 510 + i * 32, {
          size: 18,
          font: MONO,
          color: "#38bdf8",
        });
      }
      if (!quiz.exam) p.addButton("quiz:hint", 20, 626, 240, 52, `Hint (${quiz.hintLevel}/3)`, {
        active: true,
        onClick: () => m.triggerQuizHint(),
      });
      p.addButton("quiz:stop", 280, 626, 220, 52, "End Quiz", {
        onClick: () => m.stopQuiz(),
      });
    }
  }
}
