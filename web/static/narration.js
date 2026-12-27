// NarrationProvider: unlockFromUserGesture(), speak(cue, { signal }) and stop().
// Always settle a stopped utterance, even if the device never emits an end event.
export class NullNarrationProvider {
  unlockFromUserGesture() {}
  stop() {}
  async speak(cue, { signal }) {
    return { status: signal.aborted ? "cancelled" : "silent", durationMs: 0 };
  }
}

class InterruptibleProvider {
  stop() {
    this.cancel?.();
  }

  play(signal, start) {
    this.stop();
    const began = performance.now();
    return new Promise((resolve) => {
      let release, done = false;
      const finish = (status) => {
        if (done) return;
        done = true;
        signal.removeEventListener("abort", cancel);
        this.cancel = null;
        release?.();
        resolve({ status, durationMs: Math.round(performance.now() - began) });
      };
      const cancel = this.cancel = () => finish("cancelled");
      if (signal.aborted) return cancel();
      signal.addEventListener("abort", cancel, { once: true });
      try {
        release = start(finish);
        if (done) release?.();
      } catch {
        finish("unavailable");
      }
    });
  }
}

export class BrowserSpeechProvider extends InterruptibleProvider {
  unlockFromUserGesture() {
    const synth = globalThis.speechSynthesis;
    if (!synth || !globalThis.SpeechSynthesisUtterance || synth.speaking) return;
    synth.getVoices();
    const prime = new SpeechSynthesisUtterance(" ");
    prime.volume = 0;
    synth.speak(prime);
  }

  speak(cue, { signal }) {
    return this.play(signal, (finish) => {
      const synth = globalThis.speechSynthesis;
      if (!synth) return finish("unavailable");
      const utterance = new SpeechSynthesisUtterance(cue.speechOverride || cue.narration);
      utterance.lang = cue.lang === "pl" ? "pl-PL" : "en-US";
      const available = synth.getVoices();
      const voices = available.filter(v => v.lang.toLowerCase().split(/[-_]/)[0] === cue.lang);
      // Some engines expose no list and resolve utterance.lang themselves.
      // With a populated list, avoid reading Polish with an English default.
      if (available.length && !voices.length) return finish("unavailable");
      utterance.voice = voices.find(v => v.localService) || voices[0] || null;
      utterance.onend = () => finish("ended");
      utterance.onerror = () => finish("unavailable");
      synth.speak(utterance);
      return () => {
        utterance.onend = utterance.onerror = null;
        if (signal.aborted || synth.speaking) synth.cancel();
      };
    });
  }
}

export function validClip(path) {
  return typeof path === "string" && /^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.(ogg|mp3)$/.test(path);
}

export class PrebakedAudioProvider extends InterruptibleProvider {
  constructor(fallback = new BrowserSpeechProvider()) {
    super();
    this.fallback = fallback;
  }

  unlockFromUserGesture() {
    try { this.fallback.unlockFromUserGesture(); } catch { /* Clips can still play. */ }
    const Context = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (Context) {
      try {
        this.context ??= new Context();
        this.context.resume().catch(() => {});
      } catch {
        this.context = null;
      }
    }
  }

  stop() {
    super.stop();
    this.fallback.stop();
  }

  async speak(cue, { signal }) {
    if (!validClip(cue.audioClip) || !this.context) return this.fallback.speak(cue, { signal });
    const ctx = this.context;
    const result = await this.play(signal, (finish) => {
      let source;
      const load = new AbortController();
      fetch("/assets/scenarios/" + cue.audioClip, { signal: load.signal, redirect: "error" })
        .then(response => {
          if (!response.ok) throw new Error("Missing audio");
          return response.arrayBuffer();
        })
        .then(bytes => ctx.decodeAudioData(bytes))
        .then(buffer => {
          if (load.signal.aborted) return;
          if (ctx.state !== "running") return finish("unavailable");
          source = ctx.createBufferSource();
          source.buffer = buffer;
          source.connect(ctx.destination);
          source.onended = () => finish("ended");
          source.start();
        })
        .catch(() => finish("unavailable"));
      return () => {
        load.abort();
        if (source) {
          source.onended = null;
          source.stop();
          source.disconnect();
        }
      };
    });
    if (result.status !== "unavailable" || signal.aborted) return result;
    return this.fallback.speak(cue, { signal });
  }
}

export class TimedStubNarrationProvider extends InterruptibleProvider {
  unlockFromUserGesture() {}
  speak(cue, { signal }) {
    return this.play(signal, (finish) => {
      const timer = setTimeout(() => finish("ended"), cue.narration.trim().split(/\s+/).length * 400);
      return () => clearTimeout(timer);
    });
  }
}
