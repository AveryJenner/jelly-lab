// tetrahedralMesh.js — 低精度四面体体积网格（物理网格）
// 流程：
//  1) 在静止空间建立规则六面体晶格（y 方向从地面 y=0 起，保证底部节点层平整）
//  2) 用 SDF 采样筛选与模型内部相交的有效单元，只保留最大连通分量
//  3) 区域标签（label）：不同标签（如上下颌、不同章鱼腕）之间共享的节点被复制，
//     从而在物理网格中形成真实的"切口"（嘴裂、腕与腕之间分离）
//  4) 每个六面体按 (i+j+k) 奇偶交替拆为 5 个四面体，保证相邻单元共享面三角剖分一致
//  5) 表面附近的外侧节点沿 SDF 梯度吸附到表面，并检查四面体不翻转、不退化

import { gradient } from './sdf.js';

// 立方体 8 个角：bit0 = x, bit1 = y, bit2 = z
const CORNER = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
// 偶性角：v0(000) v3(110) v5(101) v6(011)；奇性角：v1(100) v2(010) v4(001) v7(111)
const SPLIT_A = [[0, 3, 5, 6], [1, 0, 3, 5], [2, 0, 3, 6], [4, 0, 5, 6], [7, 3, 5, 6]];
const SPLIT_B = [[1, 2, 4, 7], [0, 1, 2, 4], [3, 1, 2, 7], [5, 1, 4, 7], [6, 2, 4, 7]];

export function tetVolume(P, a, b, c, d) {
  const ax = P[b * 3] - P[a * 3], ay = P[b * 3 + 1] - P[a * 3 + 1], az = P[b * 3 + 2] - P[a * 3 + 2];
  const bx = P[c * 3] - P[a * 3], by = P[c * 3 + 1] - P[a * 3 + 1], bz = P[c * 3 + 2] - P[a * 3 + 2];
  const cx = P[d * 3] - P[a * 3], cy = P[d * 3 + 1] - P[a * 3 + 1], cz = P[d * 3 + 2] - P[a * 3 + 2];
  // V = dot(x1-x0, cross(x2-x0, x3-x0)) / 6
  return (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
}

export function buildTetMesh(sdf, bmin, bmax, cell, opts = {}) {
  const labelFn = opts.labelFn || null;
  const nx = Math.ceil((bmax[0] - bmin[0]) / cell) + 2;
  const nz = Math.ceil((bmax[2] - bmin[2]) / cell) + 2;
  const ny = Math.ceil(bmax[1] / cell) + 1;
  const x0 = (bmin[0] + bmax[0]) / 2 - (nx * cell) / 2;
  const z0 = (bmin[2] + bmax[2]) / 2 - (nz * cell) / 2;
  const y0 = 0;
  const NX = nx + 1, NY = ny + 1, NZ = nz + 1;
  const lid = (i, j, k) => i + NX * (j + NY * k);
  const cid = (i, j, k) => i + nx * (j + ny * k);

  // 晶格节点处 SDF
  const nodeVal = new Float32Array(NX * NY * NZ);
  for (let k = 0; k < NZ; k++) for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++)
    nodeVal[lid(i, j, k)] = sdf(x0 + i * cell, y0 + j * cell, z0 + k * cell);

  // ---------- 有效单元 ----------
  const thr = opts.threshold ?? 0.3 * cell;
  const active = new Uint8Array(nx * ny * nz);
  const h = cell / 2;
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const cx = x0 + (i + 0.5) * cell, cy = y0 + (j + 0.5) * cell, cz = z0 + (k + 0.5) * cell;
    let m = sdf(cx, cy, cz);
    for (let c = 0; c < 8; c++) m = Math.min(m, nodeVal[lid(i + CORNER[c][0], j + CORNER[c][1], k + CORNER[c][2])] + 0.25 * cell);
    if (m > thr) {
      // 面中心补充采样，捕捉薄鳍
      m = Math.min(m, sdf(cx - h, cy, cz), sdf(cx + h, cy, cz), sdf(cx, cy - h, cz), sdf(cx, cy + h, cz), sdf(cx, cy, cz - h), sdf(cx, cy, cz + h));
    }
    if (m < thr) active[cid(i, j, k)] = 1;
  }
  // 最大面连通分量
  {
    const comp = new Int32Array(nx * ny * nz).fill(-1);
    let best = -1, bestSize = 0, nc = 0;
    const stack = [];
    for (let s = 0; s < active.length; s++) {
      if (!active[s] || comp[s] >= 0) continue;
      let size = 0; stack.push(s); comp[s] = nc;
      while (stack.length) {
        const q = stack.pop(); size++;
        const i = q % nx, j = ((q / nx) | 0) % ny, k = (q / (nx * ny)) | 0;
        const nb = [[i - 1, j, k], [i + 1, j, k], [i, j - 1, k], [i, j + 1, k], [i, j, k - 1], [i, j, k + 1]];
        for (const [a, b, c] of nb) {
          if (a < 0 || b < 0 || c < 0 || a >= nx || b >= ny || c >= nz) continue;
          const r = cid(a, b, c);
          if (active[r] && comp[r] < 0) { comp[r] = nc; stack.push(r); }
        }
      }
      if (size > bestSize) { bestSize = size; best = nc; }
      nc++;
    }
    for (let s = 0; s < active.length; s++) if (active[s] && comp[s] !== best) active[s] = 0;
  }

  // ---------- 单元标签与节点复制 ----------
  const cellLabel = new Uint8Array(nx * ny * nz);
  const nodeLabels = new Map(); // 晶格节点 -> 相邻非零标签集合（位掩码）
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const c = cid(i, j, k);
    if (!active[c]) continue;
    const L = labelFn ? labelFn(x0 + (i + 0.5) * cell, y0 + (j + 0.5) * cell, z0 + (k + 0.5) * cell) : 0;
    cellLabel[c] = L;
    if (L > 0) for (let t = 0; t < 8; t++) {
      const n = lid(i + CORNER[t][0], j + CORNER[t][1], k + CORNER[t][2]);
      nodeLabels.set(n, (nodeLabels.get(n) || 0) | (1 << (L - 1)));
    }
  }
  const nodeMap = new Map(); // key = latticeNode*32 + slot
  const rest = [];
  const nodeLattice = [];
  const keyFor = (n, L) => {
    const mask = nodeLabels.get(n) || 0;
    // 只有当节点同时接触两个以上不同非零标签时才复制
    if (mask && (mask & (mask - 1))) {
      let slot;
      if (L > 0) slot = L;
      else { slot = 1; while (!(mask & (1 << (slot - 1)))) slot++; } // 0 标签单元连接最小标签副本
      return n * 32 + slot;
    }
    return n * 32;
  };
  const getNode = (n, L) => {
    const key = keyFor(n, L);
    let v = nodeMap.get(key);
    if (v === undefined) {
      v = rest.length / 3;
      nodeMap.set(key, v);
      const i = n % NX, j = ((n / NX) | 0) % NY, k = (n / (NX * NY)) | 0;
      rest.push(x0 + i * cell, y0 + j * cell, z0 + k * cell);
      nodeLattice.push(n);
    }
    return v;
  };

  // ---------- 5 四面体剖分 ----------
  const tets = [], tetLabel = [], tetCell = [];
  const cellTetStart = new Int32Array(nx * ny * nz).fill(-1);
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const c = cid(i, j, k);
    if (!active[c]) continue;
    const L = cellLabel[c];
    const v = [];
    for (let t = 0; t < 8; t++) v.push(getNode(lid(i + CORNER[t][0], j + CORNER[t][1], k + CORNER[t][2]), L));
    const split = (i + j + k) & 1 ? SPLIT_B : SPLIT_A;
    cellTetStart[c] = tets.length / 4;
    for (const s of split) { tets.push(v[s[0]], v[s[1]], v[s[2]], v[s[3]]); tetLabel.push(L); tetCell.push(c); }
  }
  const P = new Float32Array(rest);
  const T = new Int32Array(tets);
  const nT = T.length / 4, nN = P.length / 3;
  // 统一为正体积朝向
  for (let t = 0; t < nT; t++) {
    if (tetVolume(P, T[t * 4], T[t * 4 + 1], T[t * 4 + 2], T[t * 4 + 3]) < 0) {
      const a = T[t * 4 + 2]; T[t * 4 + 2] = T[t * 4 + 3]; T[t * 4 + 3] = a;
    }
  }
  const lattVol = cell * cell * cell / 6; // 未吸附前：4 个角四面体 = c³/6，中心四面体 = c³/3

  // ---------- 节点到四面体邻接 ----------
  const nodeTets = Array.from({ length: nN }, () => []);
  for (let t = 0; t < nT; t++) for (let q = 0; q < 4; q++) nodeTets[T[t * 4 + q]].push(t);
  const origVol = new Float32Array(nT);
  for (let t = 0; t < nT; t++) origVol[t] = tetVolume(P, T[t * 4], T[t * 4 + 1], T[t * 4 + 2], T[t * 4 + 3]);

  // ---------- 表面吸附 ----------
  if (opts.snap !== false) {
    const orig = P.slice();
    const moved = new Uint8Array(nN);
    for (let n = 0; n < nN; n++) {
      const x = P[n * 3], y = P[n * 3 + 1], z = P[n * 3 + 2];
      const d = sdf(x, y, z);
      if (d <= 0) continue;
      const g = gradient(sdf, x, y, z, cell * 0.05);
      const m = Math.min(d, 0.55 * cell);
      let gx = g[0], gy = g[1], gz = g[2];
      if (y < 1e-6) { gy = 0; const l = Math.hypot(gx, gz) || 1; gx /= l; gz /= l; } // 地面层只做水平吸附
      P[n * 3] = x - gx * m; P[n * 3 + 1] = Math.max(y - gy * m, 0); P[n * 3 + 2] = z - gz * m;
      moved[n] = 1;
    }
    // 防翻转：退化/翻转的四面体，其节点向原位回退
    for (let pass = 0; pass < 6; pass++) {
      let bad = 0;
      for (let t = 0; t < nT; t++) {
        const V = tetVolume(P, T[t * 4], T[t * 4 + 1], T[t * 4 + 2], T[t * 4 + 3]);
        if (V < 0.25 * origVol[t]) {
          bad++;
          for (let q = 0; q < 4; q++) {
            const n = T[t * 4 + q];
            if (!moved[n]) continue;
            const f = pass < 5 ? 0.5 : 1.0;
            for (let c = 0; c < 3; c++) P[n * 3 + c] = P[n * 3 + c] + (orig[n * 3 + c] - P[n * 3 + c]) * f;
          }
        }
      }
      if (!bad) break;
    }
  }

  // ---------- 静止数据 ----------
  const restVol = new Float32Array(nT);
  const DmInv = new Float32Array(nT * 9);
  for (let t = 0; t < nT; t++) {
    const [a, b, c, d] = [T[t * 4], T[t * 4 + 1], T[t * 4 + 2], T[t * 4 + 3]];
    restVol[t] = tetVolume(P, a, b, c, d);
    // Dm = [x1-x0, x2-x0, x3-x0]（列）；求逆用于形变梯度 F = Ds * Dm^-1 与重心坐标
    const m = [P[b * 3] - P[a * 3], P[b * 3 + 1] - P[a * 3 + 1], P[b * 3 + 2] - P[a * 3 + 2],
      P[c * 3] - P[a * 3], P[c * 3 + 1] - P[a * 3 + 1], P[c * 3 + 2] - P[a * 3 + 2],
      P[d * 3] - P[a * 3], P[d * 3 + 1] - P[a * 3 + 1], P[d * 3 + 2] - P[a * 3 + 2]];
    inv3(m, DmInv, t * 9);
  }
  // 边（去重）
  const edgeSet = new Set(), edges = [];
  const PAIRS = [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3]];
  for (let t = 0; t < nT; t++) for (const [p, q] of PAIRS) {
    let a = T[t * 4 + p], b = T[t * 4 + q]; if (a > b) { const x = a; a = b; b = x; }
    const key = a * 1048576 + b;
    if (!edgeSet.has(key)) { edgeSet.add(key); edges.push(a, b); }
  }
  // 表面节点（只出现一次的三角面上的节点）
  const faceCount = new Map();
  const FACES = [[0, 1, 2], [0, 1, 3], [0, 2, 3], [1, 2, 3]];
  for (let t = 0; t < nT; t++) for (const f of FACES) {
    const v = [T[t * 4 + f[0]], T[t * 4 + f[1]], T[t * 4 + f[2]]].sort((x, y) => x - y);
    const key = v[0] + ',' + v[1] + ',' + v[2];
    faceCount.set(key, (faceCount.get(key) || 0) + 1);
  }
  const surface = new Uint8Array(nN);
  for (const [k, c] of faceCount) if (c === 1) for (const v of k.split(',')) surface[+v] = 1;
  // 节点标签：取所在非零标签单元的标签（用于动作驱动区域划分）
  const nodeLabel = new Uint8Array(nN);
  for (let t = 0; t < nT; t++) { const L = tetLabel[t]; if (L) for (let q = 0; q < 4; q++) if (!nodeLabel[T[t * 4 + q]]) nodeLabel[T[t * 4 + q]] = L; }

  return {
    nodeCount: nN, tetCount: nT, rest: P, tets: T, tetLabel: new Uint8Array(tetLabel), tetCell: new Int32Array(tetCell),
    restVol, DmInv, edges: new Int32Array(edges), surface, nodeTets, nodeLabel,
    lattice: { x0, y0, z0, cell, nx, ny, nz }, cellTetStart, cellLabel,
  };
}

// 3x3 矩阵求逆（列主序 m[col*3+row]），写入 out[o..o+9]
export function inv3(m, out, o = 0) {
  const a = m[0], b = m[3], c = m[6], d = m[1], e = m[4], f = m[7], g = m[2], h = m[5], i = m[8];
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  const id = Math.abs(det) > 1e-20 ? 1 / det : 0;
  // 逆矩阵（行主序元素 r_ij），再按列主序写出
  const r00 = A * id, r01 = -(b * i - c * h) * id, r02 = (b * f - c * e) * id;
  const r10 = B * id, r11 = (a * i - c * g) * id, r12 = -(a * f - c * d) * id;
  const r20 = C * id, r21 = -(a * h - b * g) * id, r22 = (a * e - b * d) * id;
  out[o] = r00; out[o + 1] = r10; out[o + 2] = r20;
  out[o + 3] = r01; out[o + 4] = r11; out[o + 5] = r21;
  out[o + 6] = r02; out[o + 7] = r12; out[o + 8] = r22;
  return out;
}
