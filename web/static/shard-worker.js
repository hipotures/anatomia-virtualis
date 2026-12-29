// Dedicated Web Worker for off-main-thread shard fetch + Meshopt WASM decoding.

import { decodeShardGlb } from "./glb-meshopt.js";

self.onmessage = async (event) => {
  const { id, systemId, lod, url } = event.data;
  try {
    const tFetch = performance.now();
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} fetching ${url}`);
    }
    const buf = await response.arrayBuffer();
    const fetchMs = performance.now() - tFetch;
    const byteLength = buf.byteLength;

    const decoded = await decodeShardGlb(buf,event.data.schemaVersion);
    const transferables = [];
    for (const part of decoded.parts) {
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
