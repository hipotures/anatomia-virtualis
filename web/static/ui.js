// Desktop UI controller built on The Mechanics design grammar.

export class AtlasUI {
  constructor(handlers) {
    this.handlers = handlers;
    this.lang = "en"; // "la" | "pl" | "en"
    this._searchTimer = null;

    this.els = {
      controlPanel: document.getElementById("control-panel"),
      btnEnterMr: document.getElementById("btn-enter-mr"),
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
      lodButtons: document.querySelectorAll("[data-lod]"),
      systemsList: document.getElementById("systems-list"),
      regionsList: document.getElementById("regions-list"),
      clipButtons: document.querySelectorAll("[data-clip]"),
      clipSlider: document.getElementById("clip-slider"),
      clipValue: document.getElementById("clip-value"),
      btnClipFlip: document.getElementById("btn-clip-flip"),
      inspector: document.getElementById("inspector-panel"),
      inspectorBody: document.getElementById("inspector-body"),
      hoverPill: document.getElementById("hover-pill"),
    };

    this._systemRows = new Map();
    this._bindEvents();
  }

  _bindEvents() {
    this.els.btnEnterMr?.addEventListener("click", () => {
      this.handlers.onEnterMr?.();
    });

    this.els.btnTogglePanel?.addEventListener("click", () => {
      const collapsed = this.els.controlPanel.classList.toggle("is-collapsed");
      this.els.btnTogglePanel.textContent = collapsed ? "Show" : "Hide";
    });

    for (const btn of this.els.langButtons) {
      btn.addEventListener("click", () => {
        this.lang = btn.dataset.lang;
        for (const b of this.els.langButtons) {
          b.classList.toggle("tm-btn--primary", b === btn);
        }
        this.handlers.onLanguageChange?.(this.lang);
      });
    }

    this.els.searchInput?.addEventListener("input", () => {
      clearTimeout(this._searchTimer);
      const q = this.els.searchInput.value.trim();
      this.els.searchClear.hidden = q.length === 0;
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
      this.els.searchClear.hidden = true;
      this.renderSearchResults([]);
      this.els.searchInput.focus();
    });

    for (const btn of this.els.modeButtons) {
      btn.addEventListener("click", () => {
        const mode = btn.dataset.mode;
        for (const b of this.els.modeButtons) {
          b.classList.toggle("tm-btn--primary", b === btn);
        }
        if (mode !== "assembled" && Number(this.els.explodeSlider.value) === 0) {
          this.els.explodeSlider.value = "45";
          this.els.explodeValue.textContent = "45%";
        }
        if (mode === "assembled") {
          this.els.explodeSlider.value = "0";
          this.els.explodeValue.textContent = "0%";
        }
        this.handlers.onDissectionChange?.(mode, Number(this.els.explodeSlider.value) / 100);
      });
    }

    this.els.explodeSlider?.addEventListener("input", () => {
      const pct = Number(this.els.explodeSlider.value);
      this.els.explodeValue.textContent = `${pct}%`;
      let activeMode = "assembled";
      for (const b of this.els.modeButtons) {
        if (b.classList.contains("tm-btn--primary")) activeMode = b.dataset.mode;
      }
      if (pct > 0 && activeMode === "assembled") {
        activeMode = "radial";
        for (const b of this.els.modeButtons) {
          b.classList.toggle("tm-btn--primary", b.dataset.mode === "radial");
        }
      }
      this.handlers.onDissectionChange?.(activeMode, pct / 100);
    });

    for (const btn of this.els.lodButtons) {
      btn.addEventListener("click", () => {
        const lod = btn.dataset.lod;
        for (const b of this.els.lodButtons) {
          b.classList.toggle("tm-btn--primary", b === btn);
        }
        this.handlers.onLodChange?.(lod);
      });
    }

    let activeClip = "off";
    let clipFlip = false;
    const emitClip = () => {
      const pos = Number(this.els.clipSlider.value) / 100;
      this.els.clipValue.textContent = `${Math.round(pos * 100)}%`;
      this.handlers.onClipChange?.(activeClip, pos, clipFlip);
    };

    for (const btn of this.els.clipButtons) {
      btn.addEventListener("click", () => {
        activeClip = btn.dataset.clip;
        for (const b of this.els.clipButtons) {
          b.classList.toggle("tm-btn--primary", b === btn);
        }
        emitClip();
      });
    }
    this.els.clipSlider?.addEventListener("input", emitClip);
    this.els.btnClipFlip?.addEventListener("click", () => {
      clipFlip = !clipFlip;
      this.els.btnClipFlip.classList.toggle("tm-btn--primary", clipFlip);
      emitClip();
    });
  }

  formatName(record) {
    if (!record) return "";
    if (this.lang === "la") return record.name_la || record.name_en;
    if (this.lang === "pl") return record.name_pl || record.name_la || record.name_en;
    return record.name_en || record.name_la;
  }

  setBuildHeader(build) {
    const profile = build.provenance?.license_profile?.toUpperCase() || "UNKNOWN";
    this.els.subtitle.textContent = `Z-Anatomy · ${profile} · ${build.structure_count.toLocaleString()} parts`;
  }

  setLoadingStatus(text) {
    if (!this.els.loadingStatus) return;
    this.els.loadingStatus.textContent = text;
    this.els.loadingStatus.hidden = !text;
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
  }

  renderSystems(systems, countsBySystem) {
    this.els.systemsList.innerHTML = "";
    this._systemRows.clear();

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
      meta.textContent = `${countsBySystem.get(sys.id) ?? 0} · …`;

      label.append(left, meta);
      this.els.systemsList.appendChild(label);
      this._systemRows.set(sys.id, { sys, cb, nameEl, meta });
    }
  }

  refreshSystemLabels() {
    for (const { sys, nameEl } of this._systemRows.values()) {
      nameEl.textContent = this.formatName(sys);
    }
  }

  setSystemLoadState(systemId, count, statusText) {
    const row = this._systemRows.get(systemId);
    if (row) {
      row.meta.textContent = `${count} · ${statusText}`;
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
    addBtn("Body", null);
    for (const r of regions) {
      addBtn(this.formatName(r), r);
    }
  }

  renderSearchResults(results) {
    const box = this.els.searchResults;
    box.innerHTML = "";
    box.hidden = results.length === 0;
    for (const hit of results) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "av-search-item";

      const title = document.createElement("span");
      title.textContent = this.formatName(hit);

      const sub = document.createElement("span");
      sub.className = "av-search-item__sub av-mono";
      const code = hit.ta2_code ? `TA2:${hit.ta2_code}` : "unmapped";
      sub.textContent = `${hit.name_la} · ${hit.system_id} · ${code}`;

      btn.append(title, sub);
      btn.addEventListener("click", () => {
        this.handlers.onSelectResult?.(hit.id);
        box.hidden = true;
      });
      box.appendChild(btn);
    }
  }

  renderHover(record, pointerPos) {
    const pill = this.els.hoverPill;
    if (!record || !pointerPos) {
      pill.hidden = true;
      return;
    }
    const code = record.ta2_code ? ` [TA2 ${record.ta2_code}]` : "";
    pill.textContent = `${this.formatName(record)}${code}`;
    pill.style.left = `${Math.min(window.innerWidth - 260, pointerPos.x + 14)}px`;
    pill.style.top = `${Math.max(12, pointerPos.y - 12)}px`;
    pill.hidden = false;
  }

  renderInspector(detail, sceneState) {
    const body = this.els.inspectorBody;
    if (!detail) {
      body.innerHTML = `
        <p class="av-subtitle">Click any structure on the 3D model or search above to inspect its TA2 nomenclature, anatomical hierarchy, and dissection actions.</p>
        <div class="av-btn-row">
          <button type="button" class="tm-btn tm-btn--sm" id="btn-reset-empty">Reset View &amp; Visibility</button>
        </div>
        <div class="av-disclaimer">
          Educational 3D anatomy viewer (initial male model from Z-Anatomy, CC BY-SA 4.0). Not a certified clinical or diagnostic device.
        </div>
      `;
      body.querySelector("#btn-reset-empty")?.addEventListener("click", () => {
        this.handlers.onResetAll?.();
      });
      return;
    }

    const s = detail.structure;
    const primary = this.formatName(s);
    const ta2Tag = s.ta2_code ? `TA2 ${s.ta2_code}` : "No TA2 ID";
    const isolated = sceneState.isolatedId === s.id;
    const ghosted = sceneState.ghostOthers;
    const inDrill = sceneState.drilldownRootId !== null;

    body.innerHTML = `
      <div class="av-section">
        <h2 class="av-inspector-title">${escapeHtml(primary)}</h2>
        <div class="av-inspector-names">
          <span><strong>LA:</strong> ${escapeHtml(s.name_la)}</span>
          <span><strong>PL:</strong> ${escapeHtml(s.name_pl)}</span>
          <span><strong>EN:</strong> ${escapeHtml(s.name_en)}</span>
        </div>
        <div class="av-tags av-mono">
          <span class="av-tag">${escapeHtml(ta2Tag)}</span>
          <span class="av-tag">${escapeHtml(s.system_id)}</span>
          <span class="av-tag">${escapeHtml(s.region_id)}</span>
          <span class="av-tag">${escapeHtml(s.laterality)}</span>
        </div>
      </div>

      <div class="av-section">
        <span class="av-label">Visibility &amp; Focus</span>
        <div class="av-btn-row">
          <button type="button" class="tm-btn tm-btn--sm ${isolated ? "tm-btn--primary" : ""}" id="btn-isolate">Isolate</button>
          <button type="button" class="tm-btn tm-btn--sm" id="btn-hide">Hide</button>
          <button type="button" class="tm-btn tm-btn--sm ${ghosted ? "tm-btn--primary" : ""}" id="btn-ghost">Ghost Others</button>
          <button type="button" class="tm-btn tm-btn--sm ${inDrill ? "tm-btn--primary" : ""}" id="btn-drilldown">${inDrill ? "Exit Drill" : "Drill-down"}</button>
          <button type="button" class="tm-btn tm-btn--sm" id="btn-focus">Focus</button>
          <button type="button" class="tm-btn tm-btn--sm" id="btn-reset">Reset</button>
        </div>
      </div>

      <div class="av-section" id="inspector-hierarchy"></div>

      <div class="av-section">
        <span class="av-label">Provenance &amp; License</span>
        <div class="av-subtitle av-mono">
          ${escapeHtml(s.license_tag)} · ${escapeHtml(detail.attribution?.title || s.attribution_id)}
        </div>
        <div class="av-subtitle av-mono">Z-Anatomy ID: ${escapeHtml(s.za_name)}</div>
      </div>

      <div class="av-disclaimer">
        Educational visual exploration tool, not a clinical or diagnostic device.
      </div>
    `;

    body.querySelector("#btn-isolate")?.addEventListener("click", () => this.handlers.onIsolate?.());
    body.querySelector("#btn-hide")?.addEventListener("click", () => this.handlers.onHide?.());
    body.querySelector("#btn-ghost")?.addEventListener("click", () => this.handlers.onGhostOthers?.());
    body.querySelector("#btn-drilldown")?.addEventListener("click", () => this.handlers.onDrilldown?.());
    body.querySelector("#btn-focus")?.addEventListener("click", () => this.handlers.onFocus?.(s.id));
    body.querySelector("#btn-reset")?.addEventListener("click", () => this.handlers.onResetAll?.());

    const hierEl = body.querySelector("#inspector-hierarchy");
    if (detail.ancestors.length === 0 && detail.children.length === 0) {
      hierEl.remove();
    } else {
      const label = document.createElement("span");
      label.className = "av-label";
      label.textContent = "Hierarchy";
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
  }
}

function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
