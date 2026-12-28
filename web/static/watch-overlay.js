function png(canvas) {
  return new Promise((resolve, reject) => canvas.toBlob(
    blob => blob ? resolve(blob) : reject(new Error("PNG encoding failed")), "image/png"));
}

// Read a single eye into our own target. Never read or replace the compositor's framebuffer.
async function eyeFrame(s, overlay, eye) {
  const T = s.THREE, renderer = s.sceneEl.renderer;
  const { z: width, w: height } = eye.viewport;
  const camera = new T.PerspectiveCamera();
  camera.copy(eye, false);
  camera.viewport = undefined;
  camera.matrixAutoUpdate = false;
  camera.matrix.copy(eye.matrixWorld);
  const target = new T.WebGLRenderTarget(width, height, {
    colorSpace: renderer.outputColorSpace, samples: renderer.getContext().getContextAttributes().antialias ? 4 : 0,
  });
  const previous = renderer.getRenderTarget();
  const enabled = renderer.xr.enabled;
  const pixels = new Uint8Array(width * height * 4);
  let readback;
  try {
    overlay.visible = false;
    renderer.xr.enabled = false;
    renderer.setRenderTarget(target);
    renderer.render(s.sceneEl.object3D, camera);
    readback = renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height, pixels);
  } finally {
    renderer.setRenderTarget(previous);
    renderer.xr.enabled = enabled;
    overlay.visible = true;
    target.dispose();
  }
  await readback;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  const image = ctx.createImageData(width, height);
  const stride = width * 4;
  for (let y = 0; y < height; y++) {
    image.data.set(pixels.subarray(y * stride, (y + 1) * stride), (height - y - 1) * stride);
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

export class WatchOverlay {
  constructor(scene, vr) {
    this.scene = scene;
    this.vr = vr;
    this.canvas = document.createElement("canvas");
    if (vr) {
      const T = scene.THREE;
      this.group = new T.Group();
      scene.sceneEl.camera.add(this.group);
      const plane = (options, order) => {
        const mesh = new T.Mesh(new T.PlaneGeometry(), new T.MeshBasicMaterial({
          transparent: true, toneMapped: false, depthTest: false, depthWrite: false, ...options,
        }));
        mesh.frustumCulled = false;
        mesh.renderOrder = order;
        mesh.position.z = -1.2;
        this.group.add(mesh);
        return mesh;
      };
      this.texture = new T.CanvasTexture(this.canvas);
      this.texture.colorSpace = T.SRGBColorSpace;
      this.card = plane({ map: this.texture }, 201);
      this.shade = plane({ color: 0x060910 }, 200);
      this.shade.scale.set(12, 12, 1);
    } else {
      this.shade = document.getElementById("watch-shade");
      document.getElementById("watch-screen").append(this.canvas);
      document.body.classList.add("watch-active");
    }
    this.show(0, 1);
  }

  update(text, view) {
    this.text = text;
    this.side = !!text && !this.vr && innerWidth >= 720 && innerWidth / innerHeight >= 1.3 &&
      ["arm", "shoulder", "neck", "skull", "split"].includes(view);
    if (!text) return;
    const narrow = !this.vr && innerWidth < 600;
    const strip = narrow && ["arm", "shoulder", "neck", "skull", "split"].includes(view);
    const width = this.vr ? 680 : this.side ? Math.min(440, innerWidth * 0.31)
      : strip ? innerWidth : Math.min(innerWidth - 32, Math.max(510, innerWidth * 0.53));
    const font = this.vr ? 23 : narrow ? 15 : Math.min(20, Math.max(15, innerHeight * 0.021));
    const scale = this.vr ? 2 : Math.max(2, devicePixelRatio);
    const ctx = this.canvas.getContext("2d");
    const family = '"IBM Plex Sans", system-ui, sans-serif';
    const bodyFont = "500 " + font + "px " + family;
    ctx.font = bodyFont;
    const lines = [];
    let line = "";
    for (const word of text.body.split(" ")) {
      const next = line ? line + " " + word : word;
      if (line && ctx.measureText(next).width > width - 46) {
        lines.push(line);
        line = word;
      } else line = next;
    }
    if (line) lines.push(line);
    const height = Math.ceil(27 + font * (1.55 + lines.length * 1.32)) + (strip ? 18 : 0);
    this.canvas.width = Math.round(width * scale);
    this.canvas.height = Math.round(height * scale);
    ctx.scale(scale, scale);
    ctx.fillStyle = strip ? "#060c16" : "rgba(6, 12, 22, .95)";
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = "#56c7ff";
    ctx.fillRect(0, 0, 4, height);
    ctx.font = "600 " + Math.round(font * 1.2) + "px " + family;
    ctx.fillText(text.title, 20, 12 + font * 1.1, width - 40);
    ctx.font = bodyFont;
    ctx.fillStyle = "#f4f8fc";
    lines.forEach((value, i) => ctx.fillText(value, 20, 14 + font * (2.5 + 1.32 * i), width - 40));
    if (this.vr) {
      this.texture.needsUpdate = true;
      this.card.scale.set(1.02, 1.02 * height / width, 1);
      this.card.position.y = -0.61;
    } else {
      this.canvas.classList.toggle("watch-side", this.side);
      this.canvas.style.bottom = strip ? "0" : "";
      this.canvas.style.width = width + "px";
      this.canvas.style.height = height + "px";
    }
  }

  show(alpha, fade = 0) {
    if (!this.text) alpha = 0;
    if (this.vr) {
      this.card.visible = alpha > 0;
      this.shade.visible = fade > 0;
      this.card.material.opacity = alpha;
      this.shade.material.opacity = fade;
    } else {
      this.canvas.style.opacity = alpha;
      this.shade.style.opacity = fade;
    }
  }

  async capture(shot) {
    const s = this.scene;
    const renderer = s.sceneEl.renderer;
    const eye = this.vr && renderer.xr.getCamera().cameras[0];
    if (this.vr && !eye?.viewport) throw new Error("Left eye unavailable");
    const width = this.vr ? eye.viewport.z : renderer.domElement.width;
    const height = this.vr ? eye.viewport.w : renderer.domElement.height;
    shot.source = this.vr ? "left-eye" : "canvas";
    shot.size = [width, height];
    // Record the specimen relative to the camera. Exclude room-space tracking data.
    const camera = eye || s.sceneEl.camera;
    const rounded = matrix => matrix.elements.map(value => Number(value.toFixed(5)));
    shot.framing = {
      modelView: rounded(camera.matrixWorldInverse.clone().multiply(s.pivotGroup.matrixWorld)),
      projection: rounded(camera.projectionMatrix),
    };
    let card = this.canvas;
    if (this.text) {
      let x, y, w, h;
      if (this.vr) {
        // Freeze the caption and its projection before the asynchronous GPU read.
        card = this.canvas.cloneNode();
        card.getContext("2d").drawImage(this.canvas, 0, 0);
        const project = n => this.card.localToWorld(new s.THREE.Vector3(n, -n, 0)).project(eye);
        const a = project(-0.5), b = project(0.5);
        x = (1 + a.x) * width / 2;
        y = (1 - a.y) * height / 2;
        w = (b.x - a.x) * width / 2;
        h = (a.y - b.y) * height / 2;
      } else {
        const r = this.canvas.getBoundingClientRect();
        x = width * r.x / innerWidth;
        y = height * r.y / innerHeight;
        w = width * r.width / innerWidth;
        h = height * r.height / innerHeight;
      }
      shot.captionRect = [x, y, w, h];
    }
    let copy;
    if (this.vr) {
      copy = await eyeFrame(s, this.group, eye);
    } else {
      // Copy immediately during A-Frame tock, before the drawing buffer is cleared.
      copy = document.createElement("canvas");
      copy.width = width;
      copy.height = height;
      copy.getContext("2d").drawImage(renderer.domElement, 0, 0);
    }
    // toBlob snapshots the pixels at call time. Only encoding continues later.
    const clean = png(copy);
    if (shot.captionRect) copy.getContext("2d").drawImage(card, ...shot.captionRect);
    const captioned = shot.captionRect ? png(copy) : clean;
    return Promise.all([clean, captioned]).then(([clean, captioned]) => ({ clean, captioned }));
  }

  dispose() {
    this.canvas.remove();
    document.body.classList.remove("watch-active");
    if (!this.group) return;
    this.group.removeFromParent();
    for (const mesh of this.group.children) {
      mesh.material.dispose();
      mesh.geometry.dispose();
    }
    this.texture.dispose();
  }
}
