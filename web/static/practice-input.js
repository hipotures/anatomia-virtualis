// Route only fresh pointer presses or XR select events to the foreground lesson.
export class PracticeInput {
  constructor(host, practice) {
    this.host = host;
    this.practice = practice;
    this.events = new AbortController();
    const options = { signal: this.events.signal };
    this.container = document.getElementById("practice-actions");
    if (host.vr) {
      this.session = host.scene.sceneEl.renderer.xr.getSession();
      this.session.addEventListener("selectstart", event => {
        if (this.source || !this.actions?.length || practice.player.paused) return;
        this.source = event.inputSource;
        this.aim(event.frame, this.source, true);
      }, options);
      this.session.addEventListener("selectend", event => {
        if (this.source === event.inputSource) this.release();
      }, options);
      const T = host.scene.THREE;
      this.ray = new T.Raycaster();
      this.canvas = document.createElement("canvas");
      this.canvas.width = 1600;
      const map = new T.CanvasTexture(this.canvas);
      map.colorSpace = T.SRGBColorSpace;
      this.panel = new T.Mesh(new T.PlaneGeometry(), new T.MeshBasicMaterial({
        map, depthTest: false, depthWrite: false, transparent: true, toneMapped: false,
      }));
      this.panel.renderOrder = 202;
      this.panel.position.set(0, 0.52, -1.2);
      host.overlay.group.add(this.panel);
      this.panel.visible = false;
      this.cursors = new Map();
      return;
    }
    const screen = document.getElementById("watch-screen");
    const pick = (event, down) => {
      const scene = host.scene;
      scene._pickAtClientPos(event.clientX, event.clientY);
      practice.pick(scene.lastHit, down);
    };
    // Touch adjustment can redirect a vessel hit to a nearby button.
    const buttonAt = event => document.elementFromPoint(event.clientX, event.clientY)?.closest("button");
    screen.addEventListener("pointerdown", event => {
      if (!this.actions?.length || event.button || this.source != null || buttonAt(event)) return;
      this.source = event.pointerId;
      screen.setPointerCapture(event.pointerId);
      pick(event, true);
    }, options);
    screen.addEventListener("pointermove", event => {
      if (event.pointerId === this.source && practice.stroke) pick(event, false);
    }, options);
    for (const type of ["pointerup","pointercancel","lostpointercapture"]) {
      screen.addEventListener(type, event => {
        if (event.pointerId === this.source) this.release();
      }, options);
    }
  }

  release() {
    this.source = null;
    this.practice.release();
  }

  buttons(actions) {
    this.actions = actions;
    if (!this.panel) {
      this.container.replaceChildren();
      this.container.hidden = !actions.length;
      for (const [key, label] of actions) {
        const button = document.createElement("button");
        button.className = "tm-btn";
        button.textContent = label;
        button.dataset.action = key;
        // A near miss on a thin vessel can synthesize a click on a nearby touch button.
        let pressed = false;
        button.onpointerdown = e => { pressed = document.elementFromPoint(e.clientX, e.clientY) === button; };
        button.onpointercancel = () => { pressed = false; };
        button.onclick = event => {
          if (pressed || !event.detail) this.practice.action(key);
          pressed = false;
        };
        this.container.append(button);
      }
      return;
    }
    this.panel.visible = !!actions.length;
    if (!actions.length) return;
    const summary = this.practice.player.phase === "summary";
    this.columns = summary ? 1 : actions.length;
    const rows = summary ? actions.length : 1;
    this.canvas.height = 112 * rows;
    const ctx = this.canvas.getContext("2d");
    const width = this.canvas.width / this.columns;
    ctx.textAlign = "center";
    ctx.font = "600 42px system-ui";
    actions.forEach(([, label], i) => {
      const x = i % this.columns * width, y = Math.floor(i / this.columns) * 112;
      ctx.fillStyle = "#132b41";
      ctx.fillRect(x + 4, y + 4, width - 8, 104);
      ctx.fillStyle = "#a3e4ff";
      ctx.fillText(label, x + width / 2, y + 70, width - 28);
    });
    this.panel.position.y = summary ? 0 : 0.52;
    this.panel.scale.set(1.32, 1.32 * this.canvas.height / this.canvas.width, 1);
    this.panel.material.map.needsUpdate = true;
  }

  aim(frame, source, down) {
    const scene = this.host.scene;
    const pose = frame.getPose(source.targetRaySpace, scene.sceneEl.renderer.xr.getReferenceSpace());
    if (!pose) return;
    const T = scene.THREE;
    const world = new T.Matrix4().fromArray(pose.transform.matrix).premultiply(this.host.rig.matrixWorld);
    const ray = this.ray.ray;
    ray.origin.setFromMatrixPosition(world);
    ray.direction.set(0, 0, -1).transformDirection(world);
    this.panel.updateWorldMatrix(true, false);
    const button = this.ray.intersectObject(this.panel)[0];
    const picking = down || (this.source === source && this.practice.stroke);
    const hit = !button && picking ? scene.pickWithRay(this.ray) : null;
    let dot = this.cursors.get(source);
    if (!dot) {
      dot = new T.Mesh(new T.SphereGeometry(0.006, 8, 6), new T.MeshBasicMaterial({
        color: 0x55ddff, depthTest: false, depthWrite: false, transparent: true,
      }));
      dot.renderOrder = 203;
      scene.sceneEl.object3D.add(dot);
      this.cursors.set(source, dot);
    }
    dot.visible = true;
    ray.at(button?.distance ?? hit?.distance ?? 1, dot.position);
    if (down && button) {
      const index = Math.floor(button.uv.x * this.columns) +
        Math.floor((1 - button.uv.y) * this.canvas.height / 112) * this.columns;
      if (this.actions[index]) this.practice.action(this.actions[index][0]);
    } else if (!button && picking) {
      this.practice.pick(hit, down);
    }
  }

  update() {
    if (!this.session) return;
    for (const dot of this.cursors.values()) dot.visible = false;
    const sceneEl = this.host.scene.sceneEl;
    const frame = sceneEl.frame || sceneEl.renderer.xr.getFrame?.();
    if (!frame || !this.actions?.length || this.practice.player.paused) return;
    if (this.source && !Array.from(this.session.inputSources).includes(this.source)) this.release();
    for (const source of this.session.inputSources) this.aim(frame, source, false);
  }

  dispose() {
    this.events.abort();
    this.buttons([]);
    if (!this.panel) return;
    for (const mesh of [this.panel, ...this.cursors.values()]) {
      mesh.removeFromParent();
      mesh.geometry.dispose();
      mesh.material.map?.dispose();
      mesh.material.dispose();
    }
  }
}
