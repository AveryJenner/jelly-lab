// sdf.js — 有符号距离场（SDF）基础形状与布尔运算
// 约定：所有 SDF 为函数 (x, y, z) => 距离；内部为负，外部为正。
// 部分形状（椭球、扫掠椭圆、鳍）为近似距离（Lipschitz ≈ 1），
// 对 Surface Nets 抽取与平滑融合已足够稳定。

const hypot2 = (a, b) => Math.sqrt(a * a + b * b);
const hypot3 = (a, b, c) => Math.sqrt(a * a + b * b + c * c);

// ---------------- 基础形状 ----------------
export function sphere(c, r) {
  const [cx, cy, cz] = c;
  return (x, y, z) => hypot3(x - cx, y - cy, z - cz) - r;
}

// 椭球（Inigo Quilez 近似：k0*(k0-1)/k1）
export function ellipsoid(c, r) {
  const [cx, cy, cz] = c, [rx, ry, rz] = r;
  return (x, y, z) => {
    const px = (x - cx), py = (y - cy), pz = (z - cz);
    const k0 = hypot3(px / rx, py / ry, pz / rz);
    const k1 = hypot3(px / (rx * rx), py / (ry * ry), pz / (rz * rz));
    return k1 < 1e-9 ? -Math.min(rx, ry, rz) : (k0 * (k0 - 1)) / k1;
  };
}

// 带旋转的椭球：axes 为三个正交单位轴（局部 X/Y/Z 在世界中的方向）
export function orientedEllipsoid(c, r, ax, ay, az) {
  const e = ellipsoid([0, 0, 0], r);
  return (x, y, z) => {
    const px = x - c[0], py = y - c[1], pz = z - c[2];
    return e(px * ax[0] + py * ax[1] + pz * ax[2], px * ay[0] + py * ay[1] + pz * ay[2], px * az[0] + py * az[1] + pz * az[2]);
  };
}

export function capsule(a, b, r) {
  const bax = b[0] - a[0], bay = b[1] - a[1], baz = b[2] - a[2];
  const l2 = bax * bax + bay * bay + baz * baz;
  return (x, y, z) => {
    const pax = x - a[0], pay = y - a[1], paz = z - a[2];
    let h = (pax * bax + pay * bay + paz * baz) / l2;
    h = h < 0 ? 0 : h > 1 ? 1 : h;
    return hypot3(pax - bax * h, pay - bay * h, paz - baz * h) - r;
  };
}

// 圆锥台胶囊 / Rounded Cone（IQ 精确解）：端点 a 半径 r1，端点 b 半径 r2
export function roundCone(a, b, r1, r2) {
  const bax = b[0] - a[0], bay = b[1] - a[1], baz = b[2] - a[2];
  const l2 = bax * bax + bay * bay + baz * baz;
  const rr = r1 - r2, a2 = l2 - rr * rr, il2 = 1 / l2;
  return (x, y, z) => roundConeEval(x - a[0], y - a[1], z - a[2], bax, bay, baz, l2, rr, a2, il2, r1, r2);
}
function roundConeEval(pax, pay, paz, bax, bay, baz, l2, rr, a2, il2, r1, r2) {
  const yv = pax * bax + pay * bay + paz * baz;
  const zv = yv - l2;
  const xx = pax * l2 - bax * yv, xy = pay * l2 - bay * yv, xz = paz * l2 - baz * yv;
  const x2 = xx * xx + xy * xy + xz * xz;
  const y2 = yv * yv * l2, z2 = zv * zv * l2;
  const k = Math.sign(rr) * rr * rr * x2;
  if (Math.sign(zv) * a2 * z2 > k) return Math.sqrt(x2 + z2) * il2 - r2;
  if (Math.sign(yv) * a2 * y2 < k) return Math.sqrt(x2 + y2) * il2 - r1;
  return (Math.sqrt(x2 * a2 * il2) + yv * rr) * il2 - r1;
}
export const taperedCapsule = roundCone;

export function roundedBox(c, half, r) {
  return (x, y, z) => {
    const qx = Math.abs(x - c[0]) - half[0] + r, qy = Math.abs(y - c[1]) - half[1] + r, qz = Math.abs(z - c[2]) - half[2] + r;
    return hypot3(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, Math.max(qy, qz)), 0) - r;
  };
}

// ---------------- 可变半径曲线（Variable Radius Curve） ----------------
// pts: [[x,y,z],...]，radii: 每个点的半径。用逐段 Round Cone 的最小值表示。
// 带 AABB 剔除：远离曲线包围盒时直接返回到包围盒的距离（下界）。
export function variableRadiusCurve(pts, radii, margin = 0.2) {
  const segs = [];
  let mnx = 1e9, mny = 1e9, mnz = 1e9, mxx = -1e9, mxy = -1e9, mxz = -1e9;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], r = radii[i];
    mnx = Math.min(mnx, p[0] - r); mny = Math.min(mny, p[1] - r); mnz = Math.min(mnz, p[2] - r);
    mxx = Math.max(mxx, p[0] + r); mxy = Math.max(mxy, p[1] + r); mxz = Math.max(mxz, p[2] + r);
  }
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    const bax = b[0] - a[0], bay = b[1] - a[1], baz = b[2] - a[2];
    const l2 = Math.max(bax * bax + bay * bay + baz * baz, 1e-10);
    let r1 = radii[i], r2 = radii[i + 1];
    // 保证 |r1-r2| < 段长，避免退化
    const lmax = Math.sqrt(l2) * 0.98;
    if (Math.abs(r1 - r2) > lmax) r2 = r1 - Math.sign(r1 - r2) * lmax;
    const rr = r1 - r2;
    segs.push({ ax: a[0], ay: a[1], az: a[2], bax, bay, baz, l2, rr, a2: l2 - rr * rr, il2: 1 / l2, r1, r2,
      cx: (a[0] + b[0]) / 2, cy: (a[1] + b[1]) / 2, cz: (a[2] + b[2]) / 2, br: Math.sqrt(l2) / 2 + Math.max(r1, r2) });
  }
  return (x, y, z) => {
    const dx = Math.max(mnx - x, 0, x - mxx), dy = Math.max(mny - y, 0, y - mxy), dz = Math.max(mnz - z, 0, z - mxz);
    const db = hypot3(dx, dy, dz);
    if (db > margin) return db;
    let d = 1e9;
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      // 粗剔除：包围球距离已大于当前最优值时跳过
      const sb = hypot3(x - s.cx, y - s.cy, z - s.cz) - s.br;
      if (sb > d) continue;
      const v = roundConeEval(x - s.ax, y - s.ay, z - s.az, s.bax, s.bay, s.baz, s.l2, s.rr, s.a2, s.il2, s.r1, s.r2);
      if (v < d) d = v;
    }
    return d;
  };
}

// ---------------- 沿曲线扫掠的椭圆截面（Swept Elliptical Cross Section） ----------------
// samples: [{p:[x,y,z], w: 侧向半宽, ht: 上半高, hb: 下半高, roll: 截面旋转}]
// 局部坐标系：T = 曲线切线，B = 侧向（T × 世界上方向），N = B × T（截面"上"方向）。
// 截面为上下不对称的双半椭圆，可表现扁平腹部与高耸背部。
export function sweptEllipse(samples) {
  const n = samples.length;
  const P = [], T = [], B = [], N = [], W = [], HT = [], HB = [], L = [];
  for (let i = 0; i < n; i++) {
    const a = samples[Math.max(i - 1, 0)].p, b = samples[Math.min(i + 1, n - 1)].p;
    let t = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const tl = hypot3(t[0], t[1], t[2]); t = [t[0] / tl, t[1] / tl, t[2] / tl];
    let bb = [-t[2], 0, t[0]]; // cross(t, up)
    const bl = hypot2(bb[0], bb[2]) || 1; bb = [bb[0] / bl, 0, bb[2] / bl];
    let nn = [bb[1] * t[2] - bb[2] * t[1], bb[2] * t[0] - bb[0] * t[2], bb[0] * t[1] - bb[1] * t[0]];
    const roll = samples[i].roll || 0;
    if (roll) {
      const c = Math.cos(roll), s = Math.sin(roll);
      const b2 = [bb[0] * c + nn[0] * s, bb[1] * c + nn[1] * s, bb[2] * c + nn[2] * s];
      nn = [nn[0] * c - bb[0] * s, nn[1] * c - bb[1] * s, nn[2] * c - bb[2] * s];
      bb = b2;
    }
    P.push(samples[i].p); T.push(t); B.push(bb); N.push(nn);
    W.push(samples[i].w); HT.push(samples[i].ht); HB.push(samples[i].hb);
  }
  for (let i = 0; i < n - 1; i++) L.push(hypot3(P[i + 1][0] - P[i][0], P[i + 1][1] - P[i][1], P[i + 1][2] - P[i][2]));
  let rmax = 0; for (let i = 0; i < n; i++) rmax = Math.max(rmax, W[i], HT[i], HB[i]);
  return (x, y, z) => {
    // 找到最近线段（以中心线距离为准）
    let best = 1e18, bi = 0, bt = 0;
    for (let i = 0; i < n - 1; i++) {
      const a = P[i], b = P[i + 1];
      const ex = b[0] - a[0], ey = b[1] - a[1], ez = b[2] - a[2];
      let t = ((x - a[0]) * ex + (y - a[1]) * ey + (z - a[2]) * ez) / (L[i] * L[i]);
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const qx = a[0] + ex * t - x, qy = a[1] + ey * t - y, qz = a[2] + ez * t - z;
      const d2 = qx * qx + qy * qy + qz * qz;
      if (d2 < best) { best = d2; bi = i; bt = t; }
    }
    if (best > (rmax + 0.3) * (rmax + 0.3)) return Math.sqrt(best) - rmax;
    const i = bi, t = bt, s = 1 - t;
    const cx = P[i][0] * s + P[i + 1][0] * t, cy = P[i][1] * s + P[i + 1][1] * t, cz = P[i][2] * s + P[i + 1][2] * t;
    const tx = T[i][0] * s + T[i + 1][0] * t, ty = T[i][1] * s + T[i + 1][1] * t, tz = T[i][2] * s + T[i + 1][2] * t;
    const bx = B[i][0] * s + B[i + 1][0] * t, by = B[i][1] * s + B[i + 1][1] * t, bz = B[i][2] * s + B[i + 1][2] * t;
    const nx = N[i][0] * s + N[i + 1][0] * t, ny = N[i][1] * s + N[i + 1][1] * t, nz = N[i][2] * s + N[i + 1][2] * t;
    const w = Math.max(W[i] * s + W[i + 1] * t, 1e-4);
    const ht = Math.max(HT[i] * s + HT[i + 1] * t, 1e-4), hb = Math.max(HB[i] * s + HB[i + 1] * t, 1e-4);
    const px = x - cx, py = y - cy, pz = z - cz;
    const along = px * tx + py * ty + pz * tz;
    const u = px * bx + py * by + pz * bz;
    const v = px * nx + py * ny + pz * nz;
    const h = v > 0 ? ht : hb;
    // 2D 椭圆近似距离
    const k0 = hypot2(u / w, v / h), k1 = hypot2(u / (w * w), v / (h * h));
    let d = k1 < 1e-9 ? -Math.min(w, h) : (k0 * (k0 - 1)) / k1;
    // 曲线两端外侧：叠加沿切线方向的距离，形成圆润端头
    const endOut = (i === 0 && t === 0 && along < 0) ? -along : (i === n - 2 && t === 1 && along > 0) ? along : 0;
    if (endOut > 0) d = d > 0 ? hypot2(d, endOut) : Math.max(d, endOut - 0) ;
    return d;
  };
}

// ---------------- 弯曲拉伸鳍（Extruded Curved Fin） ----------------
// 在局部平面 (origin, U, V) 内定义 2D 中心线 pts2 及半弦长 chord；W = U×V 为厚度方向。
// 截面为透镜形：厚度在弦中部最大、向前后缘变薄，鳍从根部到尖端整体变薄。
export function curvedFin(origin, U, V, pts2, chord, thick, round = 0.004) {
  const W = [U[1] * V[2] - U[2] * V[1], U[2] * V[0] - U[0] * V[2], U[0] * V[1] - U[1] * V[0]];
  const n = pts2.length;
  let rmax = 0, mn = [1e9, 1e9], mx = [-1e9, -1e9];
  for (let i = 0; i < n; i++) {
    rmax = Math.max(rmax, chord[i]);
    mn[0] = Math.min(mn[0], pts2[i][0] - chord[i]); mn[1] = Math.min(mn[1], pts2[i][1] - chord[i]);
    mx[0] = Math.max(mx[0], pts2[i][0] + chord[i]); mx[1] = Math.max(mx[1], pts2[i][1] + chord[i]);
  }
  let tmax = 0; for (const t of thick) tmax = Math.max(tmax, t);
  return (x, y, z) => {
    const px = x - origin[0], py = y - origin[1], pz = z - origin[2];
    const a = px * U[0] + py * U[1] + pz * U[2];
    const b = px * V[0] + py * V[1] + pz * V[2];
    const c = px * W[0] + py * W[1] + pz * W[2];
    // 包围盒剔除
    const ox = Math.max(mn[0] - a, 0, a - mx[0]), oy = Math.max(mn[1] - b, 0, b - mx[1]), oz = Math.max(Math.abs(c) - tmax, 0);
    const ob = hypot3(ox, oy, oz);
    if (ob > 0.15) return ob;
    // 2D 可变半径曲线距离
    let d2 = 1e9, tb = 0, ib = 0, dc = 0;
    for (let i = 0; i < n - 1; i++) {
      const p0 = pts2[i], p1 = pts2[i + 1];
      const ex = p1[0] - p0[0], ey = p1[1] - p0[1];
      const l2 = ex * ex + ey * ey;
      let t = ((a - p0[0]) * ex + (b - p0[1]) * ey) / l2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const dist = hypot2(a - p0[0] - ex * t, b - p0[1] - ey * t);
      const r = chord[i] + (chord[i + 1] - chord[i]) * t;
      const v = dist - r;
      if (v < d2) { d2 = v; tb = t; ib = i; dc = dist; }
    }
    const r = chord[ib] + (chord[ib + 1] - chord[ib]) * tb;
    const th = thick[ib] + (thick[ib + 1] - thick[ib]) * tb;
    const q = Math.min(dc / Math.max(r, 1e-4), 1);
    const lens = th * (1 - q * q * (0.35 + 0.65 * q * q)) + round; // 平滑透镜截面（边缘薄、中部厚）
    const dz = Math.abs(c) - lens;
    // 圆角组合
    if (d2 > 0 && dz > 0) return hypot2(d2, dz);
    return Math.max(d2, dz);
  };
}

// ---------------- 布尔运算 ----------------
// 多项式平滑最小值（Smooth Union）
export function smin(a, b, k) {
  if (k <= 0) return Math.min(a, b);
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}
export function smax(a, b, k) { return -smin(-a, -b, k); }

export const union = (...fs) => (x, y, z) => { let d = 1e9; for (const f of fs) d = Math.min(d, f(x, y, z)); return d; };
export const smoothUnion = (f, g, k) => (x, y, z) => smin(f(x, y, z), g(x, y, z), k);
export const smoothSubtract = (f, g, k) => (x, y, z) => smax(f(x, y, z), -g(x, y, z), k); // f 减去 g
export const smoothIntersect = (f, g, k) => (x, y, z) => smax(f(x, y, z), g(x, y, z), k);

// 地面裁切：让模型底部形成平整接触面（y >= 0）
export const groundClip = (f, k = 0.02) => (x, y, z) => smax(f(x, y, z), -y, k);

// ---------------- 程序化噪声（用于乳突、皮肤起伏） ----------------
function hash3(i, j, k) {
  let h = (i * 374761393 + j * 668265263 + k * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h & 0xffff) / 65535;
}
export function valueNoise3(x, y, z) {
  const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z);
  const fx = x - i, fy = y - j, fz = z - k;
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy), uz = fz * fz * (3 - 2 * fz);
  const l = (a, b, t) => a + (b - a) * t;
  return l(
    l(l(hash3(i, j, k), hash3(i + 1, j, k), ux), l(hash3(i, j + 1, k), hash3(i + 1, j + 1, k), ux), uy),
    l(l(hash3(i, j, k + 1), hash3(i + 1, j, k + 1), ux), l(hash3(i, j + 1, k + 1), hash3(i + 1, j + 1, k + 1), ux), uy),
    uz);
}
// 胞状噪声（Worley）用于离散的小乳突
export function worley3(x, y, z) {
  const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z);
  let d = 9;
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) {
    const ii = i + a, jj = j + b, kk = k + c;
    const px = ii + hash3(ii, jj, kk), py = jj + hash3(ii + 17, jj, kk), pz = kk + hash3(ii, jj + 31, kk);
    const dd = (px - x) * (px - x) + (py - y) * (py - y) + (pz - z) * (pz - z);
    if (dd < d) d = dd;
  }
  return Math.sqrt(d);
}

// 数值梯度（中心差分）
export function gradient(f, x, y, z, e = 1e-3) {
  const gx = f(x + e, y, z) - f(x - e, y, z);
  const gy = f(x, y + e, z) - f(x, y - e, z);
  const gz = f(x, y, z + e) - f(x, y, z - e);
  const l = Math.sqrt(gx * gx + gy * gy + gz * gz) || 1;
  return [gx / l, gy / l, gz / l];
}
