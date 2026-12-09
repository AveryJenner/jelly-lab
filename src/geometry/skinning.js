// skinning.js — 渲染顶点到物理四面体的重心坐标绑定（CPU 预计算）
// 每个渲染顶点 p 绑定 4 个物理节点索引 + 4 个权重：
//   p = Σ w_i * x_i，其中 (w1,w2,w3) = Dm^-1 (p - x0)，w0 = 1 - w1 - w2 - w3
// 顶点在四面体内部时权重全部非负；位于模拟网格外侧的细节顶点选取"最近"的有效四面体，
// 权重允许为负，相当于用该四面体的局部仿射变换携带静止偏移（稳定外推绑定）。
// 运行时由 GPU Compute Shader（skinning.wgsl）完成蒙皮与法线变换。

export function bindPoints(points, count, mesh, labelOf = null) {
  const { rest, tets, DmInv, tetLabel, lattice, cellTetStart } = mesh;
  const { x0, y0, z0, cell, nx, ny, nz } = lattice;
  const idx = new Uint32Array(count * 4);
  const w = new Float32Array(count * 4);
  const tmp = [0, 0, 0, 0];
  let worst = 0;
  for (let v = 0; v < count; v++) {
    const px = points[v * 3], py = points[v * 3 + 1], pz = points[v * 3 + 2];
    const L = labelOf ? labelOf(v, px, py, pz) : 0;
    const ci = Math.floor((px - x0) / cell), cj = Math.floor((py - y0) / cell), ck = Math.floor((pz - z0) / cell);
    let best = -1e9, bt = -1, bl = [0, 0, 0, 0];
    for (let r = 1; r <= 4 && best < -0.02; r++) {
      // pass 0：严格匹配标签；pass 1：放宽到 0 标签
      for (let pass = 0; pass < 2; pass++) {
        for (let k = ck - r; k <= ck + r; k++) for (let j = cj - r; j <= cj + r; j++) for (let i = ci - r; i <= ci + r; i++) {
          if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) continue;
          const s = cellTetStart[i + nx * (j + ny * k)];
          if (s < 0) continue;
          for (let t = s; t < s + 5; t++) {
            const tl = tetLabel[t];
            if (pass === 0 ? (L !== tl && !(L === 0)) : (tl !== 0 && tl !== L)) continue;
            const a = tets[t * 4] * 3;
            const dx = px - rest[a], dy = py - rest[a + 1], dz = pz - rest[a + 2];
            const m = DmInv, o = t * 9;
            const l1 = m[o] * dx + m[o + 3] * dy + m[o + 6] * dz;
            const l2 = m[o + 1] * dx + m[o + 4] * dy + m[o + 7] * dz;
            const l3 = m[o + 2] * dx + m[o + 5] * dy + m[o + 8] * dz;
            const l0 = 1 - l1 - l2 - l3;
            // 评分：外侧越少越好（Σ负权重），并惩罚过大的正权重（避免细长四面体放大外推误差）
            const neg = Math.min(l0, 0) + Math.min(l1, 0) + Math.min(l2, 0) + Math.min(l3, 0);
            const big = Math.max(l0, l1, l2, l3) - 1;
            // 距离惩罚：避免外侧顶点被远处的大四面体"捕获"
            const cx = (rest[a] + rest[tets[t * 4 + 1] * 3] + rest[tets[t * 4 + 2] * 3] + rest[tets[t * 4 + 3] * 3]) * 0.25;
            const cy = (rest[a + 1] + rest[tets[t * 4 + 1] * 3 + 1] + rest[tets[t * 4 + 2] * 3 + 1] + rest[tets[t * 4 + 3] * 3 + 1]) * 0.25;
            const cz = (rest[a + 2] + rest[tets[t * 4 + 1] * 3 + 2] + rest[tets[t * 4 + 2] * 3 + 2] + rest[tets[t * 4 + 3] * 3 + 2]) * 0.25;
            const dist = Math.sqrt((px - cx) ** 2 + (py - cy) ** 2 + (pz - cz) ** 2) / cell;
            let mn = neg - 0.35 * Math.max(big, 0) - (neg < 0 ? 0.3 * dist : 0);
            if (L === 0 && tl !== 0) mn -= 0.02; // 无标签顶点优先绑定无标签区域
            if (mn > best) { best = mn; bt = t; bl = [l0, l1, l2, l3]; }
          }
        }
        if (bt >= 0) break;
      }
    }
    if (bt < 0) { bt = 0; bl = [1, 0, 0, 0]; }
    worst = Math.min(worst, best);
    for (let q = 0; q < 4; q++) { idx[v * 4 + q] = tets[bt * 4 + q]; w[v * 4 + q] = bl[q]; }
  }
  return { idx, w, worst };
}

// CPU 端蒙皮一个点（用于拾取、实时读数、喷水孔等追踪点）
export function skinPoint(x, idx, w, v, out = [0, 0, 0]) {
  let sx = 0, sy = 0, sz = 0;
  for (let q = 0; q < 4; q++) {
    const n = idx[v * 4 + q] * 3, ww = w[v * 4 + q];
    sx += x[n] * ww; sy += x[n + 1] * ww; sz += x[n + 2] * ww;
  }
  out[0] = sx; out[1] = sy; out[2] = sz;
  return out;
}
