// shapes.js — 模型共享的程序化建模辅助函数
import { gradient } from '../geometry/sdf.js';

// 非等距自然三次样条。先用三对角消元求节点二阶导，再逐段计算 C² 曲线。
function spline(x, y) {
  const n = x.length, m = new Float64Array(n), u = new Float64Array(n);
  for (let i = 1; i < n - 1; i++) {
    const a = x[i] - x[i - 1], b = x[i + 1] - x[i];
    const diag = 2 * (a + b) - a * u[i - 1];
    u[i] = b / diag;
    m[i] = (6 * ((y[i+1] - y[i]) / b - (y[i] - y[i-1]) / a) - a * m[i-1]) / diag;
  }
  for (let i = n - 2; i > 0; i--) m[i] -= u[i] * m[i+1];
  return (s) => {
    let i = 0;
    while (i < n - 2 && s > x[i+1]) i++;
    const h = x[i+1] - x[i], b = (s - x[i]) / h, a = 1 - b;
    return a*y[i] + b*y[i+1] + h*h/6 * ((a*a*a-a)*m[i] + (b*b*b-b)*m[i+1]);
  };
}

// 站位、两条中心线、半宽、高宽比。对半宽的平方插值，让端部自然收圆。
// 将同一截面函数沿身体、背鳍和胸鳍各自的主轴求值，不在相邻线段间切换。
export function loft(rows) {
  const x = rows.map(r => r[0]), lo = x[0], hi = x[x.length - 1];
  const a = spline(x, rows.map(r => r[1])), b = spline(x, rows.map(r => r[2]));
  const area = spline(x, rows.map(r => r[3] ** 2)), ratio = spline(x, rows.map(r => r[4]));
  const at = s => Math.max(lo, Math.min(s, hi));
  const width = s => Math.sqrt(Math.max(area(at(s)), 0.0001));
  function field(s, u, v) {
    const q = at(s), aspect = Math.max(0.08, ratio(q));
    const du = u - a(q), dv = (v - b(q)) / aspect;
    const r = Math.sqrt(Math.max(0, area(q)));
    const radial = Math.sqrt(du*du + dv*dv);
    // 截面外沿椭圆法向近似距离。超出两端时沿轴向闭合。
    const d = (radial - r) * (radial > 1e-7
      ? radial / Math.sqrt(du*du + dv*dv/(aspect*aspect)) : Math.min(1, aspect));
    if (s === q) return d;
    return Math.hypot(s - q, Math.max(0, d));
  }
  return { field, width, height: s => width(s) * ratio(at(s)), center: s => b(at(s)) };
}


// 从 origin 沿 dir 步进直到穿出 SDF 表面，返回表面点与外法线
export function surfacePoint(sdf, origin, dir, maxDist = 1.5) {
  let t = 0, p = origin.slice();
  let prev = sdf(p[0], p[1], p[2]);
  for (let i = 0; i < 400 && t < maxDist; i++) {
    t += 0.004;
    p = [origin[0] + dir[0] * t, origin[1] + dir[1] * t, origin[2] + dir[2] * t];
    const d = sdf(p[0], p[1], p[2]);
    if (prev < 0 && d >= 0) {
      // 二分细化
      let a = t - 0.004, b = t;
      for (let k = 0; k < 20; k++) {
        const m = (a + b) / 2;
        const q = [origin[0] + dir[0] * m, origin[1] + dir[1] * m, origin[2] + dir[2] * m];
        if (sdf(q[0], q[1], q[2]) < 0) a = m; else b = m;
      }
      p = [origin[0] + dir[0] * a, origin[1] + dir[1] * a, origin[2] + dir[2] * a];
      return { p, n: gradient(sdf, p[0], p[1], p[2], 0.002) };
    }
    prev = d;
  }
  return { p, n: dir.slice() };
}

// 旋转体网格：沿局部轴 axis 绕转 2D 剖面 [(ρ, h, attr)]，用于吸盘、牙齿等附件
export function lathe(center, axis, scale, prof, seg = 10) {
  const ax = axis;
  let ref = Math.abs(ax[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  let u = [ax[1] * ref[2] - ax[2] * ref[1], ax[2] * ref[0] - ax[0] * ref[2], ax[0] * ref[1] - ax[1] * ref[0]];
  const ul = Math.hypot(...u); u = u.map((v) => v / ul);
  const w = [ax[1] * u[2] - ax[2] * u[1], ax[2] * u[0] - ax[0] * u[2], ax[0] * u[1] - ax[1] * u[0]];
  const pos = [], nrm = [], attr = [], idx = [];
  const np = prof.length;
  for (let j = 0; j < np; j++) {
    const [r, h, a] = prof[j];
    // 剖面切线 → 法线（2D）
    const pa = prof[Math.max(j - 1, 0)], pb = prof[Math.min(j + 1, np - 1)];
    let tr = pb[0] - pa[0], th = pb[1] - pa[1];
    const tl = Math.hypot(tr, th) || 1; tr /= tl; th /= tl;
    const nr = -th, nh = tr; // 剖面切线旋转 +90°：由中心向外时法线朝上，外壁下行时法线朝外
    for (let i = 0; i <= seg; i++) {
      const ang = (i / seg) * Math.PI * 2, c = Math.cos(ang), s = Math.sin(ang);
      const dx = u[0] * c + w[0] * s, dy = u[1] * c + w[1] * s, dz = u[2] * c + w[2] * s;
      pos.push(center[0] + (dx * r + ax[0] * h) * scale, center[1] + (dy * r + ax[1] * h) * scale, center[2] + (dz * r + ax[2] * h) * scale);
      let nx = dx * nr + ax[0] * nh, ny = dy * nr + ax[1] * nh, nz = dz * nr + ax[2] * nh;
      const nl = Math.hypot(nx, ny, nz) || 1;
      nrm.push(nx / nl, ny / nl, nz / nl);
      attr.push(a, 0, 0, 0);
    }
  }
  for (let j = 0; j < np - 1; j++) for (let i = 0; i < seg; i++) {
    const a = j * (seg + 1) + i, b = a + seg + 1;
    // 剖面从杯心走向外壁，绕序与剖面导出的法线保持一致。
    if (prof[j][0]) idx.push(a, b, a + 1);
    if (prof[j + 1][0]) idx.push(a + 1, b, b + 1);
  }
  return { positions: pos, normals: nrm, attr, indices: idx };
}

// 合并多个小网格为一个分组
export function mergeMeshes(list) {
  const pos = [], nrm = [], attr = [], idx = [];
  for (const m of list) {
    const base = pos.length / 3;
    for (const v of m.positions) pos.push(v);
    for (const v of m.normals) nrm.push(v);
    if (m.attr) for (const v of m.attr) attr.push(v); else for (let i = 0; i < m.positions.length / 3; i++) attr.push(0, 0, 0, 0);
    for (const i of m.indices) idx.push(i + base);
  }
  return { positions: new Float32Array(pos), normals: new Float32Array(nrm), attr: new Float32Array(attr), indices: new Uint32Array(idx) };
}