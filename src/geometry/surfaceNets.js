// surfaceNets.js — 从 SDF 抽取连续、封闭、平滑的三角网格（Naive Surface Nets）
// 1) 在规则网格上采样 SDF（窄带加速：先粗网格，再只在表面附近精细求值）
// 2) 每个跨越零等值面的体素放置一个顶点（边交点均值 → 沿梯度投影到表面）
// 3) 每条符号变化的网格边生成一个四边形（4 个相邻体素顶点），拆成两个三角形
// 三角形绕序：从外部看为逆时针（CCW），法线指向外部。

import { gradient } from './sdf.js';

export function surfaceNets(sdf, bmin, bmax, step) {
  const pad = step * 2;
  const ox = bmin[0] - pad, oy = bmin[1] - pad, oz = bmin[2] - pad;
  const nx = Math.ceil((bmax[0] - bmin[0] + 2 * pad) / step) + 1;
  const ny = Math.ceil((bmax[1] - bmin[1] + 2 * pad) / step) + 1;
  const nz = Math.ceil((bmax[2] - bmin[2] + 2 * pad) / step) + 1;
  const N = nx * ny * nz;
  const val = new Float32Array(N);
  const done = new Uint8Array(N); // 防止粗网格边界上的点被重复求值
  const id = (i, j, k) => i + nx * (j + ny * k);

  // ---------- 窄带采样 ----------
  const C = 4;
  const cnx = Math.ceil((nx - 1) / C) + 1, cny = Math.ceil((ny - 1) / C) + 1, cnz = Math.ceil((nz - 1) / C) + 1;
  const coarse = new Float32Array(cnx * cny * cnz);
  for (let k = 0; k < cnz; k++) for (let j = 0; j < cny; j++) for (let i = 0; i < cnx; i++)
    coarse[i + cnx * (j + cny * k)] = sdf(ox + i * C * step, oy + j * C * step, oz + k * C * step);
  const diag = Math.sqrt(3) * C * step * 1.05;
  let exactCount = 0;
  for (let ck = 0; ck < cnz - 1; ck++) for (let cj = 0; cj < cny - 1; cj++) for (let ci = 0; ci < cnx - 1; ci++) {
    const c = [];
    let mn = 1e9, pos = 0, neg = 0;
    for (let t = 0; t < 8; t++) {
      const v = coarse[(ci + (t & 1)) + cnx * ((cj + ((t >> 1) & 1)) + cny * (ck + (t >> 2)))];
      c.push(v); mn = Math.min(mn, Math.abs(v)); if (v > 0) pos++; else neg++;
    }
    const far = (pos === 8 || neg === 8) && mn > diag;
    const i0 = ci * C, j0 = cj * C, k0 = ck * C;
    for (let dk = 0; dk <= C; dk++) {
      const k = k0 + dk; if (k >= nz) break;
      for (let dj = 0; dj <= C; dj++) {
        const j = j0 + dj; if (j >= ny) break;
        for (let di = 0; di <= C; di++) {
          const i = i0 + di; if (i >= nx) break;
          if (far) {
            if (done[id(i, j, k)]) continue;
            const u = di / C, v = dj / C, w = dk / C;
            const a = c[0] + (c[1] - c[0]) * u, b = c[2] + (c[3] - c[2]) * u;
            const e = c[4] + (c[5] - c[4]) * u, f = c[6] + (c[7] - c[6]) * u;
            val[id(i, j, k)] = (a + (b - a) * v) + ((e + (f - e) * v) - (a + (b - a) * v)) * w;
          } else {
            const q = id(i, j, k);
            if (done[q]) continue;
            val[q] = sdf(ox + i * step, oy + j * step, oz + k * step);
            done[q] = 1; exactCount++;
          }
        }
      }
    }
  }

  // ---------- 体素顶点 ----------
  const cnxv = nx - 1, cnyv = ny - 1, cnzv = nz - 1;
  const cellVert = new Int32Array(cnxv * cnyv * cnzv).fill(-1);
  const pos = [], nrm = [];
  const EDGES = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
  const cv = new Float32Array(8);
  for (let k = 0; k < cnzv; k++) for (let j = 0; j < cnyv; j++) for (let i = 0; i < cnxv; i++) {
    let mask = 0;
    for (let t = 0; t < 8; t++) {
      const v = val[id(i + (t & 1), j + ((t >> 1) & 1), k + (t >> 2))];
      cv[t] = v; if (v < 0) mask |= 1 << t;
    }
    if (mask === 0 || mask === 255) continue;
    let sx = 0, sy = 0, sz = 0, cnt = 0;
    for (const [a, b] of EDGES) {
      const va = cv[a], vb = cv[b];
      if ((va < 0) === (vb < 0)) continue;
      const t = va / (va - vb);
      const ax = a & 1, ay = (a >> 1) & 1, az = a >> 2;
      const bx = b & 1, by = (b >> 1) & 1, bz = b >> 2;
      sx += ax + (bx - ax) * t; sy += ay + (by - ay) * t; sz += az + (bz - az) * t; cnt++;
    }
    let px = ox + (i + sx / cnt) * step, py = oy + (j + sy / cnt) * step, pz = oz + (k + sz / cnt) * step;
    // 沿梯度投影到真实零等值面（限制在体素邻域内，避免跨越薄结构）
    for (let it = 0; it < 2; it++) {
      const d = sdf(px, py, pz);
      const g = gradient(sdf, px, py, pz, step * 0.25);
      const qx = px - g[0] * d, qy = py - g[1] * d, qz = pz - g[2] * d;
      const cx = ox + (i + 0.5) * step, cy = oy + (j + 0.5) * step, cz = oz + (k + 0.5) * step;
      const lim = step * 0.85;
      px = Math.min(Math.max(qx, cx - lim), cx + lim);
      py = Math.min(Math.max(qy, cy - lim), cy + lim);
      pz = Math.min(Math.max(qz, cz - lim), cz + lim);
    }
    const g = gradient(sdf, px, py, pz, step * 0.35);
    cellVert[i + cnxv * (j + cnyv * k)] = pos.length / 3;
    pos.push(px, py, pz); nrm.push(g[0], g[1], g[2]);
  }

  // ---------- 四边形 ----------
  const idx = [];
  const P = pos;
  const cvi = (i, j, k) => cellVert[i + cnxv * (j + cnyv * k)];
  const quad = (a, b, c, d, flip) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (flip) { const t = b; b = d; d = t; }
    // 选择较短对角线以获得更均匀的三角形
    const dac = (P[a * 3] - P[c * 3]) ** 2 + (P[a * 3 + 1] - P[c * 3 + 1]) ** 2 + (P[a * 3 + 2] - P[c * 3 + 2]) ** 2;
    const dbd = (P[b * 3] - P[d * 3]) ** 2 + (P[b * 3 + 1] - P[d * 3 + 1]) ** 2 + (P[b * 3 + 2] - P[d * 3 + 2]) ** 2;
    if (dac < dbd) idx.push(a, b, c, a, c, d);
    else idx.push(a, b, d, b, c, d);
  };
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const v0 = val[id(i, j, k)];
    const in0 = v0 < 0;
    // x 方向边：相邻 4 个体素 (i, j-1..j, k-1..k)
    if (i < cnxv && j > 0 && k > 0 && j < cnyv && k < cnzv) {
      const in1 = val[id(i + 1, j, k)] < 0;
      if (in0 !== in1) quad(cvi(i, j - 1, k - 1), cvi(i, j, k - 1), cvi(i, j, k), cvi(i, j - 1, k), !in0);
    }
    // y 方向边
    if (j < cnyv && i > 0 && k > 0 && i < cnxv && k < cnzv) {
      const in1 = val[id(i, j + 1, k)] < 0;
      if (in0 !== in1) quad(cvi(i - 1, j, k - 1), cvi(i - 1, j, k), cvi(i, j, k), cvi(i, j, k - 1), !in0);
    }
    // z 方向边
    if (k < cnzv && i > 0 && j > 0 && i < cnxv && j < cnyv) {
      const in1 = val[id(i, j, k + 1)] < 0;
      if (in0 !== in1) quad(cvi(i - 1, j - 1, k), cvi(i, j - 1, k), cvi(i, j, k), cvi(i - 1, j, k), !in0);
    }
  }

  const positions = new Float32Array(pos), normals = new Float32Array(nrm), indices = new Uint32Array(idx);
  // 网格有符号体积（散度定理），用于质量计算与绕序校验
  let vol = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 3, b = indices[t + 1] * 3, c = indices[t + 2] * 3;
    const ax = positions[a], ay = positions[a + 1], az = positions[a + 2];
    const bx = positions[b], by = positions[b + 1], bz = positions[b + 2];
    const cx = positions[c], cy = positions[c + 1], cz = positions[c + 2];
    vol += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
  }
  return { positions, normals, indices, volume: vol, stats: { grid: [nx, ny, nz], exact: exactCount } };
}
