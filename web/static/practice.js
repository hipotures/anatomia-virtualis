const labels = {
  en: { hint: "Hint", show: "Show me", retry: "Try again", next: "Continue", skip: "Skip",
    undo: "Undo", done: "Finish", correct: "Correct", miss: "Try again", summary: "Results · Select to retry",
    independent: "Independent", assisted: "With hint", shown: "Shown", skipped: "Skipped" },
  pl: { hint: "Podpowiedź", show: "Pokaż", retry: "Od nowa", next: "Dalej", skip: "Pomiń",
    undo: "Cofnij", done: "Zakończ", correct: "Dobrze", miss: "Spróbuj ponownie", summary: "Wyniki · Wybierz, aby powtórzyć",
    independent: "Samodzielnie", assisted: "Z pomocą", shown: "Pokazano", skipped: "Pominięto" },
};

// The player clock stops advancing the playlist while a task owns the scene.
export class Practice {
  constructor(player) {
    this.player = player;
    this.host = player.host;
    this.scene = this.host.scene;
    this.lesson = player.pack.lesson;
    this.lang = player.run.lang;
    this.labels = labels[this.lang];
    this.ids = [...this.lesson.checkpoints, "transfer"];
    this.results = player.run.results = {};
    this.host.connectPractice(this);
  }

  prompt(id) {
    const task = this.lesson.tasks[id];
    if (!task) return null;
    const [title, body] = task[this.lang];
    return { title, body };
  }

  open(id) {
    if (!this.lesson.checkpoints.includes(id)) return false;
    this.id = this.replaying === "transfer" ? "transfer" : id;
    this.player.phase = "checkpoint";
    this.help = null;
    this.reset();
    return true;
  }

  reset() {
    this.release();
    this.motion = null;
    this.traceStart = null;
    if (this.id === "wrist") this.host.frame(this.host.current.camera, 1);
    this.solved = false;
    this.scene.history.clear();
    this.scene.state.hiddenIds.clear();
    this.highlight(null);
    this.draw();
  }

  highlight(id) {
    this.scene.state.selectedId = id;
    this.scene.applyVisibilityAndHighlights();
  }

  draw(message = "") {
    const task = this.lesson.tasks[this.id];
    const text = this.prompt(this.id);
    if (message) text.title += " · " + message;
    if (this.help === "assisted" && !this.solved) text.body = task[this.lang][2];
    const actions = this.solved ? ["retry","next"] : ["hint","show","retry","skip"];
    if (this.id === "peel" && this.scene.history.canUndo()) actions.unshift("undo");
    this.display(text, this.motion ? [] : actions.map(key => [key, this.labels[key]]));
  }

  display(text, actions) {
    this.host.caption = text;
    this.host.overlay.update(this.host.captionText(), this.host.current.view);
    this.host.show(1);
    this.host.practiceInput.buttons(actions);
  }

  summary() {
    this.player.phase = "summary";
    this.release();
    this.motion = null;
    this.display({ title: this.labels.summary, body: "" }, [
      ...this.ids.map(id => [id, this.prompt(id).title + " · " + this.labels[this.results[id]]]),
      ["done", this.labels.done],
    ]);
  }

  action(key) {
    const p = this.player;
    if (!p.running || p.paused || this.motion) return;
    if (p.phase === "summary") {
      if (key === "done") return p.stop("complete");
      if (!this.ids.includes(key)) return;
      this.replaying = key;
      this.host.practiceInput.buttons([]);
      const index = p.plan.findIndex(s => s.id === (key === "transfer" ? "question" : key));
      this.host.previous = this.host.current = null;
      p.enter(index, p.clock());
      return;
    }
    if (p.phase !== "checkpoint") return;
    this.release();
    if (key === "retry") return this.reset();
    if (key === "undo" && this.id === "peel") {
      this.scene.undo();
      this.solved = false;
      this.highlight(null);
    }
    if (key === "hint") this.help ||= "assisted";
    if (key === "show") {
      this.help = "shown";
      this.reset();
      if (this.id === "peel") {
        this.host.actionIndex = -1;
        return this.animate("brush", 2);
      }
      return this.success(this.target());
    }
    if (key === "skip" || (key === "next" && this.solved)) {
      this.traceStart = null;
      this.results[this.id] = this.solved ? this.help || "independent" : "skipped";
      this.host.practiceInput.buttons([]);
      if (this.id === "question" && !this.replaying) {
        this.highlight(null);
        this.help = null;
        return this.animate("turn", 2);
      }
      p.phase = "outro";
      p.since = p.clock();
      return;
    }
    this.draw();
  }

  target() {
    return this.player.pack.targets.get(this.lesson.tasks[this.id].target);
  }

  pick(hit, down) {
    const p = this.player;
    if (p.paused || p.phase !== "checkpoint" || this.motion || this.solved) return;
    const id = hit?.structureId;
    if (this.id !== "peel") {
      if (!down) return;
      if (id === this.target()) return this.success(id);
      if (this.id === "wrist" && this.scene.structuresById?.get(id)?.za_name === "Ulnar artery.l") {
        this.help ||= "assisted";
      }
      this.highlight(id ?? null);
      return this.animate("miss", 0.55);
    }
    if (down) {
      this.scene.beginPeelStroke();
      this.stroke = true;
    }
    if (!this.stroke || !hit?.point) return;
    const point = this.scene.pivotGroup.worldToLocal(hit.point.clone());
    if (point.x < 0.01 || point.x > 0.2 || point.y < 1.21 || point.y > 1.41) return;
    if (this.player.pack.groups.get("ribs").includes(id)) {
      if (this.scene.state.hiddenIds.size) this.success(id);
    } else if (this.player.pack.groups.get("muscles").includes(id)) {
      this.scene.stepPeelStroke(id);
    }
  }

  release() {
    if (!this.stroke) return;
    this.stroke = false;
    const changed = this.scene.endPeelStroke();
    const id = changed ? this.exposed() : null;
    if (id != null) this.success(id);
    else this.draw(changed ? "" : this.labels.miss);
  }

  exposed() {
    const ribs = this.player.pack.groups.get("ribs");
    const ray = this.host.ray;
    ray.ray.direction.set(0, -1, 0);
    for (const y of [1.33,1.31,1.29,1.27,1.25,1.35]) {
      for (const x of [0.085,0.055,0.12]) {
        ray.ray.origin.set(x, y, 0.38).applyMatrix4(this.scene.pivotGroup.matrixWorld);
        const id = this.scene.pickWithRay(ray)?.structureId;
        if (ribs.includes(id)) return id;
      }
    }
    return null;
  }

  success(id) {
    if (this.stroke) this.scene.endPeelStroke();
    this.stroke = false;
    this.solved = true;
    if (this.id === "wrist") this.traceStart = this.player.clock();
    this.highlight(id);
    this.draw(this.labels[this.help === "shown" ? "shown" : "correct"]);
  }

  animate(kind, duration) {
    this.motion = { kind, duration };
    this.player.since = this.player.clock();
    this.draw(kind === "miss" ? this.labels.miss : "");
    if (kind === "turn") this.host.show(0);
  }

  tick(sec) {
    if (this.traceStart != null) {
      const t = Math.min(1, (this.player.clock() - this.traceStart) / 2_000);
      const camera = this.host.current.camera;
      const center = [...camera.center];
      const artery = this.scene.structuresById.get(this.target());
      center[1] += (artery.centroid[1] - center[1]) * t*t*(3-2*t);
      this.host.frame({ ...camera, center }, 1);
      if (t === 1) this.traceStart = null;
    }
    if (!this.motion) return;
    const { kind, duration } = this.motion;
    const t = Math.min(1, sec / duration);
    if (kind === "brush") this.host.brush(t);
    if (kind === "turn") {
      const camera = this.player.scene.camera;
      this.host.frame({ ...camera, yawDeg: camera.yawDeg + this.lesson.transferDeg * t*t*(3-2*t) }, 1);
    }
    if (t < 1) return;
    this.motion = null;
    if (kind === "turn") {
      this.id = "transfer";
      this.host.current = this.rotated(this.player.scene);
      this.reset();
    } else if (kind === "brush") {
      const id = this.exposed();
      if (id != null) this.success(id);
      else this.draw(this.labels.miss);
    } else {
      this.highlight(null);
      this.draw(this.labels.miss);
    }
  }

  rotated(scene) {
    return { ...scene, camera: { ...scene.camera, yawDeg: scene.camera.yawDeg + this.lesson.transferDeg } };
  }
}
