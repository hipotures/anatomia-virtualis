// Run against the two-catalog server with the pinned Z-Anatomy and HRA bakes.
import assert from "node:assert/strict";
const { chromium } = await import(process.env.AV_PLAYWRIGHT || "playwright-core");
const browser = await chromium.launch({executablePath:process.env.AV_CHROME,
  args:["--use-gl=angle","--use-angle=swiftshader","--enable-unsafe-swiftshader"]});
const base = process.env.AV_TEST_URL || "http://127.0.0.1:8080";
try {
  for (const mobile of [false,true]) {
    const page = await browser.newPage({ viewport:mobile ? {width:390,height:844} : {width:1024,height:750},
      isMobile:mobile,hasTouch:mobile });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("console", m => { if (m.type()==="error") errors.push(m.text().slice(0,350)); });
    page.on("request", r => { if (r.url().includes("wikipedia.org")) errors.push("Unexpected Wikipedia request"); });
    const ready = () => page.waitForFunction(() => window.__AV__?.scene.systems.size === 7 &&
      [...__AV__.scene.systems.values()].every(s => s.batchedMesh),null,{timeout:90000});
    const pick = async name => {
      await page.evaluate(name => {
        const {scene,manifest} = __AV__;
        scene.selectStructure(manifest.structures.find(x=>x.za_name===name).id,{focusCamera:true});
      },name);
      await page.waitForFunction(name=>document.getElementById("inspector-body").textContent.includes(name),name);
    };
    const checkIdentities = async () => {
      const { bad, codes, quizIds, warned } = await page.evaluate(async () => {
        const { ui, manifest } = __AV__;
        const { generateQuiz } = await import("/static/api.js");
        const bad = manifest.structures.filter(s => s.identity_conflict);
        const quizIds = [];
        for (const mode of ["identify_pin", "find_structure"]) {
          for (const [region, seed] of [["thorax", 1], ["thorax", 12], ["abdomen", 3]]) {
            const quiz = await generateQuiz({mode, region, seed, system:"vascular", lang:"pl", count:20});
            for (const q of quiz.questions) quizIds.push(q.target_id, ...q.choices.map(c => c.structure_id));
          }
        }
        await ui.handlers.onSearch("VH_F_inferior_mesenteric_vein");
        const warned = document.querySelector("#search-results").textContent.includes("⚠ Unverified");
        ui.renderSearchResults([]);
        return { bad:bad.map(s => s.id), codes:bad.map(s => s.ta2_code), quizIds, warned };
      });
      assert.deepEqual(codes, [null,null,null]);
      assert.ok(quizIds.length && quizIds.every(id => !bad.includes(id)));
      assert.ok(warned);
      await pick("VH_F_left_marginal_branch");
      assert.match(await page.locator("[data-identity-conflict]").textContent(), /uncertain/);
      assert.match(await page.locator("#inspector-body").textContent(), /FMA:3902/);
    };
    const checkEyes = async () => {
      const eyes = await page.evaluate(() => {
        const { scene, manifest } = __AV__;
        const part = name => manifest.structures.find(s => s.za_name === "VH_F_" + name);
        const tag = name => scene.systems.get("nervous").partGeometries
          .get(part(name).id).attributes.avAxis.array[3];
        const { eyeLeft, eyeRight, eyeCover } = scene._tissueUniforms;
        const visible = eyeCover.value.toArray();
        const id = part("iris_L").id;
        scene.state.hiddenIds.add(id);
        scene.applyVisibilityAndHighlights("nervous");
        const hidden = eyeCover.value.toArray();
        scene.state.hiddenIds.delete(id);
        scene.applyVisibilityAndHighlights("nervous");
        return { visible, hidden, left:eyeLeft.value, right:eyeRight.value,
          tags:["iris_L","sclera_R","cornea_L","bulbar_conjunctiva_R",
            "palpebral_conjunctiva_of_left_upper_eyelid","lens_L"].map(tag) };
      });
      assert.ok(eyes.left.x > 0 && eyes.right.x < 0 && eyes.left.z > 0 && eyes.right.z > 0);
      assert.deepEqual(eyes.tags, [-127,-64,-96,-96,-96,0]);
      assert.deepEqual(eyes.visible, [1,1]);
      assert.deepEqual(eyes.hidden, [0,1]);
    };
    const checkCutaneous = async () => {
      const readVisibility = () => page.evaluate(() => {
        const { scene, manifest, ui } = __AV__;
        const rec = scene.systems.get("nervous");
        const visible = name => {
          const part = manifest.structures.find(s=>s.za_name===name);
          return rec.batchedMesh.getVisibleAt(rec.batchIndexByStructureId.get(part.id));
        };
        return [ui.els.toggleCutaneous.checked, visible("Lateral femoral cutaneous nerve.l"), visible("Femoral nerve.l")];
      });
      assert.equal(await page.locator("#cutaneous-row").evaluate(el=>el.hidden),false);
      assert.deepEqual(await readVisibility(),[true,true,true]);
      await page.locator("#toggle-cutaneous").evaluate(el=>el.click());
      assert.deepEqual(await readVisibility(),[false,false,true]);
      await page.evaluate(()=>__AV__.ui.handlers.onUndo());
      assert.deepEqual(await readVisibility(),[true,true,true]);
      await page.evaluate(()=>__AV__.ui.handlers.onRedo());
      assert.deepEqual(await readVisibility(),[false,false,true]);
      await page.evaluate(()=>__AV__.ui.handlers.onSearch("6521"));
      await page.locator("#search-results button").filter({hasText:"TA2:6521"}).first().evaluate(el=>el.click());
      assert.equal(await page.evaluate(()=>{
        const s = __AV__.scene, rec = s.systems.get("nervous");
        return rec.batchedMesh.getVisibleAt(rec.batchIndexByStructureId.get(s.state.selectedId));
      }),true);
      await page.evaluate(()=>__AV__.scene.selectStructure(null));
      assert.deepEqual(await readVisibility(),[false,false,true]);
      await page.evaluate(()=>__AV__.ui.handlers.onStartQuiz("find_structure","nervous"));
      await page.waitForFunction(()=>__AV__.quiz.isActive());
      assert.deepEqual(await readVisibility(),[true,true,true]);
      await page.evaluate(()=>__AV__.ui.handlers.onStopQuiz());
      assert.deepEqual(await readVisibility(),[false,false,true]);
      await page.evaluate(()=>{
        const nav = __AV__.vr.panelRig.panels.nav;
        nav.redraw();
        const button = nav.widgets.find(w=>w.id==="nav:cutaneous");
        const hit = nav.hitTestUv({ x:(button.x+button.w/2)/nav.pw, y:1-(button.y+button.h/2)/nav.ph });
        if (hit?.widget !== button || button.active) throw Error("XR cutaneous switch unavailable");
        button.onClick();
      });
      assert.deepEqual(await readVisibility(),[true,true,true]);
    };
    try {
      await page.goto(base);
      await ready();
      assert.equal(await page.evaluate(()=>__AV__.manifest.study),undefined);
      const searchTitles = async code => page.evaluate(async code => {
        const { ui } = __AV__;
        await ui.handlers.onSearch(code);
        const titles = [...document.querySelectorAll("#search-results button")]
          .filter(b => b.textContent.includes("TA2:" + code)).map(b => b.firstChild.textContent);
        ui.renderSearchResults([]);
        return titles;
      }, code);
      const femurs = await searchTitles("1360");
      assert.ok(femurs.some(t => t.endsWith(" · Left")) && femurs.some(t => t.endsWith(" · Right")));
      await checkCutaneous();
      await pick("Vastus lateralis muscle.l");
      assert.match(await page.locator(".av-reading-link").getAttribute("href"),/Quadriceps_femoris_muscle/);
      const toggle = pattern => page.locator("#inspector-body button").filter({hasText:pattern}).first().evaluate(b=>b.click());
      for (const [mode,re] of [["attachments",/Show attachments|Pokaż przyczepy/],["nerves",/Trace nerves|Podświetl nerwy/]]) {
        await toggle(re);
        await page.waitForFunction(mode=>__AV__.scene.studyOverlay.mode===mode && __AV__.scene.sceneEl.object3D.getObjectByName("study-overlay")?.visible,mode);
        assert.equal(await page.evaluate(()=>__AV__.scene.state.compareIds.size),2);
        await page.waitForFunction(()=>document.querySelector("#inspector-body").innerText.length > 0 ||
          document.querySelector("#inspector-body").textContent.length > 0);
      }
      await pick("Femur.l");
      const marks = page.locator("#inspector-body select");
      await marks.evaluate(e=>{e.value="0"; e.dispatchEvent(new Event("change"))});
      assert.equal(await page.evaluate(()=>__AV__.scene.studyOverlay.landmark),0);
      await pick("Mucosa of stomach");
      await page.waitForFunction(()=>__AV__.scene.studyOverlay.landmark===-1 && !__AV__.scene.state.compareIds);
      const link = page.locator("#atlas-picker a[data-atlas=female]");
      await Promise.all([page.waitForURL(/atlas=female/), link.evaluate(a=>a.click())]);
      await ready();
      assert.equal(await page.locator("#cutaneous-row").evaluate(el=>el.hidden),true);
      const ligaments = await searchTitles("3835");
      assert.equal(ligaments.filter(t => t.includes("⚠ Check source side")).length, 2);
      await checkIdentities();
      await checkEyes();
      await pick("VH_F_left_ovary");
      await page.evaluate(()=>__AV__.scene.surface.set(true));
      await page.waitForFunction(()=>__AV__.scene.surface.visible);
      assert.equal(await page.evaluate(()=>__AV__.scene.pivotGroup.visible),false);
      await page.evaluate(()=>__AV__.scene.surface.set(false));
      assert.equal(await page.evaluate(()=>__AV__.scene.pivotGroup.visible),true);
      assert.equal(await page.evaluate(()=>__AV__.manifest.provenance.dataset_name),"HRA United Female");
      assert.ok(await page.locator("#watch-menu").isHidden());
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),true);
      assert.deepEqual(errors,[]);
      console.log("Study inspector and HRA switch passed", mobile ? "phone" : "desktop");
      if (process.env.AV_FITTED_DIR) {
        const fitted = page.locator("#atlas-picker a[data-atlas=fitted]");
        await Promise.all([page.waitForURL(/atlas=fitted/), fitted.evaluate(a=>a.click())]);
        await ready();
        assert.equal(await page.evaluate(()=>__AV__.manifest.provenance.dataset_name),"Female reconstruction");
        assert.equal(await fitted.getAttribute("aria-current"), "page");
        await checkIdentities();
        await checkEyes();
        await checkCutaneous();
        assert.equal(await page.locator("#fit-notice").evaluate(el=>el.hidden),false);
        const label = page.locator("[data-registration]");
        await pick("VH_F_left_ovary");
        assert.match(await label.textContent(), /HRA/);
        await pick("VHF:left-AdductorBrevis");
        assert.match(await label.textContent(), /Denver/);
        await pick("Acromial part of deltoid muscle.l");
        assert.match(await label.textContent(), /male atlas|atlasu mężczyzny/);
        await toggle(/Show attachments|Pokaż przyczepy/);
        await page.waitForFunction(()=>__AV__.scene.studyOverlay.mode==="attachments");
        await page.evaluate(()=>__AV__.scene.surface.set(true));
        await page.waitForFunction(()=>__AV__.scene.surface.visible);
        await page.evaluate(()=>__AV__.scene.surface.set(false));
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),true);
        assert.equal(new URL(await page.locator("[data-atlas=male]").getAttribute("href")).searchParams.has("atlas"),false);
        assert.deepEqual(errors,[]);
        console.log("Reconstruction, provenance, attachment overlay and contour passed", mobile ? "phone" : "desktop");
      }
    } catch (e) {
      console.error(errors.slice(0,5), page.url(), await page.evaluate(()=>document.body.innerText.slice(0,180)));
      throw e;
    } finally { await page.close(); }
  }
} finally { await browser.close(); }
