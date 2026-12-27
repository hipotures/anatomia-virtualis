// Local, pre-registered study material. No remote URLs or automatic medical image alignment.
export function installReference(scene, manifest) {
  const T = scene.THREE,
    el = (id) => document.getElementById(id);
  const control = el("reference-index"),
    status = el("reference-status");
  let pack = null,
    surface = null,
    saved = null,
    serial = 0;
  function clear() {
    serial++;
    if (surface) {
      surface.removeFromParent();
      surface.geometry.dispose();
      surface.material.map.dispose();
      surface.material.dispose();
      surface = null;
    }
    if (saved) {
      scene.detachedTransforms = saved;
      scene.applyDissectionState();
      saved = null;
    }
    pack = null;
    control.disabled = true;
    status.textContent = "";
  }
  scene.clearReference = clear;
  scene.showReference = visible => { if (surface) surface.visible = visible; };
  async function show() {
    const token = ++serial;
    const frame = pack.frames[Number(control.value)];
    if (pack.kind === "ct" || pack.kind === "mri") {
      const texture = await new T.TextureLoader().loadAsync(frame.image);
      if (token !== serial) {
        texture.dispose();
        return;
      }
      texture.colorSpace = T.SRGBColorSpace;
      if (!surface) {
        surface = new T.Mesh(
          new T.PlaneGeometry(1, 1),
          new T.MeshBasicMaterial({ side: T.DoubleSide, transparent: true, opacity: 0.8, toneMapped: false }),
        );
        surface.matrixAutoUpdate = false;
        scene.rootGroup.add(surface);
      }
      surface.material.map?.dispose();
      surface.material.map = texture;
      surface.material.needsUpdate = true;
      surface.matrix.fromArray(frame.matrix);
      surface.matrixWorldNeedsUpdate = true;
    } else {
      saved ??= new Map(scene.detachedTransforms);
      scene.detachedTransforms = new Map(saved);
      for (const [id, matrix] of frame.transforms)
        scene.detachedTransforms.set(id, { space: "body", matrix });
      scene.applyDissectionState();
    }
    status.textContent =
      pack.kind +
      " · " +
      (1 + Number(control.value)) +
      "/" +
      pack.frames.length +
      " · " +
      pack.source +
      " · " +
      pack.license;
  }
  function failed(e) {
    clear();
    status.textContent = e.message;
  }
  el("reference-close").onclick = clear;
  control.oninput = () => show().catch(failed);
  el("reference-file").onchange = async (e) => {
    clear();
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    const check = (ok) => {
      if (!ok) throw new Error("Invalid or incompatible reference pack");
    };
    try {
      check(file.size <= 64 * 1024 * 1024);
      const token = serial;
      const doc = JSON.parse(await file.text());
      if (token !== serial) return;
      check(
        doc.version === 1 &&
          doc.source &&
          doc.license &&
          doc.atlas === manifest.provenance.source_sha256 &&
          doc.atlas,
      );
      check(
        ["ct", "mri", "joint", "cardiac"].includes(doc.kind) &&
          Array.isArray(doc.frames) &&
          doc.frames.length &&
          doc.frames.length <= 512,
      );
      const names = new Map(manifest.structures.map((s) => [s.za_name, s.id]));
      function matrix(a) {
        check(
          Array.isArray(a) &&
            a.length === 16 &&
            a.every((n) => Number.isFinite(n) && Math.abs(n) < 100) &&
            a[3] === 0 &&
            a[7] === 0 &&
            a[11] === 0 &&
            a[15] === 1,
        );
        const m = new T.Matrix4().fromArray(a);
        check(Math.abs(m.determinant()) > 1e-10);
        return m;
      }
      for (const frame of doc.frames) {
        if (doc.kind === "ct" || doc.kind === "mri") {
          check(typeof frame.image === "string" && /^data:image\/(png|jpeg);base64,/.test(frame.image));
          matrix(frame.matrix);
        } else {
          frame.transforms = Object.entries(frame.parts).map(([name, a]) => {
            check(names.has(name));
            return [names.get(name), matrix(a)];
          });
          check(frame.transforms.length);
        }
      }
      pack = doc;
      control.value = 0;
      control.max = String(pack.frames.length - 1);
      control.disabled = false;
      await show();
    } catch (err) {
      failed(err);
    }
  };
}
