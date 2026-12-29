// Pure ES module decoder for Anatomia Virtualis EXT_meshopt_compression +
// KHR_mesh_quantization .glb shards. Runs inside a Web Worker (or Node.js tests).

import { MeshoptDecoder } from "../vendor/meshopt_decoder.module.js";

const GLB_MAGIC = 0x46546c67; // "glTF"
const CHUNK_JSON = 0x4e4f534a; // "JSON"
const CHUNK_BIN = 0x004e4942; // "BIN\0"

let decoderReadyPromise = null;

export function ensureMeshoptReady() {
  if (!decoderReadyPromise) {
    decoderReadyPromise = MeshoptDecoder.ready;
  }
  return decoderReadyPromise;
}

/**
 * Decode a binary `.glb` shard produced by `av-bake` into flat Float32Array
 * positions/normals and Uint16Array/Uint32Array indices per anatomical structure.
 *
 * Returns `{ parts, totalVertices, totalIndices, decodeMs }` where each part has
 * `{ structureId, batchIndex, zaName, positions, normals, indices }`.
 */
export async function decodeShardGlb(arrayBuffer,schemaVersion=1) {
  const t0 = performance.now();
  await ensureMeshoptReady();

  const view = new DataView(arrayBuffer);
  if (arrayBuffer.byteLength < 20) {
    throw new Error("GLB buffer too small");
  }
  const magic = view.getUint32(0, true);
  const version = view.getUint32(4, true);
  if (magic !== GLB_MAGIC || version !== 2) {
    throw new Error(`Unsupported GLB header: magic=0x${magic.toString(16)} version=${version}`);
  }

  let offset = 12;
  let gltf = null;
  let binBytes = null;

  while (offset + 8 <= arrayBuffer.byteLength) {
    const chunkLen = view.getUint32(offset, true);
    const chunkType = view.getUint32(offset + 4, true);
    offset += 8;
    if (chunkType === CHUNK_JSON) {
      const jsonSlice = new Uint8Array(arrayBuffer, offset, chunkLen);
      gltf = JSON.parse(new TextDecoder("utf-8").decode(jsonSlice));
    } else if (chunkType === CHUNK_BIN) {
      binBytes = new Uint8Array(arrayBuffer, offset, chunkLen);
    }
    offset += chunkLen;
  }

  if (!gltf || !binBytes) {
    throw new Error("GLB missing JSON or BIN chunk");
  }

  // Root node carries the uniform KHR_mesh_quantization scale (`0.0001 m`).
  const rootNode = gltf.nodes?.[0];
  const scale = rootNode?.scale ?? [1, 1, 1];
  const sx = scale[0];
  const sy = scale[1];
  const sz = scale[2];

  const bufferViews = gltf.bufferViews ?? [];
  const accessors = gltf.accessors ?? [];
  const meshes = gltf.meshes ?? [];
  const nodes = gltf.nodes ?? [];

  const parts = [];
  let totalVertices = 0;
  let totalIndices = 0;

  for (let nIdx = 0; nIdx < nodes.length; nIdx++) {
    const node = nodes[nIdx];
    if (node.mesh === undefined) continue;
    const mesh = meshes[node.mesh];
    const prim = mesh?.primitives?.[0];
    if (!prim) continue;

    const posAcc = accessors[prim.attributes.POSITION];
    const nrmAcc = accessors[prim.attributes.NORMAL];
    const tisAcc =
      prim.attributes._AV_TISSUE !== undefined ? accessors[prim.attributes._AV_TISSUE] : null;
    if(schemaVersion===2 && (!tisAcc||tisAcc.type!=="VEC4"||tisAcc.componentType!==5121||tisAcc.count!==posAcc.count))
      throw new Error("Invalid v2 tissue attribute");
    const idxAcc = accessors[prim.indices];

    const posRaw = decodeBufferView(bufferViews[posAcc.bufferView], binBytes);
    const nrmRaw = decodeBufferView(bufferViews[nrmAcc.bufferView], binBytes);
    const tisRaw = tisAcc ? decodeBufferView(bufferViews[tisAcc.bufferView], binBytes) : null;
    const idxRaw = decodeBufferView(bufferViews[idxAcc.bufferView], binBytes);

    const vCount = posAcc.count;
    const iCount = idxAcc.count;

    // Unpack quantized i16x4 positions (componentType 5122) or f32 positions (5126).
    const positions = new Float32Array(vCount * 3);
    if (posAcc.componentType === 5122) {
      const qPos = new Int16Array(posRaw.buffer, posRaw.byteOffset, vCount * 4);
      for (let i = 0; i < vCount; i++) {
        const s = i * 4;
        const d = i * 3;
        positions[d] = qPos[s] * sx;
        positions[d + 1] = qPos[s + 1] * sy;
        positions[d + 2] = qPos[s + 2] * sz;
      }
    } else {
      const fPos = new Float32Array(posRaw.buffer, posRaw.byteOffset, vCount * 3);
      positions.set(fPos);
    }

    // Unpack quantized snorm8x4 normals (componentType 5120) or f32 normals (5126).
    const normals = new Float32Array(vCount * 3);
    if (nrmAcc.componentType === 5120) {
      const qNrm = new Int8Array(nrmRaw.buffer, nrmRaw.byteOffset, vCount * 4);
      for (let i = 0; i < vCount; i++) {
        const s = i * 4;
        const d = i * 3;
        const nx = qNrm[s] / 127.0;
        const ny = qNrm[s + 1] / 127.0;
        const nz = qNrm[s + 2] / 127.0;
        const len = Math.hypot(nx, ny, nz) || 1.0;
        normals[d] = nx / len;
        normals[d + 1] = ny / len;
        normals[d + 2] = nz / len;
      }
    } else {
      const fNrm = new Float32Array(nrmRaw.buffer, nrmRaw.byteOffset, vCount * 3);
      normals.set(fNrm);
    }

    const indices =
      idxAcc.componentType === 5123
        ? new Uint16Array(idxRaw.buffer.slice(idxRaw.byteOffset, idxRaw.byteOffset + iCount * 2))
        : new Uint32Array(idxRaw.buffer.slice(idxRaw.byteOffset, idxRaw.byteOffset + iCount * 4));

    // Unpack packed `_AV_TISSUE` u8x4 `[tissueId, ao, curvature, longCoord]` or synthesize neutral v1 fallback.
    let tissue;
    if (tisRaw && tisRaw.byteLength >= vCount * 4) {
      tissue = new Uint8Array(tisRaw.buffer.slice(tisRaw.byteOffset, tisRaw.byteOffset + vCount * 4));
    } else {
      tissue = new Uint8Array(vCount * 4);
      for (let i = 0; i < vCount; i++) {
        const d = i * 4;
        tissue[d] = 0;
        tissue[d + 1] = 255;
        tissue[d + 2] = 128;
        tissue[d + 3] = 128;
      }
    }

    let flow;
    if (prim.attributes._AV_FLOW !== undefined) {
      const acc = accessors[prim.attributes._AV_FLOW];
      if (acc?.type !== "VEC4" || acc.componentType !== 5120 || !acc.normalized || acc.count !== vCount)
        throw new Error("Invalid fiber flow attribute");
      const raw = decodeBufferView(bufferViews[acc.bufferView], binBytes);
      if (raw.byteLength !== vCount * 4) throw new Error("Invalid fiber flow length");
      flow = new Int8Array(raw.buffer, raw.byteOffset, raw.byteLength);
    }
    const extras = node.extras ?? {};
    parts.push({
      structureId: extras.structure_id ?? parts.length,
      batchIndex: extras.batch_index ?? parts.length,
      zaName: extras.za_name ?? node.name ?? "",
      positions,
      normals,
      tissue,
      flow,
      hasTissueAttribute: Boolean(tisRaw),
      indices,
    });
    totalVertices += vCount;
    totalIndices += iCount;
  }

  return {
    parts,
    totalVertices,
    totalIndices,
    decodeMs: performance.now() - t0,
  };
}

function decodeBufferView(bv, binBytes) {
  const ext = bv.extensions?.EXT_meshopt_compression;
  if (!ext) {
    const start = bv.byteOffset ?? 0;
    return binBytes.subarray(start, start + bv.byteLength);
  }
  const srcStart = ext.byteOffset ?? 0;
  const src = binBytes.subarray(srcStart, srcStart + ext.byteLength);
  const dst = new Uint8Array(ext.count * ext.byteStride);
  MeshoptDecoder.decodeGltfBuffer(
    dst,
    ext.count,
    ext.byteStride,
    src,
    ext.mode,
    ext.filter ?? "NONE"
  );
  return dst;
}
