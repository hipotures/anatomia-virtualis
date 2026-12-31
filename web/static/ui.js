// Desktop UI controller built on The Mechanics design grammar.
// Keeps UI/menu language (`uiLang`) cleanly separated from anatomical nomenclature (`lang`).

import { registrationLabel, sourceSideConflict } from "./api.js";
import { DISSECTION_LAYERS } from "./dissection.js";
import { bodyPresetLabel, tUi } from "./i18n.js";

export class AtlasUI {
  constructor(handlers) {
    this.handlers = handlers;
    this.lang = "en"; // anatomical nomenclature: "la" | "pl" | "en"
    this.uiLang = "en"; // interface menu language: "en" | "pl"
    this.examMode = false;
    this._maxLayer = 6;
    this._searchTimer = null;
    this._lastBuild = null;
    this._lastSseStatus = "disconnected";
    this._lastSseCode = "";

    this.els = {
      controlPanel: document.getElementById("control-panel"),
      envModeButtons: document.querySelectorAll("[data-env-mode]"),
      btnTogglePanel: document.getElementById("btn-toggle-panel"),
      subtitle: document.getElementById("dataset-subtitle"),
      loadingStatus: document.getElementById("loading-status"),
      telDc: document.getElementById("tel-dc"),
      telTris: document.getElementById("tel-tris"),
      telFps: document.getElementById("tel-fps"),
      telScale: document.getElementById("tel-scale"),
      langButtons: document.querySelectorAll("[data-lang]"),
      searchInput: document.getElementById("search-input"),
      searchClear: document.getElementById("btn-search-clear"),
      searchResults: document.getElementById("search-results"),
      modeButtons: document.querySelectorAll("[data-mode]"),
      explodeSlider: document.getElementById("explode-slider"),
      explodeValue: document.getElementById("explode-value"),
      spreadLayoutRow: document.getElementById("spread-layout-row"),
      spreadLayoutButtons: document.querySelectorAll("[data-spread-layout]"),
      btnCarouselPrev: document.getElementById("btn-carousel-prev"),
      btnCarouselNext: document.getElementById("btn-carousel-next"),
      layerSlider: document.getElementById("layer-slider"),
      layerLabel: document.getElementById("layer-label"),
      togglePeel: document.getElementById("toggle-peel"),
      peelModeButtons: document.querySelectorAll("[data-peel-mode]"),
      btnUndo: document.getElementById("btn-undo"),
      btnRedo: document.getElementById("btn-redo"),
      btnReturnAll: document.getElementById("btn-return-all"),
      poseButtons: document.querySelectorAll("[data-pose]"),
      lodButtons: document.querySelectorAll("[data-lod]"),
      paletteButtons: document.querySelectorAll("[data-palette]"),
      toggleCutaneous: document.getElementById("toggle-cutaneous"),
      toggleFascia: document.getElementById("toggle-fascia"),
      systemsList: document.getElementById("systems-list"),
      regionsList: document.getElementById("regions-list"),
      clipButtons: document.querySelectorAll("[data-clip]"),
      clipSlider: document.getElementById("clip-slider"),
      clipValue: document.getElementById("clip-value"),
      toggleClipFlip: document.getElementById("toggle-clip-flip"),
      inspector: document.getElementById("inspector-panel"),
      inspectorBody: document.getElementById("inspector-body"),
      debugBackend: document.getElementById("debug-backend"),
      debugShards: document.getElementById("debug-shards"),
      quizHud: document.getElementById("quiz-hud"),
      btnQuizIdentify: document.getElementById("btn-quiz-identify"),
      btnQuizFind: document.getElementById("btn-quiz-find"),
      quizSystemSelect: document.getElementById("quiz-system-select"),
      sseStatus: document.getElementById("sse-status"),
      sseCodeInput: document.getElementById("sse-code-input"),
      btnSseConnect: document.getElementById("btn-sse-connect"),
      btnSsePushPin: document.getElementById("btn-sse-push-pin"),
      btnSseSyncExplode: document.getElementById("btn-sse-sync-explode"),
      btnSseClear: document.getElementById("btn-sse-clear"),
      btnSettings: document.getElementById("btn-settings"),
      settingsBackdrop: document.getElementById("settings-backdrop"),
      btnSettingsClose: document.getElementById("btn-settings-close"),
      uiLangButtons: document.querySelectorAll("[data-ui-lang]"),
      prefAnatButtons: document.querySelectorAll("[data-pref-anat]"),
      prefEnvButtons: document.querySelectorAll("[data-pref-env]"),
      prefLodButtons: document.querySelectorAll("[data-pref-lod]"),
      prefHeightButtons: document.querySelectorAll("[data-pref-height]"),
      btnPrefsReset: document.getElementById("btn-prefs-reset"),
      hoverPill: document.getElementById("hover-pill"),
    };

    this._systemRows = new Map();
    this._debugShardRows = new Map();
    this._bindEvents();
  }

  t(key) {
    return tUi(this.uiLang, key);
  }

  _emitState(kind, payload = {}) {
    document.dispatchEvent(new CustomEvent("av:state-updated", { detail: { kind, ...payload } }));
  }

  _bindEvents() {
    for (const btn of this.els.envModeButtons) {
      btn.addEventListener("click", () => {
        const mode = btn.dataset.envMode;
        if (mode === "mr") {
          this.handlers.onEnterMr?.();
        } else {
          this.handlers.onSelectEnvironment?.(mode);
        }
      });
    }

    this.els.btnTogglePanel?.addEventListener("click", () => {
      const collapsed = this.els.controlPanel.classList.toggle("is-collapsed");
      this.els.btnTogglePanel.textContent = collapsed ? this.t("btnShow") : this.t("btnHide");
    });

    for (const btn of this.els.langButtons) {
      btn.addEventListener("click", () => {
        this.setAnatLang(btn.dataset.lang);
        this.handlers.onLanguageChange?.(this.lang);
      });
    }

    // Settings gear modal bindings
    this.els.btnSettings?.addEventListener("click", () => {
      if (this.els.settingsBackdrop) this.els.settingsBackdrop.hidden = false;
    });
    this.els.btnSettingsClose?.addEventListener("click", () => {
      if (this.els.settingsBackdrop) this.els.settingsBackdrop.hidden = true;
    });
    this.els.settingsBackdrop?.addEventListener("click", (e) => {
      if (e.target === this.els.settingsBackdrop) {
        this.els.settingsBackdrop.hidden = true;
      }
    });

    for (const btn of this.els.uiLangButtons) {
      btn.addEventListener("click", () => this.chooseUiLang(btn.dataset.uiLang));
    }
    for (const btn of this.els.prefAnatButtons) {
      btn.addEventListener("click", () => {
        this.setAnatLang(btn.dataset.prefAnat);
        this.handlers.onLanguageChange?.(this.lang);
      });
    }
    for (const btn of this.els.prefEnvButtons) {
      btn.addEventListener("click", () => {
        this.handlers.onSelectEnvironment?.(btn.dataset.prefEnv);
      });
    }
    for (const btn of this.els.prefLodButtons) {
      btn.addEventListener("click", () => {
        this.setLodState(btn.dataset.prefLod);
        this.handlers.onLodChange?.(btn.dataset.prefLod);
      });
    }
    for (const btn of this.els.prefHeightButtons) {
      btn.addEventListener("click", () => {
        this.setHeightPresetState(btn.dataset.prefHeight);
        this.handlers.onHeightPresetChange?.(btn.dataset.prefHeight);
      });
    }
    for (const btn of this.els.paletteButtons) {
      btn.addEventListener("click", () => {
        this.setPaletteState(btn.dataset.palette);
        this.handlers.onPaletteChange?.(btn.dataset.palette);
      });
    }
    this.els.toggleCutaneous?.addEventListener("change", () => {
      this.handlers.onToggleCutaneous?.(this.els.toggleCutaneous.checked);
    });
    this.els.toggleFascia?.addEventListener("change", () => {
      this.handlers.onToggleFascia?.(this.els.toggleFascia.checked);
    });
    this.els.btnPrefsReset?.addEventListener("click", () => {
      this.handlers.onResetPrefs?.();
    });

    for (const btn of this.els.spreadLayoutButtons) {
      btn.addEventListener("click", () => {
        const layout = btn.dataset.spreadLayout;
        this.handlers.onSpreadLayoutChange?.(layout);
      });
    }
    this.els.btnCarouselPrev?.addEventListener("click", () => {
      this.handlers.onCarouselStep?.(-1);
    });
    this.els.btnCarouselNext?.addEventListener("click", () => {
      this.handlers.onCarouselStep?.(1);
    });
    this.els.layerSlider?.addEventListener("input", () => {
      const val = Number(this.els.layerSlider.value);
      this.setLayerState(val);
      this.handlers.onLayerChange?.(val);
    });
    this.els.togglePeel?.addEventListener("change", () => {
      this.handlers.onPeelingToggle?.(this.els.togglePeel.checked);
    });
    for (const btn of this.els.peelModeButtons) {
      btn.addEventListener("click", () => {
        const mode = btn.dataset.peelMode;
        this.setPeelModeState(mode);
        this.handlers.onPeelModeChange?.(mode);
      });
    }
    this.els.btnUndo?.addEventListener("click", () => {
      this.handlers.onUndo?.();
    });
    this.els.btnRedo?.addEventListener("click", () => {
      this.handlers.onRedo?.();
    });
    this.els.btnReturnAll?.addEventListener("click", () => {
      this.handlers.onReturnAllOrgans?.();
    });
    for (const btn of this.els.poseButtons) {
      btn.addEventListener("click", () => {
        const pose = btn.dataset.pose;
        this.setPoseState(pose);
        this.handlers.onBodyPoseChange?.(pose);
      });
    }

    // Global desktop shortcuts:
    // L: cycle LA/PL/EN · P: toggle Peel · H: Hide selected · I: Isolate selected
    // Ctrl/Cmd+Z: Undo · Ctrl/Cmd+Y or Ctrl/Cmd+Shift+Z: Redo · Escape: close Settings
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.els.settingsBackdrop && !this.els.settingsBackdrop.hidden) {
        this.els.settingsBackdrop.hidden = true;
        return;
      }
      if (e.target && ["INPUT", "SELECT", "TEXTAREA"].includes(e.target.tagName)) return;

      const mod = e.ctrlKey || e.metaKey;
      if (this.examMode) return;
      if (mod && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === "z" && !e.shiftKey) {
          e.preventDefault();
          this.handlers.onUndo?.();
          return;
        }
        if (k === "y" || (k === "z" && e.shiftKey)) {
          e.preventDefault();
          this.handlers.onRedo?.();
          return;
        }
      }
      if (mod || e.altKey) return;

      const k = e.key.toLowerCase();
      if (k === "l") {
        this.handlers.onCycleAnatLang?.();
      } else if (k === "p") {
        if (e.shiftKey) this.handlers.onHideGroup?.();
        else this.handlers.onPeelingToggle?.();
      } else if (k === "h") {
        if (e.shiftKey) this.handlers.onHideGroup?.();
        else this.handlers.onHide?.();
      } else if (k === "i") {
        this.handlers.onIsolate?.();
      }
    });

    this.els.searchInput?.addEventListener("input", () => {
      clearTimeout(this._searchTimer);
      const q = this.els.searchInput.value.trim();
      if (q.length === 0) {
        this.renderSearchResults([]);
        return;
      }
      this._searchTimer = setTimeout(() => {
        this.handlers.onSearch?.(q);
      }, 90);
    });

    this.els.searchClear?.addEventListener("click", () => {
      this.els.searchInput.value = "";
      this.renderSearchResults([]);
      this.els.searchInput.focus();
    });

    for (const btn of this.els.modeButtons) {
      btn.addEventListener("click", () => {
        const mode = btn.dataset.mode;
        this._setGroupActive(this.els.modeButtons, (b) => b === btn);
        this.handlers.onDissectionModeClick?.(mode);
      });
    }

    this.els.explodeSlider?.addEventListener("input", () => {
      const pct = Number(this.els.explodeSlider.value);
      this.els.explodeValue.textContent = `${pct}%`;
      let activeMode = "assembled";
      for (const b of this.els.modeButtons) {
        if (this._isOptionActive(b)) activeMode = b.dataset.mode;
      }
      if (pct > 0 && activeMode === "assembled") {
        activeMode = "radial";
        this._setGroupActive(this.els.modeButtons, (b) => b.dataset.mode === "radial");
      }
      this.handlers.onDissectionChange?.(activeMode, pct / 100);
    });

    for (const btn of this.els.lodButtons) {
      btn.addEventListener("click", () => {
        const lod = btn.dataset.lod;
        this.setLodState(lod);
        this.handlers.onLodChange?.(lod);
      });
    }

    let activeClip = "off";
    let clipFlip = false;
    this.syncClip = state=>{
      activeClip=state.clipAxis;
      clipFlip=state.clipFlip;
      this.els.toggleClipFlip.checked=clipFlip;
      this.els.clipSlider.value=state.clipPos*100;
      this.els.clipValue.textContent=Math.round(state.clipPos*100)+"%";
      this._setGroupActive(this.els.clipButtons,b=>b.dataset.clip===activeClip);
      this._emitState("clip", { clipAxis: activeClip, clipPos: state.clipPos, clipFlip });
    };
    const emitClip = () => {
      const pos = Number(this.els.clipSlider.value) / 100;
      this.els.clipValue.textContent = `${Math.round(pos * 100)}%`;
      this._emitState("clip", { clipAxis: activeClip, clipPos: pos, clipFlip });
      this.handlers.onClipChange?.(activeClip, pos, clipFlip);
    };

    for (const btn of this.els.clipButtons) {
      btn.addEventListener("click", () => {
        activeClip = btn.dataset.clip;
        this._setGroupActive(this.els.clipButtons, (b) => b === btn);
        emitClip();
      });
    }
    this.els.clipSlider?.addEventListener("input", emitClip);
    this.els.toggleClipFlip?.addEventListener("change", () => {
      clipFlip = Boolean(this.els.toggleClipFlip.checked);
      emitClip();
    });

    this.els.btnQuizIdentify?.addEventListener("click", () => {
      this.handlers.onStartQuiz?.("identify_pin", this.els.quizSystemSelect?.value || "");
    });
    this.els.btnQuizFind?.addEventListener("click", () => {
      this.handlers.onStartQuiz?.("find_structure", this.els.quizSystemSelect?.value || "");
    });
    this.els.btnSseConnect?.addEventListener("click", () => {
      const code = this.els.sseCodeInput?.value.trim() || "MED1";
      if (this.els.sseCodeInput && !this.els.sseCodeInput.value.trim()) {
        this.els.sseCodeInput.value = code;
      }
      this.handlers.onSseToggle?.(code);
    });
    this.els.btnSsePushPin?.addEventListener("click", () => this.handlers.onSsePushPin?.());
    this.els.btnSseSyncExplode?.addEventListener("click", () => this.handlers.onSseSyncExplode?.());
    this.els.btnSseClear?.addEventListener("click", () => this.handlers.onSseClearPin?.());
  }

  formatName(record) {
    if (!record) return "";
    if (this.lang === "la") return record.name_la || record.name_en;
    if (this.lang === "pl") return record.name_pl || record.name_la || record.name_en;
    return record.name_en || record.name_la;
  }

  _isOptionActive(el) {
    if (el.classList.contains("tm-segmented__option")) {
      return el.getAttribute("aria-pressed") === "true";
    }
    return el.classList.contains("tm-btn--primary");
  }

  _setGroupActive(list, predicate) {
    for (const b of list) {
      const active = Boolean(predicate(b));
      if (b.classList.contains("tm-segmented__option")) {
        b.setAttribute("aria-pressed", String(active));
      } else {
        b.classList.toggle("tm-btn--primary", active);
      }
    }
  }

  setAnatLang(lang) {
    this.lang = lang;
    this._setGroupActive(this.els.langButtons, (b) => b.dataset.lang === lang);
    this._setGroupActive(this.els.prefAnatButtons, (b) => b.dataset.prefAnat === lang);
  }

  setUiLang(uiLang) {
    this.uiLang = uiLang === "pl" ? "pl" : "en";
    document.documentElement.lang = this.uiLang;
    this._setGroupActive(this.els.uiLangButtons, (b) => b.dataset.uiLang === this.uiLang);
    this.applyUiTranslations();
    this._emitState("uiLang", { uiLang: this.uiLang });
  }

  chooseUiLang(lang) {
    this.setUiLang(lang);
    this.handlers.onUiLangChange?.(this.uiLang);
  }

  setLodState(lod) {
    this._setGroupActive(this.els.lodButtons, (b) => b.dataset.lod === lod);
    this._setGroupActive(this.els.prefLodButtons, (b) => b.dataset.prefLod === lod);
  }

  setHeightPresetState(preset) {
    const val = String(preset || "1.75");
    this._setGroupActive(this.els.prefHeightButtons, (b) => b.dataset.prefHeight === val);
  }

  setPaletteState(palette) {
    for (const b of this.els.paletteButtons) {
      const active = b.dataset.palette === palette;
      if (b.classList.contains("tm-segmented__option")) {
        b.setAttribute("aria-pressed", String(active));
      } else {
        b.classList.toggle("tm-btn--primary", active);
      }
    }
  }

  setFasciaState(show) {
    this._showFascia = Boolean(show);
    if (this.els.toggleFascia) {
      this.els.toggleFascia.checked = this._showFascia;
    }
  }

  setSpreadLayoutState(mode, layout) {
    const isSpread = mode === "spread";
    if (this.els.spreadLayoutRow) {
      this.els.spreadLayoutRow.hidden = !isSpread;
    }
    this._setGroupActive(this.els.spreadLayoutButtons, (b) => b.dataset.spreadLayout === layout);
    const showCarouselSteps = isSpread && layout === "carousel";
    if (this.els.btnCarouselPrev) this.els.btnCarouselPrev.hidden = !showCarouselSteps;
    if (this.els.btnCarouselNext) this.els.btnCarouselNext.hidden = !showCarouselSteps;
  }

  setLayerState(layerIdx) {
    const clamped = Math.max(0, Math.min(6, Math.round(Number(layerIdx) || 0)));
    this._maxLayer = clamped;
    if (this.els.layerSlider) {
      this.els.layerSlider.value = String(clamped);
    }
    if (this.els.layerLabel) {
      const def = DISSECTION_LAYERS[clamped] || DISSECTION_LAYERS[6];
      const name = this.uiLang === "pl" ? def.pl : def.en;
      const text = `${clamped}/6 · ${name}`;
      this.els.layerLabel.textContent = text;
      this.els.layerLabel.title = text;
    }
    this._emitState("layer", { maxLayer: clamped });
  }

  setPeelingState(enabled) {
    const on = Boolean(enabled);
    if (this.els.togglePeel) {
      this.els.togglePeel.checked = on;
    }
    this._emitState("peel", { peelingMode: on });
  }

  setPeelModeState(mode) {
    this._setGroupActive(this.els.peelModeButtons, (b) => b.dataset.peelMode === mode);
    this._emitState("peelMode", { peelMode: mode });
  }

  showDepthPickPill(structure, index, total, pointerPos) {
    if (!this.els.hoverPill || !structure || this.examMode) return;
    const primary = this.formatName(structure);
    const ta2 = structure.ta2_code ? ` [TA2 ${structure.ta2_code}]` : "";
    this.els.hoverPill.textContent = `${index + 1}/${total} · ${primary}${ta2}`;
    if (pointerPos) {
      this.els.hoverPill.style.left = `${Math.min(window.innerWidth - 260, pointerPos.x + 14)}px`;
      this.els.hoverPill.style.top = `${Math.min(window.innerHeight - 40, pointerPos.y + 14)}px`;
    }
    this.els.hoverPill.hidden = false;
  }

  setPoseState(pose) {
    this._setGroupActive(this.els.poseButtons, (b) => b.dataset.pose === pose);
  }

  setHistoryState(summary, detachedCount = 0) {
    if (this.els.btnUndo) {
      this.els.btnUndo.disabled = !summary?.canUndo;
      this.els.btnUndo.title = summary?.lastLabel ? `Undo: ${summary.lastLabel}` : "Undo (Ctrl+Z)";
    }
    if (this.els.btnRedo) {
      this.els.btnRedo.disabled = !summary?.canRedo;
    }
    if (this.els.btnReturnAll) {
      this.els.btnReturnAll.hidden = detachedCount <= 0;
    }
    this._emitState("history", { canUndo: Boolean(summary?.canUndo), detachedCount });
  }

  setExamMode(enabled) {
    this.examMode = Boolean(enabled);
    this.els.searchInput.disabled = this.examMode;
    this.els.toggleCutaneous.disabled = this.examMode;
    if (enabled) this.renderSearchResults([]);
    document.body.classList.toggle("av-quizzing",this.examMode);
    if (this.examMode && this.els.hoverPill) {
      this.els.hoverPill.hidden = true;
    }
  }

  syncSystemCheckboxes(systemVisibleMap) {
    for (const [sysId, { cb }] of this._systemRows.entries()) {
      cb.checked = Boolean(systemVisibleMap.get(sysId));
    }
  }

  applyUiTranslations() {
    for (const el of document.querySelectorAll("[data-i18n]")) {
      const key = el.getAttribute("data-i18n");
      if (key) el.textContent = this.t(key);
    }
    if (this.els.searchInput) {
      this.els.searchInput.placeholder = this.t("searchPlaceholder");
    }
    if (this.els.sseCodeInput) {
      this.els.sseCodeInput.placeholder = this.t("ssePlaceholder");
    }
    if (this.els.btnTogglePanel) {
      const collapsed = this.els.controlPanel?.classList.contains("is-collapsed");
      this.els.btnTogglePanel.textContent = collapsed ? this.t("btnShow") : this.t("btnHide");
    }
    if (this.els.quizSystemSelect?.options?.[0]) {
      this.els.quizSystemSelect.options[0].textContent = this.t("quizAllSystems");
    }
    if (this._lastBuild) {
      this.setBuildHeader(this._lastBuild);
    }
    this.setLayerState(this._maxLayer);
    this.setSseStatus(this._lastSseStatus, this._lastSseCode);
  }

  setBuildHeader(build) {
    this._lastBuild = build;
    const profile = build.provenance?.license_profile?.toUpperCase() || "UNKNOWN";
    this.els.subtitle.textContent = `${build.provenance?.dataset_name || "Atlas"} · ${profile} · ${build.structure_count.toLocaleString()} ${this.t("partsUnit")}`;
  }

  setDissectionReadout(mode, factor) {
    const pct = Math.round(Math.max(0, Math.min(1, factor)) * 100);
    if (this.els.explodeSlider) this.els.explodeSlider.value = String(pct);
    if (this.els.explodeValue) this.els.explodeValue.textContent = `${pct}%`;
    if (mode) {
      for (const b of this.els.modeButtons) {
        const active = b.dataset.mode === mode;
        if (b.classList.contains("tm-segmented__option")) {
          b.setAttribute("aria-pressed", String(active));
        } else {
          b.classList.toggle("tm-btn--primary", active);
        }
      }
    }
    this._emitState("dissection", { mode, factor });
  }

  setEnvironmentState(env) {
    this._setGroupActive(this.els.envModeButtons, (b) => b.dataset.envMode === env);
    this._setGroupActive(this.els.prefEnvButtons, (b) => b.dataset.prefEnv === env);
  }

  setLoadingStatus(text) {
    if (!this.els.loadingStatus) return;
    this.els.loadingStatus.textContent = text;
    this.els.loadingStatus.hidden = !text;
    this._emitState("loading", { text: text || "" });
  }

  updateTelemetry(tel) {
    this.els.telDc.textContent = String(tel.drawCalls);
    this.els.telTris.textContent =
      tel.triangles >= 1000 ? `${(tel.triangles / 1000).toFixed(0)}k` : String(tel.triangles);
    this.els.telFps.textContent = `${tel.fps}`;
    this.els.telScale.textContent = `${tel.scaleFactor.toFixed(1)}×`;
    this.els.telDc.title = tel.multiDrawSupported
      ? "WEBGL_multi_draw active"
      : "WEBGL_multi_draw unavailable (fallback draw calls)";

    if (this.els.debugBackend) {
      const md = tel.multiDrawSupported ? "WEBGL_multi_draw ON" : "FALLBACK (no multi_draw)";
      const buf = tel.bufferWidth ? `${tel.bufferWidth}×${tel.bufferHeight} @ ${tel.pixelRatio}×` : `${tel.pixelRatio}×`;
      const cadence = tel.p95FrameMs ? `p50 ${tel.p50FrameMs} / p95 ${tel.p95FrameMs} / p99 ${tel.p99FrameMs} ms` : `${tel.frameMs} ms`;
      const fov = tel.foveation !== null && tel.foveation !== undefined ? String(tel.foveation) : "n/a";
      const pick = tel.pickMsP95 ? `<div class="av-debug-shard-row"><span>pick p95</span><span>${tel.pickMsP95.toFixed(2)} ms</span></div>` : "";
      const gpu = tel.gpuRenderer ? `<div class="av-debug-shard-row"><span>gpu</span><span>${escapeHtml(tel.gpuRenderer)}</span></div>` : "";
      this.els.debugBackend.innerHTML =
        `<div class="av-debug-shard-row"><span>renderer</span><span>${escapeHtml(tel.backend || "WebGL2")}</span></div>` +
        `<div class="av-debug-shard-row"><span>batching</span><span style="color:${tel.multiDrawSupported ? "#34d399" : "#fbbf24"}">${md}</span></div>` +
        `<div class="av-debug-shard-row"><span>buffer</span><span>${escapeHtml(buf)}</span></div>` +
        `<div class="av-debug-shard-row"><span>cadence</span><span>${escapeHtml(cadence)}</span></div>` +
        `<div class="av-debug-shard-row"><span>foveation</span><span>${escapeHtml(fov)} · long:${tel.longFrameCount || 0}</span></div>` +
        '<div class="av-debug-shard-row">Batch buffers '+((tel.geometryBytes||0)/1048576).toFixed(1)+' MiB · textures '+(tel.textureCount||0)+'</div>' +
        pick +
        gpu;
    }
  }

  renderSystems(systems, countsBySystem) {
    this.els.systemsList.innerHTML = "";
    this._systemRows.clear();
    if (this.els.debugShards) this.els.debugShards.innerHTML = "";
    this._debugShardRows.clear();

    for (const sys of systems) {
      const label = document.createElement("label");
      label.className = "av-sys-row";

      const left = document.createElement("span");
      left.className = "av-sys-left";

      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = true;
      cb.addEventListener("change", () => {
        this.handlers.onSystemToggle?.(sys.id, cb.checked);
      });

      const swatch = document.createElement("span");
      swatch.className = "av-swatch";
      swatch.style.background = sys.default_color || "#ccc";

      const nameEl = document.createElement("span");
      nameEl.className = "av-sys-name";
      nameEl.textContent = this.formatName(sys);

      left.append(cb, swatch, nameEl);

      const meta = document.createElement("span");
      meta.className = "av-sys-meta av-mono";
      meta.textContent = String(countsBySystem.get(sys.id) ?? 0);

      label.append(left, meta);
      this.els.systemsList.appendChild(label);
      this._systemRows.set(sys.id, { sys, cb, nameEl, meta });

      if (this.els.debugShards) {
        const dRow = document.createElement("div");
        dRow.className = "av-debug-shard-row";
        const dName = document.createElement("span");
        dName.textContent = sys.id;
        const dVal = document.createElement("span");
        dVal.textContent = `${countsBySystem.get(sys.id) ?? 0} · pending`;
        dRow.append(dName, dVal);
        this.els.debugShards.appendChild(dRow);
        this._debugShardRows.set(sys.id, dVal);
      }
    }

    if (this.els.quizSystemSelect) {
      const prev = this.els.quizSystemSelect.value;
      this.els.quizSystemSelect.innerHTML = `<option value="">${escapeHtml(this.t("quizAllSystems"))}</option>`;
      for (const sys of systems) {
        const opt = document.createElement("option");
        opt.value = sys.id;
        opt.textContent = this.formatName(sys);
        this.els.quizSystemSelect.appendChild(opt);
      }
      this.els.quizSystemSelect.value = prev;
    }
  }

  setSseStatus(status, code) {
    this._lastSseStatus = status;
    this._lastSseCode = code;
    if (this.els.sseStatus) {
      this.els.sseStatus.textContent = status === "connected" ? `LIVE:${code}` : status;
    }
    if (this.els.btnSseConnect) {
      this.els.btnSseConnect.textContent =
        status === "connected" ? this.t("sseLeave") : this.t("sseJoin");
      this.els.btnSseConnect.classList.toggle("tm-btn--primary", status === "connected");
    }
  }

  renderQuizHud(summary) {
    document.dispatchEvent(new CustomEvent("av:quiz-updated", { detail: { summary } }));
    const hud = this.els.quizHud;
    if (!hud) return;
    if (!summary || (!summary.active && !summary.finished)) {
      hud.hidden = true;
      hud.innerHTML = "";
      return;
    }
    hud.hidden = false;

    const feedback = summary.lastOutcome
      ? `<div class="av-subtitle av-mono" style="color:${summary.lastOutcome.correct ? "#34d399" : "#f87171"}">
           ${escapeHtml(this.t("quizLast"))}: ${summary.lastOutcome.correct ? escapeHtml(this.t("quizCorrect")) : `${escapeHtml(this.t("quizMissed"))} (${escapeHtml(this.formatName({ name_en: summary.lastOutcome.expectedNameEn, name_la: summary.lastOutcome.expectedNameLa, name_pl: summary.lastOutcome.expectedNamePl }))})`}
         </div>`
      : "";

    if (summary.finished) {
      hud.innerHTML = `
        <div class="av-section">
          <div class="av-label-row">
            <span class="av-label">${escapeHtml(this.t("quizDoneTitle"))}</span>
            <span class="av-mono">${summary.score} / ${summary.total}</span>
          </div>
          ${feedback}
          <div class="av-btn-row">
            <button type="button" class="tm-btn tm-btn--sm tm-btn--primary" id="btn-quiz-close">${escapeHtml(this.t("quizDoneBtn"))}</button>
          </div>
        </div>
      `;
      hud.querySelector("#btn-quiz-close")?.addEventListener("click", () => this.handlers.onStopQuiz?.());
      return;
    }

    const q = summary.question;
    if (summary.mode === "identify_pin") {
      hud.innerHTML = `
        <div class="av-section">
          <div class="av-label-row">
            <span class="av-label">${escapeHtml(this.t("quizIdentifyHead"))} (${summary.index + 1}/${summary.total})</span>
            <span class="av-mono">${escapeHtml(this.t("quizScore"))}: ${summary.score}</span>
          </div>
          ${feedback}
          <div class="av-stack" style="padding:0;gap:5px" id="quiz-choices"></div>
          <div class="av-btn-row">
            <button type="button" class="tm-btn tm-btn--sm" id="btn-quiz-stop">${escapeHtml(this.t("quizEnd"))}</button>
          </div>
        </div>
      `;
      const list = hud.querySelector("#quiz-choices");
      for (const ch of q.choices) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "tm-btn tm-btn--sm";
        b.style.textAlign = "left";
        b.textContent = this.formatName(ch);
        b.addEventListener("click", () => this.handlers.onQuizChoice?.(ch.structure_id, summary.index));
        list.appendChild(b);
      }
    } else {
      const hintText =
        summary.hintLevel > 0 ? q.hints.slice(0, summary.hintLevel).join(" · ") : this.t("quizClickPrompt");
      hud.innerHTML = `
        <div class="av-section">
          <div class="av-label-row">
            <span class="av-label">${escapeHtml(this.t("quizFindHead"))} (${summary.index + 1}/${summary.total})</span>
            <span class="av-mono">${escapeHtml(this.t("quizScore"))}: ${summary.score}</span>
          </div>
          <h2 class="av-inspector-title">${escapeHtml(this.formatName(q))}</h2>
          <div class="av-subtitle av-mono">${escapeHtml(hintText)}</div>
          ${feedback}
          <div class="av-btn-row">
            <button type="button" class="tm-btn tm-btn--sm tm-btn--primary" id="btn-quiz-hint">${escapeHtml(this.t("quizHint"))} (${summary.hintLevel}/3)</button>
            <button type="button" class="tm-btn tm-btn--sm" id="btn-quiz-stop">${escapeHtml(this.t("quizEnd"))}</button>
          </div>
        </div>
      `;
      if (summary.exam) hud.querySelector("#btn-quiz-hint")?.remove();
      hud.querySelector("#btn-quiz-hint")?.addEventListener("click", () => this.handlers.onQuizHint?.());
    }
    hud.querySelector("#btn-quiz-stop")?.addEventListener("click", () => this.handlers.onStopQuiz?.());
  }

  refreshSystemLabels() {
    for (const { sys, nameEl } of this._systemRows.values()) {
      nameEl.textContent = this.formatName(sys);
    }
    if (this.els.quizSystemSelect) {
      for (const opt of this.els.quizSystemSelect.options) {
        if (!opt.value) {
          opt.textContent = this.t("quizAllSystems");
        } else {
          const row = this._systemRows.get(opt.value);
          if (row) opt.textContent = this.formatName(row.sys);
        }
      }
    }
  }

  setSystemLoadState(systemId, count, statusText) {
    const row = this._systemRows.get(systemId);
    if (row) {
      // Keep the left anatomical systems list clean (structure count only; show error/loading transiently).
      const isTransient = statusText === "loading…" || statusText === "ERR";
      row.meta.textContent = isTransient ? statusText : String(count);
    }
    const dbg = this._debugShardRows.get(systemId);
    if (dbg) {
      dbg.textContent = `${count} · ${statusText}`;
    }
  }

  setAllSystemCheckboxes(checked) {
    for (const { cb } of this._systemRows.values()) {
      cb.checked = checked;
    }
  }

  renderRegions(regions) {
    this.els.regionsList.innerHTML = "";
    const addBtn = (label, preset) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "tm-btn tm-btn--sm";
      btn.textContent = label;
      btn.addEventListener("click", () => this.handlers.onRegionSelect?.(preset));
      this.els.regionsList.appendChild(btn);
    };
    addBtn(bodyPresetLabel(this.lang), null);
    for (const r of regions) {
      addBtn(this.formatName(r), r);
    }
  }

  renderSearchResults(results, structuresById) {
    if (this.examMode) results = [];
    const box = this.els.searchResults;
    box.innerHTML = "";
    box.hidden = results.length === 0;
    for (const hit of results) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "av-search-item";

      const title = document.createElement("span");
      title.textContent = (hit.identity_conflict ? "⚠ " : "") + this.formatName(hit);
      // Only annotate hits that still match the active manifest after an update.
      const part = structuresById?.get(hit.id);
      if (!hit.identity_conflict && part && part.za_name === hit.za_name && ["left", "right"].includes(part.laterality)) {
        const side = this.t(part.laterality === "left" ? "searchLeft" : "searchRight");
        title.textContent += sourceSideConflict(part)
          ? ` · ⚠ ${this.t("searchCheckSide")} (${side})`
          : ` · ${side}`;
      }

      const sub = document.createElement("span");
      sub.className = "av-search-item__sub av-mono";
      const code = hit.ta2_code ? `TA2:${hit.ta2_code}` : "unmapped";
      sub.textContent = `${hit.name_la} · ${hit.system_id} · ${code}`;

      btn.append(title, sub);
      btn.addEventListener("click", () => {
        this.handlers.onSelectResult?.(hit.id);
        box.hidden = true;
        document.dispatchEvent(new CustomEvent("av:search-selected", { detail: { id: hit.id } }));
      });
      box.appendChild(btn);
    }
  }

  renderHover(record, pointerPos) {
    const pill = this.els.hoverPill;
    if (this.examMode || !record || !pointerPos) {
      pill.hidden = true;
      return;
    }
    const code = record.ta2_code ? ` [TA2 ${record.ta2_code}]` : "";
    pill.textContent = `${this.formatName(record)}${code}`;
    pill.style.left = `${Math.min(window.innerWidth - 260, pointerPos.x + 14)}px`;
    pill.style.top = `${Math.max(12, pointerPos.y - 12)}px`;
    pill.hidden = false;
  }

  renderInspector(detail, sceneState, { isDetached = false, branchCount = 0, branchTotal = 0, regionLayerCount = 0 } = {}) {
    const body = this.els.inspectorBody;
    if (this.examMode) {
      body.innerHTML = `
        <div class="av-exam-lock">${escapeHtml(this.t("examHiddenNotice"))}</div>
      `;
      return;
    }
    if (!detail) {
      body.innerHTML = `
        <p class="av-subtitle">${escapeHtml(this.t("inspectorEmpty"))}</p>
        <div class="av-subtitle av-mono">${escapeHtml(this.t("controlsHint"))}</div>
        <div class="av-btn-row">
          <button type="button" class="tm-btn tm-btn--sm" id="btn-reset-empty">${escapeHtml(this.t("btnResetView"))}</button>
        </div>
        <div class="av-disclaimer">
          ${escapeHtml(this.t("disclaimerFull"))}
        </div>
      `;
      body.querySelector("#btn-reset-empty")?.addEventListener("click", () => {
        this.handlers.onResetAll?.();
      });
      document.dispatchEvent(
        new CustomEvent("av:inspector-updated", {
          detail: { hasDetail: false, structureId: null, examMode: this.examMode },
        })
      );
      return;
    }

    const s = detail.structure;
    const primary = this.formatName(s);
    const ta2Tag = s.ta2_code ? `TA2 ${s.ta2_code}` : "No TA2 ID";
    const isolated = sceneState.isolatedId === s.id;
    const ghosted = sceneState.ghostOthers;
    const inDrill = sceneState.drilldownRootId !== null;
    const locked = Boolean(sceneState.lockedIds?.has(s.id));
    const inLocalExplode =
      sceneState.mode === "local_explode" && sceneState.localExplode?.anchorId === s.id;

    body.innerHTML = `
      <div class="av-section">
        <h2 class="av-inspector-title">${escapeHtml(primary)}</h2>
        <div class="av-inspector-names">
          ${s.identity_conflict ? `<span data-identity-conflict>⚠ ${escapeHtml(this.t("identityConflict"))}</span>`
            : `<span><strong>LA:</strong> ${escapeHtml(s.name_la)}</span>`}
          <span><strong>PL:</strong> ${escapeHtml(s.name_pl)}</span>
          <span><strong>EN:</strong> ${escapeHtml(s.name_en)}</span>
        </div>
        <div class="av-tags av-mono">
          ${registrationLabel(s) ? `<span class="av-tag" data-registration>${escapeHtml(this.t(registrationLabel(s)))}</span>` : ""}
          <span class="av-tag">${escapeHtml(ta2Tag)}</span>
          <span class="av-tag">${escapeHtml(s.system_id)}</span>
          <span class="av-tag">${escapeHtml(s.region_id)}</span>
          <span class="av-tag">${escapeHtml(s.laterality)}</span>
        </div>
      </div>

      <div class="av-section">
        <span class="av-label">${escapeHtml(this.t("lblVisibilityFocus"))}</span>
        <div class="av-btn-row">
          <button type="button" class="tm-btn tm-btn--sm ${isolated ? "tm-btn--primary" : ""}" id="btn-isolate">${escapeHtml(this.t("btnIsolate"))}</button>
          <button type="button" class="tm-btn tm-btn--sm" id="btn-hide">${escapeHtml(this.t("btnHidePart"))}</button>
          ${branchTotal > 1 ? `<button type="button" class="tm-btn tm-btn--sm" id="btn-hide-branch" ${branchCount <= 0 ? "disabled" : ""}>${escapeHtml(this.t("btnHideBranch"))} (${branchCount})</button>` : ""}
          <button type="button" class="tm-btn tm-btn--sm" id="btn-hide-layer" ${regionLayerCount <= 0 ? "disabled" : ""}>${escapeHtml(this.t("btnHideRegionLayer"))}${s.dissection_layer ?? s.layer_depth ?? 3} (${regionLayerCount})</button>
          <button type="button" class="tm-btn tm-btn--sm" id="btn-next-behind">${escapeHtml(this.t("btnNextBehind"))}</button>
          <button type="button" class="tm-btn tm-btn--sm ${ghosted ? "tm-btn--primary" : ""}" id="btn-ghost">${escapeHtml(this.t("btnGhost"))}</button>
          <button type="button" class="tm-btn tm-btn--sm ${isDetached ? "tm-btn--primary" : ""}" id="btn-pull-return">${escapeHtml(isDetached ? this.t("btnReturn") : this.t("btnPullOut"))}</button>
          <button type="button" class="tm-btn tm-btn--sm ${inLocalExplode ? "tm-btn--primary" : ""}" id="btn-local-explode">${escapeHtml(this.t("btnLocalExplode"))}</button>
          <button type="button" class="tm-btn tm-btn--sm ${locked ? "tm-btn--primary" : ""}" id="btn-lock">${escapeHtml(locked ? this.t("btnUnlock") : this.t("btnLock"))}</button>
          <button type="button" class="tm-btn tm-btn--sm ${inDrill ? "tm-btn--primary" : ""}" id="btn-drilldown">${escapeHtml(inDrill ? this.t("btnExitDrill") : this.t("btnDrilldown"))}</button>
          <button type="button" class="tm-btn tm-btn--sm" id="btn-focus">${escapeHtml(this.t("btnFocus"))}</button>
          <button type="button" class="tm-btn tm-btn--sm" id="btn-reset">${escapeHtml(this.t("btnReset"))}</button>
        </div>
      </div>

      <div class="av-section" id="inspector-hierarchy"></div>

      <div class="av-section">
        <span class="av-label">${escapeHtml(this.t("lblProvenance"))}</span>
        <div class="av-subtitle av-mono">
          ${escapeHtml(s.license_tag)} · ${escapeHtml(detail.attribution?.title || s.attribution_id)}
        </div>
        <div class="av-subtitle av-mono">ID: ${escapeHtml(s.za_name)}</div>
        ${s.identity_conflict ? `<div class="av-subtitle av-mono">
          ${escapeHtml(this.t("rawSourceLabel"))} · ${escapeHtml(s.identity_conflict.label)}
          · ${escapeHtml(s.identity_conflict.ontology_id)} · ${escapeHtml(s.identity_conflict.source_organ)}
        </div>` : ""}
      </div>

      <div class="av-disclaimer">
        ${escapeHtml(this.t("disclaimerShort"))}
      </div>
    `;

    body.querySelector("#btn-isolate")?.addEventListener("click", () => this.handlers.onIsolate?.());
    body.querySelector("#btn-hide")?.addEventListener("click", () => this.handlers.onHide?.());
    body.querySelector("#btn-hide-branch")?.addEventListener("click", () => this.handlers.onHideBranch?.());
    body.querySelector("#btn-hide-layer")?.addEventListener("click", () => this.handlers.onHideRegionLayer?.());
    body.querySelector("#btn-next-behind")?.addEventListener("click", () => this.handlers.onNextBehind?.());
    body.querySelector("#btn-ghost")?.addEventListener("click", () => this.handlers.onGhostOthers?.());
    body.querySelector("#btn-pull-return")?.addEventListener("click", () => {
      if (isDetached) this.handlers.onReturnOrgan?.(s.id);
      else this.handlers.onPullOutOrgan?.(s.id);
    });
    body.querySelector("#btn-local-explode")?.addEventListener("click", () => {
      this.handlers.onLocalExplode?.(s.id);
    });
    body.querySelector("#btn-lock")?.addEventListener("click", () => {
      this.handlers.onToggleLock?.();
    });
    body.querySelector("#btn-drilldown")?.addEventListener("click", () => this.handlers.onDrilldown?.());
    body.querySelector("#btn-focus")?.addEventListener("click", () => this.handlers.onFocus?.(s.id));
    body.querySelector("#btn-reset")?.addEventListener("click", () => this.handlers.onResetAll?.());

    const hierEl = body.querySelector("#inspector-hierarchy");
    if (detail.ancestors.length === 0 && detail.children.length === 0) {
      hierEl.remove();
    } else {
      const label = document.createElement("span");
      label.className = "av-label";
      label.textContent = this.t("lblHierarchy");
      hierEl.appendChild(label);

      const crumbs = document.createElement("div");
      crumbs.className = "av-breadcrumbs";
      for (const anc of detail.ancestors) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "av-crumb";
        b.textContent = `↑ ${this.formatName(anc)}`;
        b.addEventListener("click", () => this.handlers.onSelectResult?.(anc.id));
        crumbs.appendChild(b);
      }
      for (const ch of detail.children.slice(0, 12)) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "av-crumb";
        b.textContent = `↳ ${this.formatName(ch)}`;
        b.addEventListener("click", () => this.handlers.onSelectResult?.(ch.id));
        crumbs.appendChild(b);
      }
      hierEl.appendChild(crumbs);
    }

    document.dispatchEvent(
      new CustomEvent("av:inspector-updated", {
        detail: {
          hasDetail: true,
          structureId: s.id,
          primary,
          ta2Tag,
          systemId: s.system_id,
          laterality: s.laterality,
          isolated,
          ghosted,
          peelingMode: Boolean(sceneState.peelingMode),
          examMode: this.examMode,
        },
      })
    );
  }
}

function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
