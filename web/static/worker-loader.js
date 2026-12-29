// Main-thread coordinator for the non-blocking Meshopt shard Web Worker.

export class ShardWorkerLoader {
  constructor() {
    this._worker = new Worker("/static/shard-worker.js", { type: "module" });
    this._nextId = 1;
    this._pending = new Map();

    this._worker.onmessage = (event) => {
      const msg = event.data;
      const entry = this._pending.get(msg.id);
      if (!entry) return;
      this._pending.delete(msg.id);
      if (msg.ok) {
        entry.resolve(msg);
      } else {
        entry.reject(new Error(msg.error || "Shard worker decode failed"));
      }
    };

    this._worker.onerror = (err) => {
      for (const entry of this._pending.values()) {
        entry.reject(new Error(err.message || "Shard worker error"));
      }
      this._pending.clear();
    };
  }

  loadShard(systemId, lod, url, ahead = null) {
    const id = this._nextId++;
    return new Promise((resolve, reject) => {
      this._pending.set(id, { resolve, reject });
      this._worker.postMessage({ id, systemId, lod, url, ahead, schemaVersion:this.schemaVersion });
    });
  }

  dispose() {
    this._worker.terminate();
    this._pending.clear();
  }
}
