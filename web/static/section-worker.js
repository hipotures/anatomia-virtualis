// Intersect each part in section space. Only unambiguous cycles can be filled.
export function contours(positions, indices, matrix) {
  const edges = [],
    neighbors = new Map(),
    points = new Map();
  const depth = new Float64Array(positions.length / 3);
  for (let i = 0; i < depth.length; i++) {
    depth[i] =
      matrix[2] * positions[i * 3] +
      matrix[6] * positions[i * 3 + 1] +
      matrix[10] * positions[i * 3 + 2] +
      matrix[14];
  }
  function crossing(i, j) {
    const t = depth[i] / (depth[i] - depth[j]);
    const v = (k) => positions[3 * i + k] * (1 - t) + positions[3 * j + k] * t;
    const x = v(0),
      y = v(1),
      z = v(2);
    const coord = (k) => matrix[k] * x + matrix[k + 4] * y + matrix[k + 8] * z + matrix[k + 12];
    const p = [coord(0), coord(1)];
    const key = p.map((n) => Math.round(n * 1e7)).join(",");
    points.set(key, p);
    return key;
  }
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i],
      b = indices[i + 1],
      c = indices[i + 2];
    const sa = depth[a] >= 0,
      sb = depth[b] >= 0,
      sc = depth[c] >= 0;
    if (sa === sb && sa === sc) continue;
    const u = sa !== sb ? crossing(a, b) : crossing(a, c);
    const v = sb !== sc ? crossing(b, c) : crossing(c, a);
    if (u === v) continue;
    for (const k of [u, v]) {
      if (!neighbors.has(k)) neighbors.set(k, []);
      neighbors.get(k).push(edges.length);
    }
    edges.push([u, v]);
  }
  const lines = [];
  const used = new Set();
  for (let i = 0; i < edges.length; i++) {
    if (used.has(i)) continue;
    let [start, end] = edges[i];
    const path = [points.get(start), points.get(end)];
    used.add(i);
    while (end !== start && neighbors.get(end).length === 2) {
      const next = neighbors.get(end).find((n) => !used.has(n));
      if (next === undefined) break;
      used.add(next);
      const [a, b] = edges[next];
      end = a === end ? b : a;
      path.push(points.get(end));
    }
    lines.push({ path, closed: end === start && path.length > 3 && neighbors.get(start).length === 2 });
  }
  return lines;
}
if (typeof self !== "undefined" && !self.document)
  self.onmessage = ({ data }) => {
    const result = [];
    for (const part of data.parts) {
      const lines = contours(part.positions, part.indices, part.matrix);
      if (lines.length) result.push({ color: part.color, lines });
    }
    self.postMessage({ id: data.id, result });
  };
