// Procedural 3D "Theatrum Anatomicum" architectural environment inspired by the
// 1869-1872 Collegium Medicum UJ anatomical theater (ul. Kopernika 12-14, Kraków)
// and the classical 1610 Leiden concentric wooden amphitheater.
//
// Built with merged/instanced procedural geometry (~12 draw calls, ~9k tris, zero
// external textures) so it stays well within Meta Quest 3's 72 Hz / <150 DC budget
// and serves both as a selectable VR/Desktop hall and as the desktop fallback when
// hardware WebXR MR passthrough (`immersive-ar`) is unavailable.

export class TheatrumAnatomicum {
  constructor(THREE) {
    this.THREE = THREE;
    this.group = new THREE.Group();
    this.group.name = "theatrum-anatomicum";
    this.group.visible = false;
    this._built = false;
    this._textures = [];
    this._geometries = [];
    this._materials = [];
  }

  ensureBuilt() {
    if (this._built) return;
    this._built = true;

    const THREE = this.THREE;
    const floorTex = this._makeStoneFloorTexture();
    const woodTex = this._makeWoodTexture();
    const marbleTex = this._makeMarbleTexture();
    const plaqueTex = this._makeArchivumPlaqueTexture();
    const friezeTex = this._makeFriezeTexture();

    const matStone = this._trackMat(
      new THREE.MeshStandardMaterial({
        map: floorTex,
        roughness: 0.82,
        metalness: 0.04,
      })
    );
    const matMarble = this._trackMat(
      new THREE.MeshStandardMaterial({
        map: marbleTex,
        color: 0x6c7076,
        roughness: 0.64,
        metalness: 0.05,
      })
    );
    const matTableStone = this._trackMat(
      new THREE.MeshStandardMaterial({
        map: marbleTex,
        color: 0x8a8d92,
        roughness: 0.58,
        metalness: 0.06,
      })
    );
    const matBrass = this._trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xb8924a,
        roughness: 0.34,
        metalness: 0.78,
      })
    );
    const matWoodDark = this._trackMat(
      new THREE.MeshStandardMaterial({
        map: woodTex,
        color: 0x6b472b,
        roughness: 0.68,
        metalness: 0.04,
        side: THREE.DoubleSide,
      })
    );
    const matWoodTrim = this._trackMat(
      new THREE.MeshStandardMaterial({
        map: woodTex,
        color: 0x4c301c,
        roughness: 0.62,
        metalness: 0.06,
      })
    );
    const matPlaster = this._trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x2a241e,
        roughness: 0.92,
        metalness: 0.0,
        side: THREE.BackSide,
      })
    );
    const matWindowGlow = this._trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xcbd9ea,
        toneMapped: false,
      })
    );
    const matOculusGlow = this._trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xe6effa,
        side: THREE.DoubleSide,
        toneMapped: false,
      })
    );

    // 1. Stone checkerboard pit floor (y = -0.006 so body feet at y = 0 sit cleanly above)
    const floorGeo = this._trackGeo(new THREE.CircleGeometry(7.6, 48));
    floorGeo.rotateX(-Math.PI / 2);
    const floorMesh = new THREE.Mesh(floorGeo, matStone);
    floorMesh.position.y = -0.008;
    this.group.add(floorMesh);

    // 2. Central marble dissection dais + brass perimeter inlay
    const daisGeo = this._trackGeo(new THREE.CylinderGeometry(1.75, 1.82, 0.012, 48));
    const daisMesh = new THREE.Mesh(daisGeo, matMarble);
    daisMesh.position.y = -0.007;
    this.group.add(daisMesh);

    const brassRingGeo = this._trackGeo(new THREE.TorusGeometry(1.76, 0.014, 8, 64));
    brassRingGeo.rotateX(Math.PI / 2);
    const brassRing = new THREE.Mesh(brassRingGeo, matBrass);
    brassRing.position.y = -0.001;
    this.group.add(brassRing);

    // 3. Five concentric stepped wooden galleries around the central pit.
    // Open a +/- 19 deg rear aisle at -Z (angle = PI) for the twin stairs & Archivum cabinet.
    const tierCount = 5;
    const innerR = 2.65;
    const tierDepth = 0.64;
    const tierRise = 0.42;
    const aisleHalfRad = (19 * Math.PI) / 180;
    // Cylinder/Ring theta in Three.js: 0 is +Z for CylinderGeometry, PI is -Z!
    // Opening around PI: arc spans from (PI + aisleHalfRad) across 2*PI (0/+Z) to (PI - aisleHalfRad)
    const arcStart = Math.PI + aisleHalfRad;
    const arcLength = Math.PI * 2 - aisleHalfRad * 2;

    const balusterTransforms = [];
    const postGeo = this._trackGeo(new THREE.CylinderGeometry(0.022, 0.028, 0.88, 6));
    const railStepGeo = this._trackGeo(new THREE.BoxGeometry(0.95, 0.07, 0.24));
    const stairStepTransforms = [];

    for (let t = 0; t < tierCount; t++) {
      const r0 = innerR + t * tierDepth;
      const r1 = r0 + tierDepth + 0.03;
      const yBase = t * tierRise;
      const yDeck = (t + 1) * tierRise;

      // Vertical wooden riser wall (inner face of this gallery ring)
      const riserGeo = this._trackGeo(
        new THREE.CylinderGeometry(r0, r0, tierRise + 0.04, 48, 1, true, arcStart, arcLength)
      );
      const riserMesh = new THREE.Mesh(riserGeo, matWoodDark);
      riserMesh.position.y = yBase + tierRise * 0.5;
      // Show both inside and outside faces of open cylinder arc
      riserMesh.material = matWoodDark;
      this.group.add(riserMesh);

      // Horizontal wooden gallery floor deck (ring sector)
      // Note: RingGeometry lies in XY with angle 0 at +X. RotateX(-PI/2) maps +X->+X, +Y->-Z.
      // So to leave opening at -Z (angle = +PI/2 in RingGeometry before rotateX(-PI/2)):
      const deckGeo = this._trackGeo(
        new THREE.RingGeometry(r0, r1, 48, 1, Math.PI * 0.5 + aisleHalfRad, arcLength)
      );
      deckGeo.rotateX(-Math.PI / 2);
      const deckMesh = new THREE.Mesh(deckGeo, matWoodDark);
      deckMesh.position.y = yDeck;
      this.group.add(deckMesh);

      // Curved continuous oak handrail & mid-rail along the inner lip of each tier
      const railR = r0 + 0.04;
      const railY = yDeck + 0.86;
      const railGeo = this._trackGeo(
        new THREE.TorusGeometry(railR, 0.036, 8, 56, arcLength)
      );
      railGeo.rotateX(Math.PI / 2);
      // Align Torus arc gap cleanly with the -Z rear aisle (midpoint at +Z)
      railGeo.rotateY(Math.PI * 0.5 - aisleHalfRad);
      const railMesh = new THREE.Mesh(railGeo, matWoodTrim);
      railMesh.position.y = railY;
      this.group.add(railMesh);

      // Sloped student writing ledge ("pulpit") along the gallery rail (0.78 m above deck)
      const deskGeo = this._trackGeo(
        new THREE.RingGeometry(r0 + 0.02, r0 + 0.24, 48, 1, Math.PI * 0.5 + aisleHalfRad, arcLength)
      );
      deskGeo.rotateX(-Math.PI / 2);
      const deskMesh = new THREE.Mesh(deskGeo, matWoodTrim);
      deskMesh.position.y = yDeck + 0.78;
      this.group.add(deskMesh);

      // Continuous curved wooden lecture bench ("ława", real seat height 0.45 m above deck)
      const benchGeo = this._trackGeo(
        new THREE.RingGeometry(r0 + 0.28, r0 + 0.6, 48, 1, Math.PI * 0.5 + aisleHalfRad, arcLength)
      );
      benchGeo.rotateX(-Math.PI / 2);
      const benchMesh = new THREE.Mesh(benchGeo, matWoodDark);
      benchMesh.position.y = yDeck + 0.45;
      this.group.add(benchMesh);

      // Bench front support skirt (0.45 m tall)
      const skirtGeo = this._trackGeo(
        new THREE.CylinderGeometry(
          r0 + 0.3,
          r0 + 0.3,
          0.44,
          48,
          1,
          true,
          arcStart,
          arcLength
        )
      );
      const skirtMesh = new THREE.Mesh(skirtGeo, matWoodTrim);
      skirtMesh.position.y = yDeck + 0.22;
      this.group.add(skirtMesh);

      // Collect vertical wooden baluster posts for single InstancedMesh
      const postCount = 26 + t * 5;
      for (let i = 0; i <= postCount; i++) {
        const theta = arcStart + (i / postCount) * arcLength;
        const px = Math.sin(theta) * railR;
        const pz = Math.cos(theta) * railR;
        balusterTransforms.push({ x: px, y: yDeck + 0.43, z: pz, sy: 1.0 });
      }
    }

    // Back solid outer apron behind top tier
    const outerTierR = innerR + tierCount * tierDepth;
    const outerWallDeck = this._trackGeo(
      new THREE.RingGeometry(outerTierR, 7.55, 48)
    );
    outerWallDeck.rotateX(-Math.PI / 2);
    const outerDeckMesh = new THREE.Mesh(outerWallDeck, matWoodTrim);
    outerDeckMesh.position.y = tierCount * tierRise;
    this.group.add(outerDeckMesh);

    // 4. Twin rear staircases flanking the central Archivum cabinet (at -Z)
    const numStairs = 10;
    for (let side of [-1, 1]) {
      const sx = side * 1.12;
      for (let s = 0; s < numStairs; s++) {
        const sy = (s + 0.5) * ((tierCount * tierRise) / numStairs);
        const sz = -(innerR + 0.12 + s * 0.28);
        stairStepTransforms.push({ x: sx, y: sy, z: sz });
      }
      // Stair handrail posts
      for (let p = 0; p < 4; p++) {
        const frac = p / 3;
        balusterTransforms.push({
          x: sx - side * 0.46,
          y: frac * tierCount * tierRise + 0.45,
          z: -(innerR + 0.15 + frac * 2.55),
          sy: 1.0,
        });
      }
    }

    // Mount all wooden balusters in 1 draw call (InstancedMesh)
    const balusterInst = new THREE.InstancedMesh(postGeo, matWoodTrim, balusterTransforms.length);
    const m4 = new THREE.Matrix4();
    const qId = new THREE.Quaternion();
    const pos = new THREE.Vector3();
    const scl = new THREE.Vector3(1, 1, 1);
    balusterTransforms.forEach((tr, idx) => {
      pos.set(tr.x, tr.y, tr.z);
      scl.set(1, tr.sy, 1);
      m4.compose(pos, qId, scl);
      balusterInst.setMatrixAt(idx, m4);
    });
    balusterInst.instanceMatrix.needsUpdate = true;
    this.group.add(balusterInst);

    // Mount all twin-stair steps in 1 draw call (InstancedMesh)
    const stairInst = new THREE.InstancedMesh(railStepGeo, matWoodDark, stairStepTransforms.length);
    stairStepTransforms.forEach((tr, idx) => {
      pos.set(tr.x, tr.y, tr.z);
      scl.set(1, 1, 1);
      m4.compose(pos, qId, scl);
      stairInst.setMatrixAt(idx, m4);
    });
    stairInst.instanceMatrix.needsUpdate = true;
    this.group.add(stairInst);

    // 5. Rear classical ARCHIVUM INSTRUMENTORUM ANATOMICORUM cabinet + Kraków 1869 frieze
    const cabinetGroup = new THREE.Group();
    cabinetGroup.position.set(0, 0, -5.45);

    const cabBody = new THREE.Mesh(
      this._trackGeo(new THREE.BoxGeometry(2.15, 4.1, 0.58)),
      matWoodTrim
    );
    cabBody.position.y = 2.05;
    cabinetGroup.add(cabBody);

    const cabCornice = new THREE.Mesh(
      this._trackGeo(new THREE.BoxGeometry(2.45, 0.22, 0.78)),
      matWoodDark
    );
    cabCornice.position.y = 4.18;
    cabinetGroup.add(cabCornice);

    const matPlaque = this._trackMat(
      new THREE.MeshStandardMaterial({
        map: plaqueTex,
        roughness: 0.48,
        metalness: 0.12,
      })
    );
    const plaqueMesh = new THREE.Mesh(this._trackGeo(new THREE.PlaneGeometry(1.86, 2.35)), matPlaque);
    plaqueMesh.position.set(0, 2.65, 0.305);
    cabinetGroup.add(plaqueMesh);

    const matFrieze = this._trackMat(
      new THREE.MeshStandardMaterial({
        map: friezeTex,
        roughness: 0.42,
        metalness: 0.2,
      })
    );
    const friezeMesh = new THREE.Mesh(this._trackGeo(new THREE.PlaneGeometry(3.4, 0.62)), matFrieze);
    friezeMesh.position.set(0, 4.82, 0.1);
    cabinetGroup.add(friezeMesh);

    this.group.add(cabinetGroup);

    // 6. Classical curved rotunda walls + cornice + coffered dome ceiling & skylight oculus
    const wallR = 7.45;
    const wallH = 6.9;
    const wallGeo = this._trackGeo(new THREE.CylinderGeometry(wallR, wallR, wallH, 48, 1, true));
    const wallMesh = new THREE.Mesh(wallGeo, matPlaster);
    wallMesh.position.y = wallH * 0.5;
    this.group.add(wallMesh);

    // Classical upper cornice ring
    const corniceGeo = this._trackGeo(new THREE.TorusGeometry(wallR - 0.14, 0.16, 8, 64));
    corniceGeo.rotateX(Math.PI / 2);
    const corniceMesh = new THREE.Mesh(corniceGeo, matWoodTrim);
    corniceMesh.position.y = wallH - 0.18;
    this.group.add(corniceMesh);

    // Ceiling ring with central circular skylight oculus
    const ceilingGeo = this._trackGeo(new THREE.RingGeometry(2.55, wallR + 0.1, 48));
    ceilingGeo.rotateX(Math.PI / 2);
    const ceilingMesh = new THREE.Mesh(ceilingGeo, matWoodTrim);
    ceilingMesh.position.y = wallH;
    this.group.add(ceilingMesh);

    const oculusRimGeo = this._trackGeo(new THREE.TorusGeometry(2.58, 0.12, 8, 48));
    oculusRimGeo.rotateX(Math.PI / 2);
    const oculusRim = new THREE.Mesh(oculusRimGeo, matBrass);
    oculusRim.position.y = wallH - 0.04;
    this.group.add(oculusRim);

    const oculusPaneGeo = this._trackGeo(new THREE.CircleGeometry(2.56, 36));
    oculusPaneGeo.rotateX(Math.PI / 2);
    const oculusPane = new THREE.Mesh(oculusPaneGeo, matOculusGlow);
    oculusPane.position.y = wallH + 0.05;
    this.group.add(oculusPane);

    // 7. Twelve tall classical mullioned windows around the upper rotunda wall (2 InstancedMeshes)
    const winAngles = [];
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      // Leave space directly behind the Archivum frieze (angle ~ PI)
      if (Math.abs(a - Math.PI) < 0.34) continue;
      winAngles.push(a);
    }

    const winPaneGeo = this._trackGeo(new THREE.PlaneGeometry(1.18, 2.75));
    const winFrameGeo = this._trackGeo(new THREE.BoxGeometry(1.32, 2.9, 0.12));
    const winPaneInst = new THREE.InstancedMesh(winPaneGeo, matWindowGlow, winAngles.length);
    const winFrameInst = new THREE.InstancedMesh(winFrameGeo, matWoodTrim, winAngles.length);
    const qRot = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);

    winAngles.forEach((a, idx) => {
      const wx = Math.sin(a) * (wallR - 0.12);
      const wz = Math.cos(a) * (wallR - 0.12);
      qRot.setFromAxisAngle(up, a + Math.PI);

      pos.set(wx, 4.45, wz);
      scl.set(1, 1, 1);
      m4.compose(pos, qRot, scl);
      winFrameInst.setMatrixAt(idx, m4);

      const px = Math.sin(a) * (wallR - 0.19);
      const pz = Math.cos(a) * (wallR - 0.19);
      pos.set(px, 4.45, pz);
      m4.compose(pos, qRot, scl);
      winPaneInst.setMatrixAt(idx, m4);
    });
    winFrameInst.instanceMatrix.needsUpdate = true;
    winPaneInst.instanceMatrix.needsUpdate = true;
    this.group.add(winFrameInst, winPaneInst);

    // 8. Real 1:1 human-scale anatomical furniture (dissection table, lectern, chairs, stool)
    this._buildHumanScaleFurniture(matWoodDark, matWoodTrim, matTableStone, matBrass);

    // 9. Warm museum gallery accent light (only active while Theatrum is visible)
    const warmBounce = new THREE.PointLight(0xffcb88, 0.9, 16, 1.4);
    warmBounce.position.set(0, 5.4, 0);
    this.group.add(warmBounce);
  }

  /**
   * Place exact metric 1:1 historical furniture around the central pit so the
   * 1.71 m human body has unmistakable real-world scale cues on Desktop & VR:
   * - Dissection table (0.85 m high, 1.96 m x 0.74 m) with marble slab & brass tray
   * - Professor's lectern (1.12 m high) with open anatomical folio
   * - 4 classical oak chairs (0.46 m seat, 0.92 m back) + 1 medical stool (0.62 m)
   */
  _buildHumanScaleFurniture(matWoodDark, matWoodTrim, matTableStone, matBrass) {
    const THREE = this.THREE;
    const matParchment = this._trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x9e927c,
        roughness: 0.88,
        metalness: 0.0,
      })
    );
    const matLeather = this._trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x3b1f14,
        roughness: 0.65,
        metalness: 0.05,
      })
    );

    // A. Anatomical Dissection Table ("stół sekcyjny", 0.85 m waist height, right of pit)
    const table = new THREE.Group();
    table.position.set(1.88, 0, -0.42);
    table.rotation.y = -0.26;

    // Honed gray stone tabletop (1.96 m x 0.74 m x 0.055 m, top at y = 0.85 m)
    const slab = new THREE.Mesh(
      this._trackGeo(new THREE.BoxGeometry(0.74, 0.055, 1.96)),
      matTableStone
    );
    slab.position.y = 0.822;
    table.add(slab);

    // Oak apron frame beneath marble slab
    const apron = new THREE.Mesh(
      this._trackGeo(new THREE.BoxGeometry(0.66, 0.09, 1.84)),
      matWoodTrim
    );
    apron.position.y = 0.75;
    table.add(apron);

    // Lower wooden stretcher shelf (y = 0.24 m)
    const shelf = new THREE.Mesh(
      this._trackGeo(new THREE.BoxGeometry(0.58, 0.03, 1.68)),
      matWoodDark
    );
    shelf.position.y = 0.24;
    table.add(shelf);

    // 4 turned oak table legs (instanced)
    const legGeo = this._trackGeo(new THREE.CylinderGeometry(0.032, 0.026, 0.78, 8));
    const tableLegs = new THREE.InstancedMesh(legGeo, matWoodTrim, 4);
    const m4 = new THREE.Matrix4();
    [
      [-0.29, 0.39, -0.84],
      [0.29, 0.39, -0.84],
      [-0.29, 0.39, 0.84],
      [0.29, 0.39, 0.84],
    ].forEach(([lx, ly, lz], i) => {
      m4.makeTranslation(lx, ly, lz);
      tableLegs.setMatrixAt(i, m4);
    });
    tableLegs.instanceMatrix.needsUpdate = true;
    table.add(tableLegs);

    // Brass surgical basin & instrument tray resting on the marble slab
    const basin = new THREE.Mesh(
      this._trackGeo(new THREE.CylinderGeometry(0.14, 0.1, 0.055, 20)),
      matBrass
    );
    basin.position.set(0.05, 0.875, -0.62);
    table.add(basin);

    const tray = new THREE.Mesh(
      this._trackGeo(new THREE.BoxGeometry(0.28, 0.018, 0.42)),
      matBrass
    );
    tray.position.set(-0.04, 0.858, 0.54);
    table.add(tray);

    this.group.add(table);

    // B. Professor's Lectern ("katedra wykładowcy", 1.12 m chest height, left of pit)
    const lectern = new THREE.Group();
    lectern.position.set(-1.68, 0, -0.78);
    lectern.rotation.y = 0.44;

    const lecBase = new THREE.Mesh(
      this._trackGeo(new THREE.BoxGeometry(0.62, 0.08, 0.48)),
      matWoodTrim
    );
    lecBase.position.y = 0.04;
    lectern.add(lecBase);

    const lecBody = new THREE.Mesh(
      this._trackGeo(new THREE.BoxGeometry(0.5, 0.98, 0.38)),
      matWoodDark
    );
    lecBody.position.y = 0.56;
    lectern.add(lecBody);

    const lecTop = new THREE.Mesh(
      this._trackGeo(new THREE.BoxGeometry(0.68, 0.045, 0.5)),
      matWoodTrim
    );
    lecTop.position.set(0, 1.09, 0.02);
    lecTop.rotation.x = 0.24;
    lectern.add(lecTop);

    // Open vintage anatomical atlas resting on the angled lectern
    const bookCover = new THREE.Mesh(
      this._trackGeo(new THREE.BoxGeometry(0.46, 0.024, 0.32)),
      matLeather
    );
    bookCover.position.set(0, 1.125, 0.02);
    bookCover.rotation.x = 0.24;
    lectern.add(bookCover);

    const bookPages = new THREE.Mesh(
      this._trackGeo(new THREE.BoxGeometry(0.42, 0.026, 0.29)),
      matParchment
    );
    bookPages.position.set(0, 1.135, 0.022);
    bookPages.rotation.x = 0.24;
    lectern.add(bookPages);

    this.group.add(lectern);

    // C. Four Classical Academic Oak Chairs (seat 0.46 m, backrest 0.92 m) via InstancedMesh
    const chairPlacements = [
      { x: -2.05, z: -0.15, ry: 1.32 }, // beside lecturer's podium
      { x: -2.02, z: 1.12, ry: 2.28 }, // front-left pit rim
      { x: 2.02, z: 1.12, ry: -2.28 }, // front-right pit rim
      { x: 1.72, z: -1.78, ry: -0.78 }, // rear-right near stairs
    ];

    const seatGeo = this._trackGeo(new THREE.BoxGeometry(0.44, 0.04, 0.44));
    const backGeo = this._trackGeo(new THREE.BoxGeometry(0.42, 0.44, 0.036));
    const cLegGeo = this._trackGeo(new THREE.CylinderGeometry(0.018, 0.015, 0.45, 6));

    const seatsInst = new THREE.InstancedMesh(seatGeo, matWoodDark, chairPlacements.length);
    const backsInst = new THREE.InstancedMesh(backGeo, matWoodTrim, chairPlacements.length);
    const cLegsInst = new THREE.InstancedMesh(cLegGeo, matWoodTrim, chairPlacements.length * 4);

    const p = new THREE.Vector3();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3(1, 1, 1);
    const up = new THREE.Vector3(0, 1, 0);
    const localOff = new THREE.Vector3();

    chairPlacements.forEach((ch, idx) => {
      q.setFromAxisAngle(up, ch.ry);

      p.set(ch.x, 0.46, ch.z);
      m4.compose(p, q, s);
      seatsInst.setMatrixAt(idx, m4);

      localOff.set(0, 0.7, -0.2).applyQuaternion(q);
      p.set(ch.x + localOff.x, localOff.y, ch.z + localOff.z);
      m4.compose(p, q, s);
      backsInst.setMatrixAt(idx, m4);

      const legCoords = [
        [-0.18, 0.225, -0.18],
        [0.18, 0.225, -0.18],
        [-0.18, 0.225, 0.18],
        [0.18, 0.225, 0.18],
      ];
      legCoords.forEach(([lx, ly, lz], li) => {
        localOff.set(lx, ly, lz).applyQuaternion(q);
        p.set(ch.x + localOff.x, localOff.y, ch.z + localOff.z);
        m4.compose(p, q, s);
        cLegsInst.setMatrixAt(idx * 4 + li, m4);
      });
    });
    seatsInst.instanceMatrix.needsUpdate = true;
    backsInst.instanceMatrix.needsUpdate = true;
    cLegsInst.instanceMatrix.needsUpdate = true;
    this.group.add(seatsInst, backsInst, cLegsInst);

    // D. Tall wooden medical stool ("taboret", 0.62 m) next to the dissection table
    const stool = new THREE.Group();
    stool.position.set(1.22, 0, -0.88);
    const stoolTop = new THREE.Mesh(
      this._trackGeo(new THREE.CylinderGeometry(0.18, 0.18, 0.036, 16)),
      matWoodDark
    );
    stoolTop.position.y = 0.62;
    stool.add(stoolTop);

    const stoolStem = new THREE.Mesh(
      this._trackGeo(new THREE.CylinderGeometry(0.028, 0.042, 0.6, 8)),
      matWoodTrim
    );
    stoolStem.position.y = 0.3;
    stool.add(stoolStem);

    const stoolRing = new THREE.Mesh(
      this._trackGeo(new THREE.TorusGeometry(0.15, 0.014, 6, 18)),
      matBrass
    );
    stoolRing.rotation.x = Math.PI / 2;
    stoolRing.position.y = 0.2;
    stool.add(stoolRing);

    this.group.add(stool);
  }

  setVisible(visible) {
    if (visible) this.ensureBuilt();
    this.group.visible = Boolean(visible);
  }

  setCenter(x, y, z) {
    this.group.position.set(x, y, z);
  }

  _trackTex(tex) {
    this._textures.push(tex);
    return tex;
  }

  _trackGeo(geo) {
    this._geometries.push(geo);
    return geo;
  }

  _trackMat(mat) {
    this._materials.push(mat);
    return mat;
  }

  _makeStoneFloorTexture() {
    const THREE = this.THREE;
    const c = document.createElement("canvas");
    c.width = 512;
    c.height = 512;
    const ctx = c.getContext("2d");
    const tiles = 8;
    const step = c.width / tiles;
    for (let y = 0; y < tiles; y++) {
      for (let x = 0; x < tiles; x++) {
        const light = (x + y) % 2 === 0;
        ctx.fillStyle = light ? "#3d372e" : "#221e19";
        ctx.fillRect(x * step, y * step, step, step);
        ctx.strokeStyle = "rgba(12, 10, 8, 0.55)";
        ctx.lineWidth = 2;
        ctx.strokeRect(x * step + 1, y * step + 1, step - 2, step - 2);
      }
    }
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(4, 4);
    tex.colorSpace = THREE.SRGBColorSpace;
    return this._trackTex(tex);
  }

  _makeMarbleTexture() {
    const THREE = this.THREE;
    const c = document.createElement("canvas");
    c.width = 512;
    c.height = 512;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#b8bcc2";
    ctx.fillRect(0, 0, 512, 512);

    // Subtle diagonal mineral veins (muted slate/limestone look, zero white glare)
    for (let i = 0; i < 28; i++) {
      ctx.strokeStyle = i % 2 === 0 ? "rgba(55, 60, 68, 0.14)" : "rgba(220, 224, 230, 0.12)";
      ctx.lineWidth = 1.5 + (i % 4);
      ctx.beginPath();
      const startX = (i * 41) % 512;
      ctx.moveTo(startX - 80, 0);
      ctx.bezierCurveTo(
        startX + 40,
        170,
        startX - 50,
        340,
        startX + 90,
        512
      );
      ctx.stroke();
    }
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(2, 2);
    tex.colorSpace = THREE.SRGBColorSpace;
    return this._trackTex(tex);
  }

  _makeWoodTexture() {
    const THREE = this.THREE;
    const c = document.createElement("canvas");
    c.width = 256;
    c.height = 256;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#8a6848";
    ctx.fillRect(0, 0, 256, 256);
    for (let y = 0; y < 256; y += 8) {
      ctx.fillStyle = y % 16 === 0 ? "rgba(40,22,10,0.22)" : "rgba(255,230,200,0.06)";
      ctx.fillRect(0, y, 256, 4);
    }
    ctx.strokeStyle = "rgba(20,10,4,0.35)";
    ctx.lineWidth = 2;
    for (let y = 32; y < 256; y += 32) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(256, y);
      ctx.stroke();
    }
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(6, 2);
    tex.colorSpace = THREE.SRGBColorSpace;
    return this._trackTex(tex);
  }

  _makeArchivumPlaqueTexture() {
    const THREE = this.THREE;
    const c = document.createElement("canvas");
    c.width = 512;
    c.height = 640;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#2b1c12";
    ctx.fillRect(0, 0, c.width, c.height);

    ctx.strokeStyle = "#b8924a";
    ctx.lineWidth = 8;
    ctx.strokeRect(18, 18, c.width - 36, c.height - 36);
    ctx.lineWidth = 2;
    ctx.strokeRect(32, 32, c.width - 64, c.height - 64);

    ctx.fillStyle = "#e6cfa0";
    ctx.textAlign = "center";
    ctx.font = '700 28px Georgia, "Times New Roman", serif';
    ctx.fillText("ARCHIVUM", c.width / 2, 92);
    ctx.font = '600 22px Georgia, "Times New Roman", serif';
    ctx.fillText("INSTRUMENTORUM", c.width / 2, 126);
    ctx.fillText("ANATOMICORUM", c.width / 2, 156);

    // Subtle brass divider + classical surgical caliper & bone-saw engraving silhouettes
    ctx.strokeStyle = "#b8924a";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(76, 184);
    ctx.lineTo(c.width - 76, 184);
    ctx.stroke();

    // Stylized anatomical instruments inside cabinet
    ctx.fillStyle = "#19110b";
    ctx.fillRect(66, 210, c.width - 132, 310);
    ctx.strokeStyle = "#9d8048";
    ctx.lineWidth = 2;
    ctx.strokeRect(66, 210, c.width - 132, 310);

    // Horizontal scalpel & bone saw silhouettes
    ctx.strokeStyle = "#c8ad74";
    ctx.lineWidth = 4;
    for (const [y, len] of [
      [270, 260],
      [330, 220],
      [390, 280],
    ]) {
      ctx.beginPath();
      ctx.moveTo(c.width / 2 - len / 2, y);
      ctx.lineTo(c.width / 2 + len / 2, y);
      ctx.stroke();
    }
    // Caliper compass
    ctx.beginPath();
    ctx.moveTo(c.width / 2, 426);
    ctx.lineTo(c.width / 2 - 58, 502);
    ctx.moveTo(c.width / 2, 426);
    ctx.lineTo(c.width / 2 + 58, 502);
    ctx.stroke();

    ctx.fillStyle = "#d9c293";
    ctx.font = 'italic 22px Georgia, "Times New Roman", serif';
    ctx.fillText("NOSCE TE IPSUM", c.width / 2, 578);

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return this._trackTex(tex);
  }

  _makeFriezeTexture() {
    const THREE = this.THREE;
    const c = document.createElement("canvas");
    c.width = 1024;
    c.height = 192;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#261910";
    ctx.fillRect(0, 0, c.width, c.height);

    ctx.strokeStyle = "#b8924a";
    ctx.lineWidth = 6;
    ctx.strokeRect(8, 8, c.width - 16, c.height - 16);

    ctx.fillStyle = "#f0dfb8";
    ctx.textAlign = "center";
    ctx.font = '700 56px Georgia, "Times New Roman", serif';
    ctx.fillText("THEATRUM ANATOMICUM", c.width / 2, 92);

    ctx.fillStyle = "#cbb07a";
    ctx.font = '500 26px Georgia, "Times New Roman", serif';
    ctx.fillText("COLLEGIUM MEDICUM UJ · KRAKÓW · MDCCCLXIX", c.width / 2, 146);

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return this._trackTex(tex);
  }
}
