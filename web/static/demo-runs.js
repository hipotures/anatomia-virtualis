// A run owns its token, encoded frames and serial upload queue, including after XR exit.
const endpoint = "/api/v1/demo-runs";

async function post(path, body, token) {
  const headers = {};
  if (token) headers.Authorization = "Bearer " + token;
  if (!(body instanceof FormData)) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(body);
  }
  // Retry only run-scoped, idempotent requests.
  const attempts = token ? 3 : 1;
  for (let i = 0; i < attempts; i++) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), token ? 30000 : 10000);
    try {
      const response = await fetch(endpoint + path, {
        method: "POST", headers, body, signal: controller.signal, redirect: "error", mode: "same-origin",
      });
      if (response.ok) return await response.json();
      const error = new Error("HTTP " + response.status);
      error.permanent = response.status < 500 && response.status !== 429;
      throw error;
    } catch (error) {
      if (error.permanent || i + 1 === attempts) throw error;
    } finally {
      clearTimeout(timeout);
    }
    await new Promise(resolve => setTimeout(resolve, 500 * (i + 1)));
  }
}

export class DemoRun {
  constructor(run, scene, frames) {
    this.run = run;
    this.frames = frames;
    this.saved = new Set();
    this.errors = {};
    const { pack, revision, edition, lang, presentationMode, platform, mountedLods } = run;
    this.selection = {
      pack, revision, edition, lang, presentationMode, platform, mountedLods,
      renderer: scene.telemetry.gpuRenderer || "unknown",
      browser: navigator.userAgent.match(/(?:OculusBrowser|Chrome|Firefox|Edg|Version)\/[\d.]+/g)?.join(" ") || "unknown",
    };
    this.queue = this.create();
  }

  async create() {
    try {
      this.credentials = await post("", this.selection);
      this.run.id = this.credentials.id;
    } catch (error) {
      this.error = error.message;
      this.disabled = error.message === "HTTP 501";
    }
  }

  enqueue(shot) {
    this.queue = this.queue.then(async () => {
      if (!this.credentials || this.saved.has(shot.id)) return;
      const pair = this.frames.get(shot.id);
      if (!pair) return;
      const form = new FormData();
      form.append("shot", new Blob([JSON.stringify(shot)], { type: "application/json" }), "shot.json");
      form.append("clean", pair.clean, "clean.png");
      form.append("captioned", pair.captioned, "captioned.png");
      const { id, token } = this.credentials;
      await post("/" + id + "/shots/" + shot.id, form, token);
      this.saved.add(shot.id);
      delete this.errors[shot.id];
    }).catch(error => { this.errors[shot.id] = error.message; });
  }

  async finish(pending) {
    await Promise.all(pending);
    await this.queue;
    if (!this.credentials) return;
    const { id, token } = this.credentials;
    const missingCues = {};
    for (const shot of this.run.shots) {
      if (shot.captureError) this.errors[shot.id] = shot.captureError;
      if (!this.saved.has(shot.id)) {
        const { startMs, endMs, subtitle } = shot;
        missingCues[shot.id] = { startMs, endMs, subtitle };
      }
    }
    try {
      this.receipt = await post("/" + id + "/finish", { status: this.run.status, errors: this.errors, missingCues }, token);
      for (const shot of this.run.shots) {
        if (!this.receipt.missing.includes(shot.id)) this.saved.add(shot.id);
      }
      this.error = null;
    } catch (error) {
      this.error = error.message;
    }
  }

  get retryable() {
    return !this.disabled && Boolean(this.error || [...this.frames.keys()].some(id => !this.saved.has(id)));
  }

  async retry() {
    if (!this.credentials) await this.create();
    for (const shot of this.run.shots) this.enqueue(shot);
    await this.finish([]);
  }
}
