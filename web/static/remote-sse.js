// Remote Instructor SSE subscriber for live desktop-to-headset session sync.

import { atlasPrefix } from "./api.js";
export class RemoteSessionClient {
  constructor(onCommand, onStatusChange) {
    this.onCommand = onCommand;
    this.onStatusChange = onStatusChange;
    this.code = null;
    this._source = null;
  }

  connect(rawCode) {
    const code = String(rawCode || "")
      .trim()
      .toUpperCase();
    if (!code) return false;
    this.disconnect();
    this.code = code;

    const url = `${atlasPrefix}/api/v1/session/${encodeURIComponent(code)}/events`;
    const es = new EventSource(url);
    this._source = es;

    es.addEventListener("connected", (e) => {
      if(es!==this._source)return;
      for(const event of JSON.parse(e.data).snapshot || [])this.onCommand?.(event.command,event);
      this.onStatusChange?.("connected", code);
    });
    es.addEventListener("command", (e) => {
      try {
        const evt = JSON.parse(e.data);
        if (evt?.command) {
          this.onCommand?.(evt.command, evt);
        }
      } catch (err) {
        console.warn("Malformed SSE command:", err);
      }
    });
    es.onerror = () => {
      this.onStatusChange?.("reconnecting", code);
    };
    return true;
  }

  disconnect() {
    if (this._source) {
      this._source.close();
      this._source = null;
    }
    const prev = this.code;
    this.code = null;
    if (prev) {
      this.onStatusChange?.("disconnected", prev);
    }
  }
}
