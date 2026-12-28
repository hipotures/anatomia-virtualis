import { PrebakedAudioProvider } from "./narration.js";
import { validatePack, webVtt } from "./scenario.js";
import { WatchPlayer } from "./watch-player.js";
import { WatchScene } from "./watch-scene.js";

export function installWatch({ scene, controls, ui, panelRig, manifest, busy, lockQuality, refresh }) {
  const mode = document.getElementById("watch-mode");
  const result = document.getElementById("watch-result");
  const receipt = document.getElementById("watch-receipt");
  const retry = document.getElementById("watch-retry");
  const loading = document.getElementById("watch-loading");
  const pause = document.getElementById("watch-pause");
  const stopButton = document.getElementById("watch-stop");
  const sample = document.getElementById("watch-preview");
  const vtt = document.getElementById("watch-vtt");
  const buttons = document.querySelectorAll("[data-watch]");
  let player, session, previewSignal, autoPaused = false;
  const message = value => {
    result.textContent = value;
    panelRig.markDirty("info");
  };
  const failed = error => {
    console.error("Watch", error);
    player?.stop("failed");
    message(ui.t("watchFail"));
  };
  function cancelPreview() {
    previewSignal?.abort();
    previewSignal = null;
  }
  async function preview() {
    if (!player || player.running) return;
    cancelPreview();
    const token = previewSignal = new AbortController();
    const lang = ui.uiLang;
    const cue = player.pack.editions.quick[0][lang];
    message("…");
    const timer = setTimeout(() => token.abort(), 12000);
    try {
      player.narrator.unlockFromUserGesture();
      const { status } = await player.narrator.speak({ ...cue, lang }, { signal: token.signal });
      if (previewSignal === token) message(status === "ended" ? "✓" : ui.t("watchNoVoice"));
    } catch {
      if (previewSignal === token) message(ui.t("watchNoVoice"));
    } finally {
      clearTimeout(timer);
      if (previewSignal === token) previewSignal = null;
    }
  }
  const stop = () => { cancelPreview(); player?.stop(); };
  document.addEventListener("av:state-updated", event => {
    if (event.detail.kind !== "uiLang") return;
    cancelPreview();
    message("");
  });
  const exit = () => player?.stop("exit");
  const hidden = () => {
    if (session?.visibilityState === "hidden") exit();
  };
  async function save(storage, resume = false) {
    if (!storage) return;
    retry.hidden = true;
    receipt.textContent = ui.t("watchSaving");
    panelRig.markDirty("info");
    if (resume) await storage.retry();
    else await storage.finish(player.host.pending);
    // A previous run can finish uploading while the next run is already playing.
    if (player.host.storage !== storage) return;
    const { run, saved, error } = storage;
    const order = player.pack.editions[run.edition].map(scene => scene.id);
    const missing = storage.receipt?.missing || order.filter(id => !saved.has(id));
    const lines = [ui.t("watchSaved") + " " + saved.size + "/" + order.length];
    if (run.id) lines.push(run.id);
    if (error) lines.push(ui.t("watchLocal") + " (" + error + ")");
    if (missing.length) lines.push(ui.t("watchMissing") + " " + missing.join(", "));
    receipt.textContent = storage.disabled ? ui.t("watchLocal") : lines.join(" · ");
    retry.hidden = !storage.retryable;
    panelRig.markDirty("info");
  }
  retry.onclick = () => {
    if (!retry.hidden && !player.running) save(player.host.storage, true);
  };
  function onFinish(run) {
    session?.removeEventListener("end", exit);
    session?.removeEventListener("visibilitychange", hidden);
    session = null;
    autoPaused = false;
    loading.textContent = "";
    const missing = run.shots.some(s => !["silent","ended"].includes(s.narration.status));
    message(ui.t(run.status === "complete" || run.status === "cancelled" ? "watchEnd" : "watchFail")
      + " · " + run.shots.length + (missing ? " · " + ui.t("watchAudio") : ""));
    if (run.edition === "practice") {
      message(ui.t("practice") + " · " + ui.t(["complete","cancelled","exit"].includes(run.status) ? "watchEnd" : "watchFail"));
    }
    else if (run.shots.length) {
      vtt.href = URL.createObjectURL(new Blob([webVtt(run)], { type: "text/vtt" }));
      vtt.download = "captions." + run.lang + ".vtt";
      vtt.hidden = false;
    }
    save(player.host.storage);
    refresh();
  }
  function updatePause(paused) {
    pause.classList.toggle("is-paused", paused);
    pause.title = ui.t(paused ? "watchResume" : "watchPause");
    pause.setAttribute("aria-label", pause.title);
  }
  function toggle() {
    if (!player?.running) return;
    player.togglePause();
    updatePause(player.paused);
    if (session) controls.showToast(pause.title + " · A");
  }
  function start(edition) {
    if (!player || player.running || busy()) {
      message(ui.t("watchBusy"));
      return;
    }
    try {
      cancelPreview();
      if (!vtt.hidden) URL.revokeObjectURL(vtt.href);
      vtt.hidden = true;
      receipt.textContent = "";
      retry.hidden = true;
      message("");
      updatePause(false);
      stopButton.title = ui.t("watchStop");
      stopButton.setAttribute("aria-label", stopButton.title);
      loading.textContent = ui.t("watchLoading");
      if (controls.inVr) {
        session = scene.sceneEl.renderer.xr.getSession();
        if (!session) return;
        session.addEventListener("end", exit);
        session.addEventListener("visibilitychange", hidden);
      }
      player.start(edition, ui.uiLang, mode.value);
      if (session) controls.showToast(ui.t("watchLoading"));
    } catch (error) {
      failed(error);
    }
  }
  fetch("/assets/scenarios/red-thread.json").then(response => {
    if (!response.ok) throw new Error("Scenario pack HTTP " + response.status);
    return response.json();
  }).then(data => {
    const pack = validatePack(data, manifest.structures);
    const host = new WatchScene({ scene, controls, pack, lockQuality, onFinish });
    player = new WatchPlayer(pack, host, new PrebakedAudioProvider());
    sample.disabled = false;
    sample.onclick = preview;
    for (const button of buttons) {
      button.disabled = false;
      button.onclick = () => start(button.dataset.watch);
    }
  }).catch(failed);

  pause.onclick = toggle;
  stopButton.onclick = stop;
  window.addEventListener("keydown", event => {
    if (event.key === "Escape") cancelPreview();
    if (!player?.running) return;
    event.stopImmediatePropagation();
    if (event.key === "Escape") stop();
    if (event.code === "Space" && !event.repeat) {
      event.preventDefault();
      toggle();
    }
  }, true);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) cancelPreview();
    if (!player?.running || session) return;
    if (document.hidden && !player.paused) {
      autoPaused = true;
      toggle();
    } else if (!document.hidden && autoPaused) {
      autoPaused = false;
      toggle();
    }
  });
  return {
    get player() { return player; },
    get running() { return Boolean(player?.running); },
    start, stop, toggle,
    afterFrame() {
      if (!player?.running) return;
      try {
        player.host.resize();
        player.host.practiceInput?.update();
        player.afterFrame();
        if (player.phase !== "preparing" && loading.textContent) loading.textContent = "";
      } catch (error) {
        failed(error);
      }
    },
    menu: () => ({
      title: ui.t("watchMode"), pause: ui.t("watchPause"), mode: mode.value,
      options: Array.from(mode.options, option => ({ value: option.value, label: option.text })),
      start, preview, previewLabel: ui.t("watchPreview"), message: result.textContent,
      receipt: receipt.textContent, retryLabel: retry.hidden ? "" : retry.textContent,
      retry: () => retry.click(),
      select(value) { mode.value = value; panelRig.markDirty("info"); },
    }),
  };
}
