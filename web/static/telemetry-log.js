// Periodic client debug telemetry for physical Meta Quest 3 analysis.
// Every `intervalMs` while in VR/MR (or always with `?debuglog=1`), posts one compact JSON
// snapshot to `POST /api/v1/telemetry` (stored server-side in a ring buffer and optional
// JSONL file; read back via `GET /api/v1/telemetry/recent`).

const ENDPOINT = "/api/v1/telemetry";

/** Running min/avg/max accumulator for per-frame CPU timings. */
export class TimingAccumulator {
  constructor() {
    this.reset();
  }
  reset() {
    this.n = 0;
    this.sum = 0;
    this.max = 0;
  }
  add(ms) {
    if (!Number.isFinite(ms) || ms < 0) return;
    this.n += 1;
    this.sum += ms;
    if (ms > this.max) this.max = ms;
  }
  /** Return `{ avg, max }` rounded to 0.01 ms and reset. */
  take() {
    const out = {
      avg: this.n ? Math.round((this.sum / this.n) * 100) / 100 : null,
      max: this.n ? Math.round(this.max * 100) / 100 : null,
    };
    this.reset();
    return out;
  }
}

/** Angle (degrees) between a forward vector and the direction from `from` to `to`. */
export function gazeAngleDeg(from, forward, to) {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const dz = to[2] - from[2];
  const len = Math.hypot(dx, dy, dz);
  const flen = Math.hypot(forward[0], forward[1], forward[2]);
  if (len < 1e-6 || flen < 1e-6) return 0;
  const cos = (dx * forward[0] + dy * forward[1] + dz * forward[2]) / (len * flen);
  return (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
}

function randomSid() {
  const a = new Uint8Array(4);
  (globalThis.crypto || window.crypto).getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export class TelemetryLogger {
  /**
   * @param {object} opts
   * @param {() => object} opts.collect returns the snapshot payload (without sid/seq/t)
   * @param {() => boolean} opts.isActive whether snapshots should be sent now
   * @param {number} [opts.intervalMs]
   */
  constructor({ collect, isActive, intervalMs = 2000 }) {
    this.collect = collect;
    this.isActive = isActive;
    this.intervalMs = intervalMs;
    this.sid = randomSid();
    this.seq = 0;
    this.startMs = performance.now();
    this.tickTiming = new TimingAccumulator();
    this.occlTiming = new TimingAccumulator();
    this.handsTiming = new TimingAccumulator();
    this.ctrlTiming = new TimingAccumulator();
    this.renderTiming = new TimingAccumulator();
    this.indexTime = new TimingAccumulator();
    this.indexBytes = new TimingAccumulator();
    this.failures = 0;
    this.failedPosts = 0;
    this._timer = null;
    this._sentUa = false;
  }

  /** Wrap `renderer.render` to measure CPU-side render submission time per frame. */
  instrumentRenderer(renderer, counters) {
    if (!renderer || renderer.__avTelemetryWrapped) return;
    const orig = renderer.render.bind(renderer);
    const acc = this.renderTiming;
    let ms = 0, bytes = 0;
    renderer.render = (...args) => {
      if (counters) {
        this.indexTime.add(counters.indexCpuMs - ms);
        this.indexBytes.add(counters.indexBytes - bytes);
        ms = counters.indexCpuMs;
        bytes = counters.indexBytes;
      }
      const t0 = performance.now();
      try {
        return orig(...args);
      } finally {
        acc.add(performance.now() - t0);
      }
    };
    renderer.__avTelemetryWrapped = true;
  }

  start() {
    if (this._timer) return;
    this._timer = setInterval(() => this.flush(), this.intervalMs);
  }

  stop() {
    clearInterval(this._timer);
    this._timer = null;
  }

  /** Send one snapshot immediately (e.g. on XR enter/exit or mode change). */
  flush(event = null, extra = {}) {
    if (!event && !this.isActive()) {
      this.tickTiming.reset();
      this.occlTiming.reset();
      this.handsTiming.reset();
      this.ctrlTiming.reset();
      this.renderTiming.reset();
      this.indexTime.reset();
      this.indexBytes.reset();
      return;
    }
    if (this.failures > 20) return; // server without endpoint: stop trying
    let payload;
    try {
      payload = this.collect() || {};
    } catch (err) {
      payload = { collectError: String(err?.message || err) };
    }
    const tick = this.tickTiming.take();
    const occl = this.occlTiming.take();
    const hands = this.handsTiming.take();
    const ctrl = this.ctrlTiming.take();
    const render = this.renderTiming.take();
    const indexTime = this.indexTime.take();
    const indexBytes = this.indexBytes.take();
    const body = {
      sid: this.sid,
      seq: this.seq++,
      t: Math.round(performance.now() - this.startMs),
      ...(event ? { event } : {}),
      jsTickAvg: tick.avg,
      jsTickMax: tick.max,
      occlAvg: occl.avg,
      occlMax: occl.max,
      handsAvg: hands.avg,
      handsMax: hands.max,
      ctrlAvg: ctrl.avg,
      ctrlMax: ctrl.max,
      renderCpuAvg: render.avg,
      renderCpuMax: render.max,
      indexCpuAvg: indexTime.avg,
      indexCpuMax: indexTime.max,
      indexBytesAvg: indexBytes.avg,
      indexBytesMax: indexBytes.max,
      ...payload,
      ...extra,
    };
    if (!this._sentUa) {
      body.ua = navigator.userAgent;
      this._sentUa = true;
    }
    fetch(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      keepalive: true,
    })
      .then((r) => {
        if (!r.ok) this.failedPosts++;
        this.failures = r.ok ? 0 : this.failures + 1;
      })
      .catch(() => {
        this.failedPosts++;
        this.failures += 1;
      });
  }
}
