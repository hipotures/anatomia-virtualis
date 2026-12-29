// Dedicated Web Worker for off-main-thread shard fetch + Meshopt WASM decoding.

import { decodeShardGlb } from "./glb-meshopt.js";

// At most one speculative compressed GLB. Keep decode and mount ordered,
// and key reuse by the complete versioned URL, including the digest.
let pending = null;
async function download(url, signal) {
  const start = performance.now();
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`HTTP ${response.status} fetching ${url}`);
  const buf = await response.arrayBuffer();
  return { buf, fetchMs: performance.now() - start };
}

self.onmessage = async (event) => {
  const { id, systemId, lod, url, ahead } = event.data;
  try {
    const current = pending?.url === url ? pending.promise : download(url);
    if (pending?.url === url) pending = null;
    if (lod !== "surface" && pending && pending.url !== ahead) {
      pending.controller.abort();
      pending = null;
    }
    if (ahead && !pending) {
      const controller = new AbortController();
      const promise = download(ahead, controller.signal).catch(() => null);
      pending = { url: ahead, controller, promise };
    }
    // Retry a failed speculative request through the regular error path.
    const { buf, fetchMs } = (await current) ?? await download(url);
    const byteLength = buf.byteLength;

    const decoded = await decodeShardGlb(buf,event.data.schemaVersion);
    const transferables = [];
    for (const part of decoded.parts) {
      // Mirror the material's minimum strand thickness, including mixed
      // tissue parts. A dominant class alone cannot rule out expansion.
      part.expands = false;
      for (let i = 0; i < part.tissue.length; i += 4) {
        const id = part.tissue[i];
        if (id === 16 || (id >= 11 && id <= 14)) {
          part.expands = true;
          break;
        }
      }
      // Local picking and overlay indices can use a byte on small parts.
      // Leave 255 available for the WebGL fixed primitive restart index.
      if (part.positions.length <= 255 * 3 && part.indices.every(i => i < 255)) {
        part.indices = new Uint8Array(part.indices);
      }
      if (part.flow) transferables.push(part.flow.buffer);
      if(part.indices.length>=768){
        part.faceBounds=faceBounds(part);
        transferables.push(part.faceBounds.buffer);
      }
      transferables.push(
        part.positions.buffer,
        part.normals.buffer,
        part.tissue.buffer,
        part.indices.buffer
      );
    }

    self.postMessage(
      {
        id,
        ok: true,
        systemId,
        lod,
        byteLength,
        fetchMs,
        decodeMs: decoded.decodeMs,
        totalVertices: decoded.totalVertices,
        totalIndices: decoded.totalIndices,
        parts: decoded.parts,
      },
      transferables
    );
  } catch (err) {
    self.postMessage({
      id,
      ok: false,
      systemId,
      lod,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};

// Meshopt keeps nearby triangles together. Conservative bounds for short runs
// reject most faces before the exact ray test, without changing geometry order.
function faceBounds(part){
  const {indices,positions}=part;
  const boxes=new Float32Array(Math.ceil(indices.length/192)*6);
  for(let start=0,k=0;start<indices.length;start+=192,k+=6){
    boxes.fill(Infinity,k,k+3);boxes.fill(-Infinity,k+3,k+6);
    for(let i=start;i<Math.min(start+192,indices.length);i++){
      for(let j=0;j<3;j++){
        const n=positions[indices[i]*3+j];
        if(n<boxes[k+j])boxes[k+j]=n;
        if(n>boxes[k+3+j])boxes[k+3+j]=n;
      }
    }
  }
  return boxes;
}
