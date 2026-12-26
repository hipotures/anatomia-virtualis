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

    const decoded = await decodeShardGlb(buf);
    const transferables = [];
    for (const part of decoded.parts) {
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
