// M0 bootstrap placeholder — desktop 3D atlas & WebXR client arrive in M2/M3.
const statusEl = document.getElementById("status");
if (statusEl) {
  fetch("/api/v1/build")
    .then((r) => r.json())
    .then((data) => {
      statusEl.textContent = data.loaded
        ? `Manifest loaded: ${data.structure_count} structures across ${data.system_count} systems.`
        : "Server online (M0 bootstrap mode, no baked manifest loaded yet).";
    })
    .catch(() => {
      statusEl.textContent = "Server status endpoint unavailable.";
    });
}
