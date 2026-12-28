import { Practice } from "./practice.js";
import { NullNarrationProvider } from "./narration.js";
import { PRESENTATION_MODES, visibleCaption } from "./scenario.js";

const clamp = t => Math.max(0, Math.min(1, t));

// Advance only after a rendered frame. The host owns the scene and PNG readback.
// Use a separate utterance token because a stopped provider may still call back.
export class WatchPlayer {
  constructor(pack, host, narrator, clock = () => performance.now()) {
    Object.assign(this, { pack, host, narrator, clock });
    this.running = false;
  }

  start(edition, lang, presentationMode) {
    if (this.running) return;
    if (!Object.hasOwn(this.pack.editions, edition) || !["pl", "en"].includes(lang) ||
        !PRESENTATION_MODES.includes(presentationMode)) throw new Error("Invalid watch selection");
    this.practice = null;
    if (edition === "practice") presentationMode = "text-only";
    this.provider = presentationMode === "text-only" ? new NullNarrationProvider() : this.narrator;
    this.provider.unlockFromUserGesture();
    this.plan = this.pack.editions[edition];
    this.nominalMs = 0;
    this.run = { pack: this.pack.pack, revision: this.pack.revision, edition, lang, presentationMode,
      status: "preparing", shots: [] };
    this.running = true;
    this.paused = false;
    this.phase = "preparing";
    this.since = this.clock();
    try {
      this.host.prepare(this.run);
      if (edition === "practice") this.practice = new Practice(this);
    } catch (error) {
      this.stop("failed");
      throw error;
    }
  }

  enter(index, now) {
    this.cancelVoice();
    this.index = index;
    this.scene = this.plan[index];
    if (this.practice?.replaying === "transfer") this.scene = this.practice.rotated(this.scene);
    this.cue = { ...this.scene[this.run.lang], lang: this.run.lang };
    this.caption = this.practice?.prompt(this.scene.id) ?? visibleCaption(this.cue, this.run.presentationMode);
    this.phase = "transition";
    this.since = now;
    this.host.begin(this.scene, this.caption);
    this.host.move(0);
  }

  cancelVoice() {
    clearTimeout(this.timer);
    const token = this.token;
    this.token = null;
    token?.abort();
    this.provider.stop();
  }

  speak() {
    this.speechStart = this.clock();
    const token = this.token = new AbortController();
    const limit = this.scene.phases.watchdogSec * 1000;
    this.voice = null;
    const finish = result => {
      if (token !== this.token || this.voice) return;
      clearTimeout(this.timer);
      this.voice = result;
    };
    this.timer = setTimeout(() => this.timeout(token), limit);
    try {
      Promise.resolve(this.provider.speak(this.cue, { signal: token.signal }))
        .then(finish, () => finish({ status: "unavailable", durationMs: 0 }));
    } catch {
      finish({ status: "unavailable", durationMs: 0 });
    }
  }

  timeout(token) {
    if (token !== this.token || this.voice) return;
    this.voice = { status: "timeout", durationMs: this.scene.phases.watchdogSec * 1000 };
    this.cancelVoice();
  }

  togglePause() {
    if (!this.running) return;
    const now = this.clock();
    this.paused = !this.paused;
    if (this.paused) {
      this.frozen = now;
      this.cancelVoice();
    } else {
      const dt = now - this.frozen;
      this.since += dt;
      if (this.practice?.traceStart != null) this.practice.traceStart += dt;
      if (this.run.status === "playing") this.origin += dt;
      if (this.phase === "present" && !this.voice) {
        this.speak();
      }
    }
    this.practice?.release();
    this.host.paused?.(this.paused);
  }

  afterFrame() {
    if (!this.running || this.paused) return;
    const now = this.clock();
    const sec = (now - this.since) / 1000;
    if (this.phase === "preparing") {
      if (!this.host.ready()) {
        if (sec > 60) this.stop("load-timeout");
        return;
      }
      this.origin = now;
      this.run.status = "playing";
      this.enter(0, now);
      return;
    }
    const p = this.scene.phases;
    switch (this.phase) {
      case "checkpoint":
      case "summary":
        this.practice.tick(sec);
        return;
      case "transition": {
        const t = clamp(sec / p.transitionSec);
        this.host.move(t * t * (3 - 2 * t));
        if (t < 1) return;
        this.phase = "settle";
        this.since = now;
        this.stable = 0;
        break;
      }
      case "settle":
        this.stable = this.host.ready() ? this.stable + 1 : 0;
        if (sec > 30) return this.stop("settle-timeout");
        if (sec < p.settleSec || this.stable < p.settleFrames) return;
        if (this.practice?.open(this.scene.id)) return;
        this.phase = "present";
        this.since = now;
        this.startMs = now - this.origin;
        this.speak();
        break;
      case "present":
        this.host.show(clamp(sec / 0.45));
        if (this.scene.carousel || this.scene.turnDeg) {
          this.host.presentMotion(clamp(sec / p.minHoldSec));
        }
        if (!this.voice && now - this.speechStart >= p.watchdogSec * 1000) this.timeout(this.token);
        if (!this.voice || sec < p.minHoldSec) return;
        this.phase = "capture";
        break;
      case "capture": {
        this.nominalMs += (p.transitionSec + p.settleSec + p.minHoldSec) * 1000;
        const shot = { id: this.scene.id, intendedMs: this.nominalMs, startMs: this.startMs, endMs: now - this.origin,
          narration: this.voice, subtitle: this.run.presentationMode === "text-only"
            ? this.cue.title + " — " + this.cue.caption : this.cue.narration };
        this.run.shots.push(shot);
        if (p.capture) this.host.capture(shot);
        this.nominalMs += p.outroSec * 1000;
        this.cancelVoice();
        this.phase = "outro";
        this.since = now;
        break;
      }
      case "outro": {
        const t = clamp(sec / p.outroSec);
        const next = this.plan[this.index + 1];
        const reverse = next?.action === "close" && this.scene.action === "explode";
        this.host.show(1 - t, !next || (next.dip && !reverse) ? t : 0);
        if (t < 1) return;
        if (this.practice && (!next || this.practice.replaying)) this.practice.summary();
        else if (next) this.enter(this.index + 1, now);
        else this.stop("complete");
        break;
      }
    }
  }

  stop(reason = "cancelled") {
    if (!this.running) return;
    this.running = false;
    this.cancelVoice();
    this.run.status = reason;
    this.phase = "idle";
    this.host.restore(this.run);
  }
}
