// Tier 1 automated mobile & desktop-regression verification using Playwright.
// Tests 412x915 (Galaxy S23 Ultra), 360x800 (1080p phone), 915x412 (landscape),
// and 1440x900 (desktop regression). Saves screenshots to reports/mobile/ (gitignored).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const pwPath = process.env.AV_PLAYWRIGHT || "/tmp/av-mobile-pw/node_modules/playwright-core";
const { chromium } = require(pwPath);

const BASE_URL = process.env.AV_TEST_URL || "http://127.0.0.1:8080";
const OUT_DIR = path.resolve(process.env.AV_MOBILE_REPORT || "reports/mobile");
fs.mkdirSync(OUT_DIR, { recursive: true });

function overlapArea(a, b) {
  const x = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const y = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  return x * y;
}

async function waitReady(page) {
  await page.waitForFunction(
    () =>
      window.__AV__ &&
      window.__AV_MOBILE_UI__ &&
      __AV__.scene.systems.size >= 1 &&
      [...__AV__.scene.systems.values()].every((s) => s.batchedMesh),
    null,
    { polling: 150, timeout: 60000 }
  );
  // Let initial portrait framing settle
  await page.waitForTimeout(800);
}

async function checkVisibleCollisions(page, selector, label) {
  const report = await page.evaluate((sel) => {
    const isActuallyVisible = (el) => {
      if (!el || el.hidden) return false;
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) < 0.05) return false;
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1;
    };
    const root = document.querySelector(sel);
    if (!root) return { missing: true, collisions: [], clipped: [] };

    const items = [...root.querySelectorAll("button, input[type='range'], select, .tm-segmented__option")]
      .filter((el) => isActuallyVisible(el))
      .filter((el) => !el.closest("details:not([open])"));

    const boxes = items.map((el) => {
      const r = el.getBoundingClientRect();
      return {
        text: (el.innerText || el.getAttribute("aria-label") || el.id || el.tagName).trim().slice(0, 32),
        left: r.left,
        top: r.top,
        right: r.right,
        bottom: r.bottom,
        width: r.width,
        height: r.height,
        scrollW: el.scrollWidth,
        clientW: el.clientWidth,
        isSegmented: el.classList.contains("tm-segmented__option"),
      };
    });

    const collisions = [];
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i];
        const b = boxes[j];
        // Skip nested button inside parent
        if (items[i].contains(items[j]) || items[j].contains(items[i])) continue;
        const ix = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
        const iy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
        if (ix > 2 && iy > 2) {
          collisions.push({ a: a.text, b: b.text, ix: Math.round(ix), iy: Math.round(iy) });
        }
      }
    }

    const rootRect = root.getBoundingClientRect();
    const clipped = boxes
      .filter((b) => b.right > Math.max(window.innerWidth, rootRect.right) + 2)
      .map((b) => ({ text: b.text, right: Math.round(b.right), vw: window.innerWidth }));

    return { count: boxes.length, collisions, clipped, rootScrollW: root.scrollWidth, rootClientW: root.clientWidth };
  }, selector);

  if (report.missing) return;
  assert.equal(
    report.collisions.length,
    0,
    `${label}: unexpected element collisions: ${JSON.stringify(report.collisions)}`
  );
  assert.equal(
    report.clipped.length,
    0,
    `${label}: clipped elements: ${JSON.stringify(report.clipped)}`
  );
}

async function runMobileProfile(browser, name, opts) {
  const ctx = await browser.newContext({
    viewport: { width: opts.width, height: opts.height },
    deviceScaleFactor: opts.dpr || 3,
    isMobile: true,
    hasTouch: true,
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(`console.error: ${m.text()}`);
  });

  try {
    await page.goto(BASE_URL, { waitUntil: "domcontentloaded" });
    await waitReady(page);

    // 1. Layout state & no horizontal overflow
    const baseCheck = await page.evaluate(() => {
      const html = document.documentElement;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const xrButtons = [...document.querySelectorAll(".a-enter-vr, .a-enter-ar, .a-enter-vr-button, .a-enter-ar-button")]
        .filter((el) => {
          const cs = getComputedStyle(el);
          const r = el.getBoundingClientRect();
          return cs.display !== "none" && cs.visibility !== "hidden" && r.width > 0 && r.height > 0;
        }).length;

      // Measure area covered by visible corner chrome
      const overlays = [
        "#av-m-controls-btn",
        "#av-m-search-btn",
        "#av-m-reset-btn",
        "#av-m-cam-btn",
        "#av-m-controls-sheet",
        "#av-m-inspector-sheet",
        "#global-search",
      ];
      let covered = 0;
      const rects = [];
      for (const sel of overlays) {
        const el = document.querySelector(sel);
        if (!el || el.hidden) continue;
        const cs = getComputedStyle(el);
        if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) < 0.05) continue;
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          covered += r.width * r.height;
          rects.push({ sel, left: r.left, top: r.top, right: r.right, bottom: r.bottom, w: r.width, h: r.height });
        }
      }

      return {
        layout: html.dataset.avLayout,
        orientation: html.dataset.avOrientation,
        sheet: html.dataset.avSheet,
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        xrButtons,
        unobstructedPct: Number(((1 - covered / (vw * vh)) * 100).toFixed(1)),
        rects,
        camDist: __AV__.scene.orbit.goalDistance,
        dpr: __AV__.scene.sceneEl.renderer.getPixelRatio(),
      };
    });

    assert.equal(baseCheck.layout, "mobile", `${name}: expected data-av-layout=mobile`);
    assert.equal(baseCheck.orientation, opts.orientation, `${name}: wrong orientation`);
    assert.equal(baseCheck.sheet, "none", `${name}: sheet should start closed`);
    assert.ok(baseCheck.scrollWidth <= baseCheck.clientWidth + 1, `${name}: horizontal overflow ${baseCheck.scrollWidth}>${baseCheck.clientWidth}`);
    assert.equal(baseCheck.xrButtons, 0, `${name}: A-Frame default AR/VR buttons must be hidden on mobile`);
    assert.ok(baseCheck.unobstructedPct >= 85, `${name}: expected >=85% unobstructed canvas, got ${baseCheck.unobstructedPct}%`);
    assert.ok(baseCheck.dpr <= 2.0, `${name}: expected DPR cap <=2.0, got ${baseCheck.dpr}`);
    for (const r of baseCheck.rects) {
      assert.ok(r.w >= 43.5 && r.h >= 43.5, `${name}: touch target ${r.sel} too small (${r.w}x${r.h})`);
    }
    for (let i = 0; i < baseCheck.rects.length; i++) {
      for (let j = i + 1; j < baseCheck.rects.length; j++) {
        assert.equal(overlapArea(baseCheck.rects[i], baseCheck.rects[j]), 0, `${name}: corner chrome collision`);
      }
    }

    await page.screenshot({ path: path.join(OUT_DIR, `${name}-01-initial.png`) });

    // 2. Camera popover
    await page.tap("#av-m-cam-btn");
    await page.waitForTimeout(150);
    assert.equal(await page.locator("#av-m-cam-popover").isVisible(), true, `${name}: cam popover should open`);
    await page.screenshot({ path: path.join(OUT_DIR, `${name}-02-cam-popover.png`) });
    await page.tap("#av-m-cam-btn");

    // 3. Controls sheet + all 4 tabs collision check
    await page.tap("#av-m-controls-btn");
    await page.waitForTimeout(240);
    assert.equal(await page.evaluate(() => document.documentElement.dataset.avSheet), "controls");

    for (const tab of ["dissect", "systems", "view", "more"]) {
      await page.tap(`[data-m-tab="${tab}"]`);
      await page.waitForTimeout(120);
      await checkVisibleCollisions(page, "#av-m-controls-sheet", `${name}:tab-${tab}`);
      await page.screenshot({ path: path.join(OUT_DIR, `${name}-03-controls-${tab}.png`) });
    }

    // 4. Live Slider Peek UX on #explode-slider (must NOT reparent or display:none ancestor!)
    await page.tap('[data-m-tab="dissect"]');
    await page.waitForTimeout(120);
    const sliderBox = await page.locator("#explode-slider").boundingBox();
    assert.ok(sliderBox, `${name}: #explode-slider missing`);
    const sx = sliderBox.x + sliderBox.width * 0.15;
    const sy = sliderBox.y + sliderBox.height * 0.5;
    await page.mouse.move(sx, sy);
    await page.mouse.down();
    await page.mouse.move(sliderBox.x + sliderBox.width * 0.72, sy, { steps: 6 });
    await page.waitForTimeout(150);
    const peekState = await page.evaluate(() => {
      const sheet = document.getElementById("av-m-controls-sheet");
      const slider = document.getElementById("explode-slider");
      const cs = getComputedStyle(slider);
      const ancestorHidden = (() => {
        let p = slider.parentElement;
        while (p) {
          if (getComputedStyle(p).display === "none") return true;
          p = p.parentElement;
        }
        return false;
      })();
      return {
        isPeek: sheet.classList.contains("is-slider-peek"),
        sliderVisible: cs.visibility === "visible" && Number(cs.opacity) > 0.9,
        ancestorHidden,
        val: Number(slider.value),
        inPlace: Boolean(slider.closest("#av-m-controls-sheet")),
      };
    });
    assert.equal(peekState.isPeek, true, `${name}: Live Slider Peek must activate during drag`);
    assert.equal(peekState.sliderVisible, true, `${name}: active slider must remain visible during Peek`);
    assert.equal(peekState.ancestorHidden, false, `${name}: ancestor must NOT use display:none during Peek`);
    assert.equal(peekState.inPlace, true, `${name}: slider must NOT be reparented during Peek`);
    await page.screenshot({ path: path.join(OUT_DIR, `${name}-04-slider-peek.png`) });
    await page.mouse.up();
    await page.waitForTimeout(150);
    assert.equal(
      await page.evaluate(() => document.getElementById("av-m-controls-sheet").classList.contains("is-slider-peek")),
      false,
      `${name}: Live Slider Peek must restore after pointerup`
    );

    // Reset explode back to 0 for clean subsequent captures
    await page.evaluate(() => __AV__.scene.setDissection("assembled", 0));
    await page.waitForTimeout(200);

    // 5. Mutual exclusion: Search closes Controls
    await page.tap("#av-m-search-btn");
    await page.waitForTimeout(180);
    assert.equal(await page.evaluate(() => document.documentElement.dataset.avSheet), "search");
    assert.equal(await page.locator("#av-m-controls-sheet").isVisible(), false, `${name}: Controls must close when Search opens`);
    await page.fill("#search-input", "femur");
    await page.locator("#search-results .av-search-item").first().waitFor({ state: "visible", timeout: 10000 });
    const hasResults = (await page.locator("#search-results .av-search-item").count()) > 0;
    assert.equal(hasResults, true, `${name}: Search for femur should return results`);
    await page.screenshot({ path: path.join(OUT_DIR, `${name}-05-search.png`) });

    // Select search result → collapses Search, opens Inspector in Peek
    await page.locator("#search-results .av-search-item").first().tap();
    // The inspector opens after the asynchronous structure detail request.
    await page.waitForFunction(() => document.documentElement.dataset.avSheet === "inspector",
      null, { polling: 100, timeout: 10000 });
    const afterSelect = await page.evaluate(() => ({
      sheet: document.documentElement.dataset.avSheet,
      detent: document.getElementById("av-m-inspector-sheet").dataset.detent,
      searchHidden: getComputedStyle(document.getElementById("global-search")).display === "none",
    }));
    assert.equal(afterSelect.sheet, "inspector", `${name}: Selecting search hit must open Inspector`);
    assert.equal(afterSelect.detent, "peek", `${name}: Inspector must open in Peek state`);
    assert.equal(afterSelect.searchHidden, true, `${name}: Search must collapse on selection`);
    await page.screenshot({ path: path.join(OUT_DIR, `${name}-06-inspector-peek.png`) });

    // Expand Inspector via More… chip (portrait) & verify zero overlap
    if (opts.orientation === "portrait") {
      await page.tap('[data-m-chip="more"]');
      await page.waitForTimeout(250);
      assert.equal(await page.evaluate(() => document.getElementById("av-m-inspector-sheet").dataset.detent), "mid");
      await checkVisibleCollisions(page, "#av-m-inspector-sheet", `${name}:inspector-expanded`);
      await page.screenshot({ path: path.join(OUT_DIR, `${name}-07-inspector-expanded.png`) });
    } else {
      await checkVisibleCollisions(page, "#av-m-inspector-sheet", `${name}:inspector-landscape`);
    }

    // 6. Contextual Peel active-tool pill
    await page.tap("#av-m-insp-close");
    await page.waitForTimeout(150);
    await page.evaluate(() => {
      const t = document.getElementById("toggle-peel");
      t.checked = true;
      t.dispatchEvent(new Event("change", { bubbles: true }));
      const brushBtn = document.querySelector('[data-peel-mode="brush"]');
      brushBtn?.click();
    });
    await page.waitForTimeout(180);
    const pillVisible = await page.locator("#av-m-tool-pill").isVisible();
    const pillText = await page.locator("#av-m-tool-pill-text").textContent();
    assert.equal(pillVisible, true, `${name}: Peel tool pill must show when Peel is ON`);
    assert.ok(pillText.includes("Brush"), `${name}: Peel tool pill should show Brush mode`);
    const pillBox = await page.locator("#av-m-tool-pill").boundingBox();
    const camBox = await page.locator("#av-m-cam-btn").boundingBox();
    assert.ok(pillBox && camBox && pillBox.x + pillBox.width <= camBox.x + 1, `${name}: Peel pill must not overlap camera button`);
    await page.screenshot({ path: path.join(OUT_DIR, `${name}-08-peel-pill.png`) });

    // Done turns Peel off and hides pill
    await page.tap("#av-m-pill-done");
    await page.waitForTimeout(150);
    assert.equal(await page.locator("#av-m-tool-pill").isVisible(), false);

    // 7. Portrait Spread & Explode framing check
    if (opts.orientation === "portrait") {
      await page.evaluate(() => {
        __AV__.scene.setDissection("spread", 1.0, { frameDesktop: true });
      });
      await page.waitForTimeout(550);
      const spreadDist = await page.evaluate(() => __AV__.scene.orbit.goalDistance);
      assert.ok(spreadDist > baseCheck.camDist * 1.8, `${name}: portrait Spread must pull back to fit outer systems (${spreadDist})`);
      await page.screenshot({ path: path.join(OUT_DIR, `${name}-09-portrait-spread.png`) });
      await page.evaluate(() => __AV__.scene.setDissection("assembled", 0, { frameDesktop: true }));
    }

    // 8. Check no JS errors (allow only unrelated network favicon 404 if any)
    assert.equal(errors.length, 0, `${name}: runtime errors: ${errors.join(" | ")}`);
    console.log(`PASS ${name} (unobstructed=${baseCheck.unobstructedPct}%, dpr=${baseCheck.dpr}, camDist=${baseCheck.camDist.toFixed(2)}m)`);
  } finally {
    await ctx.close();
  }
}

async function runDesktopCheck(browser) {
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    hasTouch: false,
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });

  try {
    await page.goto(BASE_URL, { waitUntil: "domcontentloaded" });
    await waitReady(page);
    const desk = await page.evaluate(() => ({
      layout: document.documentElement.dataset.avLayout,
      leftVisible: getComputedStyle(document.getElementById("control-panel")).display !== "none",
      searchVisible: getComputedStyle(document.getElementById("global-search")).display !== "none",
      toolbarVisible: getComputedStyle(document.getElementById("view-tools")).display !== "none",
      mobileBtnHidden: getComputedStyle(document.getElementById("av-m-controls-btn")).display === "none",
      camDist: __AV__.scene.orbit.goalDistance,
    }));
    assert.equal(desk.layout, "desktop", "Desktop layout must be 'desktop'");
    assert.equal(desk.leftVisible, true, "Desktop left control panel must remain visible");
    assert.equal(desk.searchVisible, true, "Desktop top search must remain visible");
    assert.equal(desk.toolbarVisible, true, "Desktop camera toolbar must remain visible");
    assert.equal(desk.mobileBtnHidden, true, "Mobile corner chrome must be hidden on desktop");
    assert.ok(Math.abs(desk.camDist - 2.72) < 0.05, `Desktop camera distance must stay 2.72 (got ${desk.camDist})`);
    assert.equal(errors.length, 0, `Desktop errors: ${errors.join(" | ")}`);
    await page.screenshot({ path: path.join(OUT_DIR, "desktop-1440x900.png") });
    console.log(`PASS desktop-1440x900 (camDist=${desk.camDist.toFixed(2)}m)`);
  } finally {
    await ctx.close();
  }
}

const browser = await chromium.launch({
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
try {
  await runMobileProfile(browser, "s23-ultra-412x915", { width: 412, height: 915, dpr: 3, orientation: "portrait" });
  await runMobileProfile(browser, "phone-360x800", { width: 360, height: 800, dpr: 3, orientation: "portrait" });
  await runMobileProfile(browser, "landscape-915x412", { width: 915, height: 412, dpr: 2, orientation: "landscape" });
  await runDesktopCheck(browser);
  console.log(`\nALL TIER 1 CHECKS PASSED. Screenshots saved in ${OUT_DIR}`);
} finally {
  await browser.close();
}
