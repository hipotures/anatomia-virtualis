// Touch-first Mobile View controller for Anatomia Virtualis.
// Reparents existing desktop control sections into a 4-tab bottom/side sheet
// when layout === "mobile", and restores them cleanly on desktop/XR.
// Keeps zero duplicate IDs, zero duplicate event handlers, and zero regression
// to Desktop layout or Meta Quest 3 WebXR.

import { tUi } from "./i18n.js";

const t = key => tUi(document.documentElement.lang, key);
const MQ_PORTRAIT = window.matchMedia("(max-width: 820px) and (pointer: coarse)");
const MQ_NARROW = window.matchMedia("(max-width: 640px)");
const MQ_LANDSCAPE = window.matchMedia("(max-height: 500px) and (pointer: coarse)");

const VIEW_PRESETS = ["Front", "Back", "Left", "Right", "Top", "Bottom", "Fit"];
const PEEL_LABELS = { single: "peelSingle", window: "peelWindow", brush: "peelBrush" };

const FS_ENTER_ICON = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="square" aria-hidden="true"><path d="M8 3H3v5M16 3h5v5M3 16v5h5M21 16v5h-5"/></svg>`;
const FS_EXIT_ICON = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="square" aria-hidden="true"><path d="M3 8h5V3M21 8h-5V3M8 21v-5H3M16 21v-5h5"/></svg>`;

function isFullscreenSupported() {
  return Boolean(document.fullscreenEnabled || document.webkitFullscreenEnabled);
}

function getFullscreenElement() {
  return document.fullscreenElement || document.webkitFullscreenElement || null;
}

class MobileUI {
  constructor() {
    this.layout = "desktop"; // "desktop" | "mobile" | "xr"
    this.orientation = "portrait"; // "portrait" | "landscape"
    this.activeSheet = "none"; // "none" | "controls" | "search" | "inspector"
    this.controlsTab = "dissect"; // "dissect" | "systems" | "view" | "more"
    this.controlsDetent = "half"; // "half" | "full"
    this.inspectorDetent = "peek"; // "peek" | "mid" | "full"
    this.camPopoverOpen = false;
    this.activeCameraView = "Front";
    this.inXr = false;
    this.movedToMobile = false;
    this.anchors = []; // [{ node, marker }]
    this.activePeekSlider = null;
    this.lastSelectedId = null;
    this.dismissedStructureId = null;
    this.hasQuizHud = false;
    this.initialPortraitFramed = false;

    this.state = {
      clipAxis: "off",
      explodeFactor: 0,
      peelingMode: false,
      peelMode: "window",
      maxLayer: 6,
      canUndo: false,
      detachedCount: 0,
      loadingText: "",
    };

    this.buildChrome();
    this.syncLanguage();
    this.bindMediaAndXr();
    this.bindAppEvents();
    this.bindVisualViewport();
    this.probeXrSupport();
    this.syncLayout();
  }

  buildChrome() {
    const uiLayer = document.getElementById("ui-layer");
    if (!uiLayer) return;

    // 1. Top-left Controls toggle button (+ active-state badge dot)
    const controlsBtn = document.createElement("button");
    controlsBtn.id = "av-m-controls-btn";
    controlsBtn.type = "button";
    controlsBtn.className = "av-m-corner-btn av-m-icon-btn av-m-corner-tl av-mobile-only";
    controlsBtn.setAttribute("aria-label", "Open controls");
    controlsBtn.setAttribute("aria-expanded", "false");
    controlsBtn.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16"/></svg><span id="av-m-active-dot" class="av-m-badge-dot" hidden></span>`;
    controlsBtn.addEventListener("click", () => {
      if (this.activeSheet === "controls") this.closeAllSheets();
      else this.openSheet("controls");
    });

    // 2. Top-right Search + Reset View buttons
    const trWrap = document.createElement("div");
    trWrap.className = "av-m-corner-tr av-mobile-only";

    const searchBtn = document.createElement("button");
    searchBtn.id = "av-m-search-btn";
    searchBtn.type = "button";
    searchBtn.className = "av-m-corner-btn av-m-icon-btn";
    searchBtn.setAttribute("aria-label", "Search structures");
    searchBtn.setAttribute("aria-expanded", "false");
    searchBtn.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>`;
    searchBtn.addEventListener("click", () => {
      if (this.activeSheet === "search") this.closeAllSheets();
      else this.openSheet("search");
    });

    const fsBtn = document.createElement("button");
    fsBtn.id = "av-m-fs-btn";
    fsBtn.type = "button";
    fsBtn.className = "av-m-corner-btn av-m-icon-btn";
    fsBtn.setAttribute("aria-label", "Enter fullscreen");
    fsBtn.setAttribute("aria-pressed", "false");
    fsBtn.title = "Fullscreen";
    fsBtn.innerHTML = FS_ENTER_ICON;
    fsBtn.hidden = !isFullscreenSupported();
    fsBtn.addEventListener("click", () => this.toggleFullscreen());

    const resetBtn = document.createElement("button");
    resetBtn.id = "av-m-reset-btn";
    resetBtn.type = "button";
    resetBtn.className = "av-m-corner-btn av-m-icon-btn";
    resetBtn.setAttribute("aria-label", "Reset view");
    resetBtn.title = "Reset view";
    resetBtn.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>`;
    resetBtn.addEventListener("click", () => {
      this.closeAllSheets();
      this.triggerCameraView("Fit");
    });
    trWrap.append(searchBtn, fsBtn, resetBtn);

    // 3. Bottom-right compact Camera Preset button + vertical popover
    const camWrap = document.createElement("div");
    camWrap.className = "av-m-cam-wrap av-mobile-only";

    const camPopover = document.createElement("div");
    camPopover.id = "av-m-cam-popover";
    camPopover.className = "av-m-cam-popover";
    camPopover.hidden = true;
    for (const preset of VIEW_PRESETS) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "tm-btn tm-btn--sm";
      b.dataset.mobileView = preset;
      b.dataset.i18n = "view" + preset;
      b.addEventListener("click", () => {
        this.triggerCameraView(preset);
        this.setCamPopover(false);
      });
      camPopover.appendChild(b);
    }

    const camBtn = document.createElement("button");
    camBtn.id = "av-m-cam-btn";
    camBtn.type = "button";
    camBtn.className = "av-m-corner-btn";
    camBtn.setAttribute("aria-label", "Camera presets");
    camBtn.setAttribute("aria-expanded", "false");
    camBtn.dataset.i18n = "viewFront";
    camBtn.addEventListener("click", () => {
      this.setCamPopover(!this.camPopoverOpen);
    });
    camWrap.append(camPopover, camBtn);

    // 4. Contextual Active-Tool Pill (shown only when Peel mode is active)
    const toolPill = document.createElement("div");
    toolPill.id = "av-m-tool-pill";
    toolPill.className = "av-m-tool-pill av-mobile-only";
    toolPill.hidden = true;
    toolPill.innerHTML = `
      <div class="av-m-tool-pill__meta">
        <span id="av-m-tool-pill-text" class="av-m-tool-pill__text">Peel: Window</span>
        <span class="av-m-tool-pill__hint" data-i18n="mobileOrbit">2 fingers to orbit</span>
      </div>
      <div class="av-m-tool-pill__btns">
        <button id="av-m-pill-undo" type="button" class="tm-btn tm-btn--sm" disabled data-i18n="btnUndo">Undo</button>
        <button id="av-m-pill-done" type="button" class="tm-btn tm-btn--sm tm-btn--primary" data-i18n="quizDoneBtn">Done</button>
      </div>
    `;

    // 5. Loading toast (subtle status while Controls sheet is closed)
    const loadingToast = document.createElement("div");
    loadingToast.id = "av-m-loading-toast";
    loadingToast.className = "av-m-loading-toast av-mobile-only";
    loadingToast.hidden = true;

    // 6. Live Slider Peek fallback Done button
    const peekDoneBtn = document.createElement("button");
    peekDoneBtn.id = "av-m-peek-done";
    peekDoneBtn.type = "button";
    peekDoneBtn.className = "tm-btn tm-btn--sm av-m-peek-done av-mobile-only";
    peekDoneBtn.dataset.i18n = "quizDoneBtn";
    peekDoneBtn.hidden = true;
    peekDoneBtn.addEventListener("click", () => this.endSliderPeek());

    // 7. Wrap Search input row with a mobile-only Close button (inside #global-search)
    const searchSection = document.querySelector("#global-search .av-section");
    const clearable = searchSection?.querySelector(".tm-clearable");
    if (searchSection && clearable && !searchSection.querySelector(".av-m-search-row")) {
      const row = document.createElement("div");
      row.className = "av-m-search-row";
      clearable.before(row);
      row.appendChild(clearable);
      const closeSearch = document.createElement("button");
      closeSearch.id = "av-m-search-close";
      closeSearch.type = "button";
      closeSearch.className = "tm-btn tm-btn--sm av-m-search-close av-mobile-only";
      closeSearch.setAttribute("aria-label", "Close search");
      closeSearch.textContent = "×";
      closeSearch.addEventListener("click", () => this.closeAllSheets());
      row.appendChild(closeSearch);
    }

    // 8. Controls Bottom/Side Sheet (4 tabs)
    const controlsSheet = document.createElement("section");
    controlsSheet.id = "av-m-controls-sheet";
    controlsSheet.className = "av-m-sheet av-m-sheet--controls av-mobile-only";
    controlsSheet.dataset.detent = "half";
    controlsSheet.setAttribute("role", "dialog");
    controlsSheet.setAttribute("aria-label", "Controls");
    controlsSheet.hidden = true;
    controlsSheet.innerHTML = `
      <div class="av-m-sheet__handle" data-handle="controls" aria-hidden="true"></div>
      <header class="av-m-sheet__head">
        <h2 class="av-m-sheet__title av-mono" data-i18n="mobileControls">Controls</h2>
        <button id="av-m-controls-close" type="button" class="tm-btn tm-btn--sm av-m-close-btn" aria-label="Close controls">×</button>
      </header>
      <div class="av-m-tabs" role="tablist" aria-label="Control categories">
        <button type="button" class="av-m-tab" role="tab" data-m-tab="dissect" aria-selected="true" data-i18n="mobileDissect">Dissect</button>
        <button type="button" class="av-m-tab" role="tab" data-m-tab="systems" aria-selected="false" data-i18n="mobileSystems">Systems</button>
        <button type="button" class="av-m-tab" role="tab" data-m-tab="view" aria-selected="false" data-i18n="mobileView">View</button>
        <button type="button" class="av-m-tab" role="tab" data-m-tab="more" aria-selected="false" data-i18n="mobileMore">More</button>
      </div>
      <div class="av-m-sheet__body">
        <div id="av-m-tab-dissect" class="av-m-tabpanel" role="tabpanel" data-m-panel="dissect"></div>
        <div id="av-m-tab-systems" class="av-m-tabpanel" role="tabpanel" data-m-panel="systems" hidden>
          <div class="av-m-sys-actions">
            <button id="av-m-sys-all" type="button" class="tm-btn tm-btn--sm" data-i18n="mobileAll">All</button>
            <button id="av-m-sys-none" type="button" class="tm-btn tm-btn--sm" data-i18n="mobileNone">None</button>
          </div>
        </div>
        <div id="av-m-tab-view" class="av-m-tabpanel" role="tabpanel" data-m-panel="view">
          <div class="av-section" data-m-cam-grid>
            <span class="av-label" data-i18n="mobileCamera">Camera Presets</span>
            <div class="av-m-view-grid"></div>
          </div>
        </div>
        <div id="av-m-tab-more" class="av-m-tabpanel" role="tabpanel" data-m-panel="more">
          <div id="av-m-xr-card" class="av-m-xr-card" hidden>
            <span class="av-label">WebXR</span>
            <div class="av-m-xr-btns">
              <button id="av-m-enter-ar" type="button" class="tm-btn tm-btn--sm tm-btn--primary" hidden data-i18n="mobileEnterAr">Enter AR</button>
              <button id="av-m-enter-vr" type="button" class="tm-btn tm-btn--sm" hidden data-i18n="mobileEnterVr">Enter VR</button>
            </div>
          </div>
        </div>
      </div>
    `;

    // Populate camera preset grid inside View tab
    const viewGrid = controlsSheet.querySelector(".av-m-view-grid");
    for (const preset of VIEW_PRESETS) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "tm-btn tm-btn--sm";
      b.dataset.i18n = "view" + preset;
      b.addEventListener("click", () => {
        this.triggerCameraView(preset);
      });
      viewGrid.appendChild(b);
    }

    // 9. Inspector Bottom/Side Sheet (Peek + Expanded)
    const inspSheet = document.createElement("section");
    inspSheet.id = "av-m-inspector-sheet";
    inspSheet.className = "av-m-sheet av-m-sheet--inspector av-mobile-only";
    inspSheet.dataset.detent = "peek";
    inspSheet.setAttribute("role", "dialog");
    inspSheet.setAttribute("aria-label", "Structure inspector");
    inspSheet.hidden = true;
    inspSheet.innerHTML = `
      <div class="av-m-sheet__handle" data-handle="inspector" aria-hidden="true"></div>
      <div class="av-m-insp-peek">
        <div class="av-m-insp-head">
          <div class="av-m-insp-meta">
            <h2 id="av-m-insp-title" class="av-m-insp-title">—</h2>
            <div id="av-m-insp-badges" class="av-m-insp-badges av-mono"></div>
          </div>
          <button id="av-m-insp-close" type="button" class="tm-btn tm-btn--sm av-m-close-btn" aria-label="Close inspector">×</button>
        </div>
        <div id="av-m-insp-chips" class="av-m-insp-chips" role="toolbar" aria-label="Quick actions">
          <button type="button" class="tm-btn tm-btn--sm" data-m-chip="isolate" data-i18n="btnIsolate">Isolate</button>
          <button type="button" class="tm-btn tm-btn--sm" data-m-chip="hide" data-i18n="btnHidePart">Hide</button>
          <button type="button" class="tm-btn tm-btn--sm" data-m-chip="peel" data-i18n="mobilePeel">Peel</button>
          <button type="button" class="tm-btn tm-btn--sm" data-m-chip="ghost" data-i18n="mobileGhost">Ghost</button>
          <button type="button" class="tm-btn tm-btn--sm" data-m-chip="more">More…</button>
        </div>
      </div>
      <div class="av-m-sheet__body av-m-insp-expanded"></div>
    `;

    uiLayer.append(controlsBtn, trWrap, camWrap, toolPill, loadingToast, peekDoneBtn, controlsSheet, inspSheet);

    this.els = {
      controlsBtn,
      activeDot: document.getElementById("av-m-active-dot"),
      searchBtn,
      fsBtn,
      resetBtn,
      camBtn,
      camPopover,
      toolPill,
      toolPillText: document.getElementById("av-m-tool-pill-text"),
      pillUndo: document.getElementById("av-m-pill-undo"),
      pillDone: document.getElementById("av-m-pill-done"),
      loadingToast,
      peekDoneBtn,
      controlsSheet,
      tabButtons: controlsSheet.querySelectorAll("[data-m-tab]"),
      tabPanels: {
        dissect: document.getElementById("av-m-tab-dissect"),
        systems: document.getElementById("av-m-tab-systems"),
        view: document.getElementById("av-m-tab-view"),
        more: document.getElementById("av-m-tab-more"),
      },
      xrCard: document.getElementById("av-m-xr-card"),
      enterArBtn: document.getElementById("av-m-enter-ar"),
      enterVrBtn: document.getElementById("av-m-enter-vr"),
      inspSheet,
      inspTitle: document.getElementById("av-m-insp-title"),
      inspBadges: document.getElementById("av-m-insp-badges"),
      inspChips: document.getElementById("av-m-insp-chips"),
      inspExpanded: inspSheet.querySelector(".av-m-insp-expanded"),
    };

    // Controls sheet listeners
    document.getElementById("watch-menu")?.addEventListener("toggle", ({ target }) => {
      if (!target.open || this.layout !== "mobile" || this.activeSheet !== "controls") return;
      this.controlsDetent = controlsSheet.dataset.detent = "full";
      target.scrollIntoView({ block: "start" });
    });
    document.getElementById("av-m-controls-close")?.addEventListener("click", () => this.closeAllSheets());
    for (const tabBtn of this.els.tabButtons) {
      tabBtn.addEventListener("click", () => this.setControlsTab(tabBtn.dataset.mTab));
    }
    document.getElementById("av-m-sys-all")?.addEventListener("click", () => this.setAllSystems(true));
    document.getElementById("av-m-sys-none")?.addEventListener("click", () => this.setAllSystems(false));

    // Peel pill buttons
    this.els.pillUndo?.addEventListener("click", () => {
      document.getElementById("btn-undo")?.click();
    });
    this.els.pillDone?.addEventListener("click", () => {
      const toggle = document.getElementById("toggle-peel");
      if (toggle?.checked) {
        toggle.checked = false;
        toggle.dispatchEvent(new Event("change", { bubbles: true }));
      }
    });

    // Conditional XR buttons
    this.els.enterArBtn?.addEventListener("click", () => {
      this.closeAllSheets();
      document.getElementById("av-scene")?.enterAR?.();
    });
    this.els.enterVrBtn?.addEventListener("click", () => {
      this.closeAllSheets();
      document.getElementById("av-scene")?.enterVR?.();
    });

    // Inspector close + quick chips
    document.getElementById("av-m-insp-close")?.addEventListener("click", () => {
      this.dismissedStructureId = this.lastSelectedId;
      this.closeAllSheets();
    });
    this.els.inspChips?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-m-chip]");
      if (!btn) return;
      const chip = btn.dataset.mChip;
      if (chip === "isolate") document.getElementById("btn-isolate")?.click();
      else if (chip === "hide") document.getElementById("btn-hide")?.click();
      else if (chip === "ghost") document.getElementById("btn-ghost")?.click();
      else if (chip === "peel") {
        const toggle = document.getElementById("toggle-peel");
        if (toggle) {
          toggle.checked = !toggle.checked;
          toggle.dispatchEvent(new Event("change", { bubbles: true }));
        }
      } else if (chip === "more") {
        this.setInspectorDetent(this.inspectorDetent === "peek" ? "mid" : "peek");
      }
    });

    // Sheet drag handles
    this.bindHandleDrag(controlsSheet.querySelector('[data-handle="controls"]'), "controls");
    this.bindHandleDrag(inspSheet.querySelector('[data-handle="inspector"]'), "inspector");

    // Live Slider Peek UX (keeps active <input type="range"> in-place!)
    this.bindSliderPeek();
  }

  bindMediaAndXr() {
    const onChange = () => this.syncLayout();
    MQ_PORTRAIT.addEventListener?.("change", onChange);
    MQ_NARROW.addEventListener?.("change", onChange);
    MQ_LANDSCAPE.addEventListener?.("change", onChange);
    window.addEventListener("resize", onChange);
    window.addEventListener("orientationchange", () => setTimeout(onChange, 80));

    const onFsChange = () => {
      this.syncFullscreenButton();
      setTimeout(() => {
        const h = window.visualViewport?.height || window.innerHeight;
        document.documentElement.style.setProperty("--av-vv-h", `${Math.round(h)}px`);
        this.syncLayout();
      }, 80);
    };
    document.addEventListener("fullscreenchange", onFsChange);
    document.addEventListener("webkitfullscreenchange", onFsChange);

    const sceneEl = document.getElementById("av-scene");
    if (sceneEl) {
      sceneEl.addEventListener("enter-vr", () => {
        this.inXr = true;
        this.closeAllSheets();
        this.syncLayout();
      });
      sceneEl.addEventListener("exit-vr", () => {
        this.inXr = false;
        this.syncLayout();
      });
    }
  }

  syncMoreLabel() {
    const button = this.els.inspChips.querySelector('[data-m-chip="more"]');
    button.textContent = this.inspectorDetent === "peek" ? t("mobileMore") + "…" : t("mobileLess");
  }

  syncLanguage() {
    // The mobile controls can mount after the first atlas translation pass.
    for (const node of document.querySelectorAll(".av-mobile-only [data-i18n], .av-mobile-only[data-i18n]")) {
      node.textContent = t(node.dataset.i18n);
    }
    this.els.controlsSheet.setAttribute("aria-label", t("mobileControls"));
    this.els.controlsBtn.setAttribute("aria-label", t("mobileControls"));
    this.els.camBtn.setAttribute("aria-label", t("mobileCamera"));
    this.syncMoreLabel();
  }

  bindAppEvents() {
    document.addEventListener("av:inspector-updated", (e) => {
      const info = e.detail || {};
      this.syncInspector(info);
    });
    document.addEventListener("av:quiz-updated", (e) => {
      const summary = e.detail?.summary;
      this.hasQuizHud = Boolean(summary && (summary.active || summary.finished));
      if (this.layout === "mobile" && this.hasQuizHud) {
        this.openSheet("inspector");
        this.setInspectorDetent("mid");
        this.els.inspTitle.textContent = t(summary.finished ? "quizDoneTitle" : "lblQuiz");
      } else if (this.activeSheet === "inspector" && !this.hasQuizHud && !this.lastSelectedId) {
        this.closeAllSheets();
      }
    });
    document.addEventListener("av:search-selected", () => {
      if (this.layout === "mobile" && this.activeSheet === "search") {
        this.closeAllSheets();
      }
    });
    document.addEventListener("av:state-updated", (e) => {
      const d = e.detail || {};
      if (d.kind === "uiLang") this.syncLanguage();
      else if (d.kind === "clip") this.state.clipAxis = d.clipAxis;
      else if (d.kind === "dissection") this.state.explodeFactor = Number(d.factor || 0);
      else if (d.kind === "peel") this.state.peelingMode = Boolean(d.peelingMode);
      else if (d.kind === "peelMode") this.state.peelMode = d.peelMode;
      else if (d.kind === "layer") this.state.maxLayer = Number(d.maxLayer ?? 6);
      else if (d.kind === "history") {
        this.state.canUndo = Boolean(d.canUndo);
        this.state.detachedCount = Number(d.detachedCount || 0);
      } else if (d.kind === "loading") {
        this.state.loadingText = d.text || "";
      }
      this.syncIndicators();
    });
  }

  bindVisualViewport() {
    const update = () => {
      const h = window.visualViewport?.height || window.innerHeight;
      document.documentElement.style.setProperty("--av-vv-h", `${Math.round(h)}px`);
    };
    update();
    window.visualViewport?.addEventListener("resize", update);
    window.visualViewport?.addEventListener("scroll", update);
  }

  syncFullscreenButton() {
    if (!this.els?.fsBtn) return;
    const supported = isFullscreenSupported();
    this.els.fsBtn.hidden = !supported;
    if (!supported) return;
    const active = Boolean(getFullscreenElement());
    this.els.fsBtn.setAttribute("aria-pressed", String(active));
    this.els.fsBtn.setAttribute("aria-label", active ? "Exit fullscreen" : "Enter fullscreen");
    this.els.fsBtn.title = active ? "Exit fullscreen" : "Fullscreen";
    this.els.fsBtn.innerHTML = active ? FS_EXIT_ICON : FS_ENTER_ICON;
    this.els.fsBtn.classList.toggle("is-active", active);
  }

  async toggleFullscreen() {
    if (this.layout !== "mobile" || this.inXr || !isFullscreenSupported()) return;
    try {
      if (getFullscreenElement()) {
        if (document.exitFullscreen) await document.exitFullscreen();
        else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
      } else {
        const root = document.documentElement;
        if (root.requestFullscreen) {
          await root.requestFullscreen({ navigationUI: "hide" });
        } else if (root.webkitRequestFullscreen) {
          root.webkitRequestFullscreen();
        }
      }
    } catch (err) {
      console.warn("Fullscreen toggle failed:", err);
    } finally {
      this.syncFullscreenButton();
    }
  }

  async probeXrSupport() {
    if (!navigator.xr || typeof navigator.xr.isSessionSupported !== "function") return;
    let arOk = false;
    let vrOk = false;
    try {
      arOk = await navigator.xr.isSessionSupported("immersive-ar");
    } catch {
      arOk = false;
    }
    try {
      vrOk = await navigator.xr.isSessionSupported("immersive-vr");
    } catch {
      vrOk = false;
    }
    if (this.els.enterArBtn) this.els.enterArBtn.hidden = !arOk;
    if (this.els.enterVrBtn) this.els.enterVrBtn.hidden = !vrOk;
    if (this.els.xrCard) this.els.xrCard.hidden = !(arOk || vrOk);
  }

  computeLayout() {
    if (this.inXr) return "xr";
    if (MQ_PORTRAIT.matches || MQ_NARROW.matches || MQ_LANDSCAPE.matches) return "mobile";
    return "desktop";
  }

  syncLayout() {
    const nextLayout = this.computeLayout();
    const nextOrient = window.innerWidth >= window.innerHeight ? "landscape" : "portrait";
    const layoutChanged = nextLayout !== this.layout;
    const orientChanged = nextOrient !== this.orientation;

    this.layout = nextLayout;
    this.orientation = nextOrient;

    document.documentElement.dataset.avLayout = nextLayout;
    document.documentElement.dataset.avOrientation = nextOrient;

    if (nextLayout === "mobile") {
      this.moveNodesToMobile();
      if (layoutChanged) {
        this.closeAllSheets();
      }
      this.syncIndicators();
      // Frame tall portrait viewports nicely once the scene is ready.
      if (nextOrient === "portrait" && (layoutChanged || orientChanged || !this.initialPortraitFramed)) {
        this.schedulePortraitFrame();
      }
    } else {
      this.endSliderPeek();
      this.restoreNodesToDesktop();
      document.documentElement.dataset.avSheet = "none";
      this.camPopoverOpen = false;
      if (this.els.camPopover) this.els.camPopover.hidden = true;
    }
  }

  schedulePortraitFrame() {
    const attempt = (tries = 0) => {
      if (this.layout !== "mobile" || this.orientation !== "portrait") return;
      if (window.__AV__?.watch?.running) return;
      const scene = window.__AV__?.scene;
      if (scene?.systems?.size) {
        if (scene.state.mode === "assembled" && scene.state.selectedId === null) {
          scene.focusRegion(null);
        }
        this.initialPortraitFramed = true;
        return;
      }
      if (tries < 20) setTimeout(() => attempt(tries + 1), 250);
    };
    setTimeout(() => attempt(0), 120);
  }

  moveNode(node, targetContainer) {
    if (!node || !targetContainer || node.parentElement === targetContainer) return;
    const marker = document.createComment("av-desktop-anchor");
    node.before(marker);
    this.anchors.push({ node, marker });
    targetContainer.appendChild(node);
  }

  moveNodesToMobile() {
    if (this.movedToMobile) return;
    this.movedToMobile = true;
    const { dissect, systems, view, more } = this.els.tabPanels;

    // Dissect tab: Dissection mode + Explode + Layers + Peel + Clipping
    this.moveNode(document.querySelector('[data-mobile-section="dissection"]'), dissect);
    this.moveNode(document.querySelector('[data-mobile-section="clipping"]'), dissect);

    // Systems tab: All/None bar + Systems list
    this.moveNode(document.querySelector('[data-mobile-section="systems"]'), systems);

    // View tab: Environment/Nomenclature + Pose + Palette + Camera preset grid
    const camGrid = view.querySelector("[data-m-cam-grid]");
    const envLang = document.querySelector('[data-mobile-section="env-lang"]');
    const poseGrp = document.querySelector('[data-mobile-subgroup="pose"]');
    const palGrp = document.querySelector('[data-mobile-subgroup="palette"]');
    if (envLang) this.moveNode(envLang, view);
    if (poseGrp) this.moveNode(poseGrp, view);
    if (palGrp) this.moveNode(palGrp, view);
    if (camGrid) view.appendChild(camGrid); // keep Camera presets after View controls

    // Keep Demo and its language selector at the start of More.
    const xrCard = this.els.xrCard;
    this.moveNode(document.getElementById("watch-menu"), more);
    this.moveNode(document.querySelector('[data-mobile-section="regions"]'), more);
    const panelBody = document.getElementById("panel-body");
    if (panelBody) {
      for (const child of [...panelBody.children]) {
        if (child.tagName === "DETAILS" || child.querySelector?.("#btn-quiz-find")) {
          this.moveNode(child, more);
        }
      }
    }
    this.moveNode(document.querySelector("#control-panel .av-panel__foot"), more);
    if (xrCard) more.appendChild(xrCard);

    // Inspector expanded slot
    this.moveNode(document.getElementById("quiz-hud"), this.els.inspExpanded);
    this.moveNode(document.getElementById("inspector-body"), this.els.inspExpanded);
  }

  restoreNodesToDesktop() {
    if (!this.movedToMobile) return;
    // Restore in reverse order so nested subgroup moves (pose/palette) return cleanly.
    for (let i = this.anchors.length - 1; i >= 0; i--) {
      const { node, marker } = this.anchors[i];
      if (marker.parentNode) {
        marker.parentNode.insertBefore(node, marker);
        marker.remove();
      }
    }
    this.anchors = [];
    this.movedToMobile = false;
  }

  openSheet(sheet) {
    if (this.layout !== "mobile") return;
    this.setCamPopover(false);
    this.endSliderPeek();

    this.activeSheet = sheet;
    document.documentElement.dataset.avSheet = sheet;

    this.els.controlsSheet.hidden = sheet !== "controls";
    this.els.inspSheet.hidden = sheet !== "inspector";
    this.els.controlsBtn.setAttribute("aria-expanded", String(sheet === "controls"));
    this.els.searchBtn.setAttribute("aria-expanded", String(sheet === "search"));

    if (sheet === "controls") {
      this.els.controlsSheet.dataset.detent = this.controlsDetent;
    } else if (sheet === "search") {
      setTimeout(() => {
        const input = document.getElementById("search-input");
        input?.focus();
      }, 40);
    } else if (sheet === "inspector") {
      this.els.inspSheet.dataset.detent = this.inspectorDetent;
    }
    this.syncIndicators();
  }

  closeAllSheets() {
    this.endSliderPeek();
    this.setCamPopover(false);
    this.activeSheet = "none";
    document.documentElement.dataset.avSheet = "none";
    this.els.controlsSheet.hidden = true;
    this.els.inspSheet.hidden = true;
    this.els.controlsBtn.setAttribute("aria-expanded", "false");
    this.els.searchBtn.setAttribute("aria-expanded", "false");
    const searchResults = document.getElementById("search-results");
    if (searchResults) searchResults.hidden = true;
    const searchInput = document.getElementById("search-input");
    if (document.activeElement === searchInput) searchInput?.blur();
    this.syncIndicators();
  }

  setControlsTab(tab) {
    this.controlsTab = tab;
    for (const btn of this.els.tabButtons) {
      btn.setAttribute("aria-selected", String(btn.dataset.mTab === tab));
    }
    for (const [k, panel] of Object.entries(this.els.tabPanels)) {
      panel.hidden = k !== tab;
    }
    const body = this.els.controlsSheet.querySelector(".av-m-sheet__body");
    if (body) body.scrollTop = 0;
  }

  setInspectorDetent(detent) {
    this.inspectorDetent = detent;
    this.els.inspSheet.dataset.detent = detent;
    this.syncMoreLabel();
  }

  setCamPopover(open) {
    this.camPopoverOpen = Boolean(open);
    if (this.els.camPopover) this.els.camPopover.hidden = !this.camPopoverOpen;
    if (this.els.camBtn) this.els.camBtn.setAttribute("aria-expanded", String(this.camPopoverOpen));
  }

  triggerCameraView(preset) {
    if (preset !== "Fit") {
      this.activeCameraView = preset;
      this.els.camBtn.dataset.i18n = "view" + preset;
      this.els.camBtn.textContent = t("view" + preset);
    }
    const desktopBtn = document.querySelector(`#view-tools [data-view="${preset}"]`);
    if (desktopBtn) {
      desktopBtn.click();
    } else if (preset === "Fit") {
      window.__AV__?.scene?.focusRegion(null);
    }
  }

  setAllSystems(visible) {
    const checkboxes = document.querySelectorAll("#systems-list input[type='checkbox']");
    for (const cb of checkboxes) {
      if (cb.checked !== visible) {
        cb.checked = visible;
        cb.dispatchEvent(new Event("change", { bubbles: true }));
      }
    }
  }

  syncInspector(info) {
    if (!info.hasDetail) {
      this.lastSelectedId = null;
      this.dismissedStructureId = null;
      if (this.layout === "mobile" && this.activeSheet === "inspector" && !this.hasQuizHud) {
        this.closeAllSheets();
      }
      return;
    }

    const prevId = this.lastSelectedId;
    this.lastSelectedId = info.structureId;

    if (this.els.inspTitle) {
      this.els.inspTitle.textContent = info.primary || t("mobileSelected");
    }
    if (this.els.inspBadges) {
      this.els.inspBadges.innerHTML = "";
      for (const txt of [info.ta2Tag, info.systemId, info.laterality].filter(Boolean)) {
        const span = document.createElement("span");
        span.className = "av-tag";
        span.textContent = txt;
        this.els.inspBadges.appendChild(span);
      }
    }

    const chipMap = {
      isolate: info.isolated,
      peel: info.peelingMode,
      ghost: info.ghosted,
    };
    for (const [chip, active] of Object.entries(chipMap)) {
      const btn = this.els.inspChips?.querySelector(`[data-m-chip="${chip}"]`);
      btn?.classList.toggle("tm-btn--primary", Boolean(active));
    }
    this.syncMoreLabel();

    if (this.layout !== "mobile") return;

    // Open in Peek when a structure is newly picked (or selected via search).
    const isNewSelection = info.structureId !== prevId;
    if (isNewSelection) {
      this.dismissedStructureId = null;
      this.inspectorDetent = "peek";
      this.openSheet("inspector");
    } else if (this.activeSheet === "inspector") {
      this.els.inspSheet.dataset.detent = this.inspectorDetent;
    } else if (this.activeSheet === "none" && this.dismissedStructureId !== info.structureId && !this.hasQuizHud) {
      this.inspectorDetent = "peek";
      this.openSheet("inspector");
    }
  }

  syncIndicators() {
    if (!this.els) return;
    const isModified =
      this.state.clipAxis !== "off" ||
      this.state.explodeFactor > 0.01 ||
      this.state.peelingMode ||
      this.state.maxLayer < 6 ||
      this.state.detachedCount > 0;
    if (this.els.activeDot) this.els.activeDot.hidden = !isModified;

    const showPill = this.layout === "mobile" && this.state.peelingMode && this.activeSheet === "none";
    if (this.els.toolPill) this.els.toolPill.hidden = !showPill;
    if (this.els.toolPillText) {
      const modeLabel = t(PEEL_LABELS[this.state.peelMode] || "peelWindow");
      this.els.toolPillText.textContent = `${t("mobilePeel")}: ${modeLabel}`;
    }
    if (this.els.pillUndo) {
      this.els.pillUndo.disabled = !this.state.canUndo;
    }

    const showLoading =
      this.layout === "mobile" &&
      Boolean(this.state.loadingText) &&
      this.activeSheet !== "controls";
    if (this.els.loadingToast) {
      this.els.loadingToast.hidden = !showLoading;
      if (showLoading) this.els.loadingToast.textContent = this.state.loadingText;
    }
  }

  bindSliderPeek() {
    const sliderIds = ["explode-slider", "layer-slider", "clip-slider"];
    for (const id of sliderIds) {
      const input = document.getElementById(id);
      if (!input) continue;
      const startPeek = () => {
        if (this.layout !== "mobile" || this.activeSheet !== "controls") return;
        this.beginSliderPeek(input);
      };
      input.addEventListener("pointerdown", startPeek, { passive: true });
      input.addEventListener("touchstart", startPeek, { passive: true });
    }
    const end = () => {
      if (this.activePeekSlider) this.endSliderPeek();
    };
    window.addEventListener("pointerup", end, { passive: true });
    window.addEventListener("pointercancel", end, { passive: true });
    window.addEventListener("touchend", end, { passive: true });
    window.addEventListener("touchcancel", end, { passive: true });
  }

  beginSliderPeek(input) {
    this.endSliderPeek();
    const unit = input.closest(".av-mobile-slider-unit");
    const owner = input.closest(".av-section");
    if (!unit || !owner) return;

    this.activePeekSlider = { input, unit, owner };
    document.documentElement.dataset.avSliderPeek = "true";
    this.els.controlsSheet.classList.add("is-slider-peek");
    owner.classList.add("is-peek-owner");
    unit.classList.add("is-peek-active");
    if (this.els.peekDoneBtn) this.els.peekDoneBtn.hidden = false;
  }

  endSliderPeek() {
    if (!this.activePeekSlider) return;
    const { unit, owner } = this.activePeekSlider;
    this.activePeekSlider = null;
    delete document.documentElement.dataset.avSliderPeek;
    this.els.controlsSheet.classList.remove("is-slider-peek");
    owner.classList.remove("is-peek-owner");
    unit.classList.remove("is-peek-active");
    if (this.els.peekDoneBtn) this.els.peekDoneBtn.hidden = true;
  }

  bindHandleDrag(handle, sheetKind) {
    if (!handle) return;
    const sheetEl = sheetKind === "controls" ? this.els.controlsSheet : this.els.inspSheet;
    let drag = null;

    handle.addEventListener("pointerdown", (e) => {
      if (this.layout !== "mobile" || this.orientation !== "portrait") return;
      if (window.__AV__?.watch?.running) return;
      drag = {
        id: e.pointerId,
        startY: e.clientY,
        startH: sheetEl.getBoundingClientRect().height,
      };
      sheetEl.classList.add("is-dragging");
      handle.setPointerCapture?.(e.pointerId);
    });

    handle.addEventListener("pointermove", (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const dy = drag.startY - e.clientY;
      const nextH = Math.max(96, Math.min(window.innerHeight * 0.88, drag.startH + dy));
      sheetEl.style.height = `${nextH}px`;
    });

    const finish = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const dy = drag.startY - e.clientY;
      const finalH = sheetEl.getBoundingClientRect().height;
      const vh = window.innerHeight;
      drag = null;
      sheetEl.classList.remove("is-dragging");
      sheetEl.style.height = "";

      if (sheetKind === "controls") {
        if (dy < -95 || finalH < vh * 0.25) {
          this.closeAllSheets();
        } else if (finalH > vh * 0.66 || dy > 80) {
          this.controlsDetent = "full";
          sheetEl.dataset.detent = "full";
        } else {
          this.controlsDetent = "half";
          sheetEl.dataset.detent = "half";
        }
      } else {
        if (dy < -75 || finalH < 105) {
          this.dismissedStructureId = this.lastSelectedId;
          this.closeAllSheets();
        } else if (finalH > vh * 0.68) {
          this.setInspectorDetent("full");
        } else if (finalH > vh * 0.34 || dy > 65) {
          this.setInspectorDetent("mid");
        } else {
          this.setInspectorDetent("peek");
        }
      }
    };

    handle.addEventListener("pointerup", finish);
    handle.addEventListener("pointercancel", finish);
  }
}

function initMobileUi() {
  if (window.__AV_MOBILE_UI__) return window.__AV_MOBILE_UI__;
  const ui = new MobileUI();
  window.__AV_MOBILE_UI__ = ui;
  return ui;
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initMobileUi, { once: true });
} else {
  initMobileUi();
}
