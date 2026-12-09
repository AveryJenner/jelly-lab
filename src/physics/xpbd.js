// xpbd.js — Extended Position Based Dynamics 体积软体求解器（CPU, TypedArray）
//
// 时间积分（每个物理帧 1/60 s，拆分为 substeps 个子步，"小步长 XPBD"）：
//   v ← v + g·dt；p ← x；x ← x + v·dt
//   约束投影：形状匹配 → 体积保持 → 抓取/外部碰撞体 → 自碰撞 → 地面（含摩擦）→ 整体体积与局部朝向
//   v ← (x − p) / dt；沿边方向的内部阻尼；速度限幅
//
// 约束（全部使用 XPBD 柔度形式与累积拉格朗日乘子 λ，每个子步重置 λ）：
// 1) Co-rotational Shape Matching（每个四面体）
//    c = 当前质心，A = Σ (x_k − c) q_kᵀ，q_k 为（可被动作驱动修改的）静止偏移
//    R = 旋转提取（Müller 2016 迭代法，四元数暖启动，稳定无奇异）
//    目标 g_k = c + R q_k，C_k = |x_k − g_k|
//    α_shape = L² / (μ · V0 · s_t)，α̃ = α / dt²，Δλ = (−C − α̃λ) / (w + α̃)
//    μ 由 Firmness 映射，s_t 为局部材质硬度（鳍根更硬、腕尖更软）
// 2) Volume Preservation（每个四面体）
//    V = dot(x1−x0, cross(x2−x0, x3−x0)) / 6，C = V − V0
//    α_vol = V0 / κ，Δλ = (−C − α̃λ) / (Σ w_i |∇C_i|² + α̃)
// 3) Internal Damping：沿网格边衰减相对法向速度（保留整体平移/旋转惯性）
// 4) Floor：y = 0 平面，静/动摩擦，低恢复系数（位置级接触天然近似非弹性）

import { SpatialHash } from './collision.js';

export const GRAVITY = 56.7; // 9.81 m/s² 换算到世界单位（1 单位 = 17.3 cm）
export const UNIT_CM = 17.3;

export class SoftWorld {
  // bodies: [{ mesh, stiffFn?, kind }]
  constructor(bodies, opts = {}) {
    let nN = 0, nT = 0, nE = 0;
    for (const b of bodies) { nN += b.mesh.nodeCount; nT += b.mesh.tetCount; nE += b.mesh.edges.length / 2; }
    this.n = nN; this.nt = nT; this.ne = nE;
    this.x = new Float32Array(nN * 3);
    this.p = new Float32Array(nN * 3);
    this.v = new Float32Array(nN * 3);
    this.rest = new Float32Array(nN * 3);    // 原始静止位置（蒙皮与重置用）
    this.invMass = new Float32Array(nN);
    this.mass = new Float32Array(nN);
    this.radius = new Float32Array(nN);
    this.nodeBody = new Uint8Array(nN);
    this.tets = new Int32Array(nT * 4);
    this.restQ = new Float32Array(nT * 12);  // 当前目标静止形状（相对质心的偏移）
    this.volumeGrad = new Float32Array(nN * 3);
    this.restVol = new Float32Array(nT);
    this.quat = new Float32Array(nT * 4);
    this.stiff = new Float32Array(nT);
    this.lamS = new Float32Array(nT * 4);
    this.lamV = new Float32Array(nT);
    this.edges = new Int32Array(nE * 2);
    this.DmInv = new Float32Array(nT * 9);   // 原始静止形状逆矩阵（法线/蒙皮用）
    this.cellLen = new Float32Array(nT);
    this.bodies = [];
    this.collideList = new Int32Array(nN);
    this.hash = new SpatialHash(nN);

    let n0 = 0, t0 = 0, e0 = 0;
    for (let bi = 0; bi < bodies.length; bi++) {
      const B = bodies[bi], m = B.mesh;
      const body = { index: bi, kind: B.kind || 'main', n0, n1: n0 + m.nodeCount, t0, t1: t0 + m.tetCount, e0, e1: e0 + m.edges.length / 2,
        active: B.kind !== 'prop', mesh: m, cell: m.lattice.cell, restVolume: 0 };
      this.rest.set(m.rest, n0 * 3);
      this.DmInv.set(m.DmInv, t0 * 9);
      for (let t = 0; t < m.tetCount; t++) {
        for (let q = 0; q < 4; q++) this.tets[(t0 + t) * 4 + q] = m.tets[t * 4 + q] + n0;
        this.restVol[t0 + t] = m.restVol[t];
        body.restVolume += m.restVol[t];
        this.quat[(t0 + t) * 4 + 3] = 1;
        this.cellLen[t0 + t] = m.lattice.cell;
        let s = 1;
        if (B.stiffFn) {
          let cx = 0, cy = 0, cz = 0;
          for (let q = 0; q < 4; q++) { const k = m.tets[t * 4 + q] * 3; cx += m.rest[k] / 4; cy += m.rest[k + 1] / 4; cz += m.rest[k + 2] / 4; }
          s = B.stiffFn(cx, cy, cz, m.tetLabel[t]);
        }
        this.stiff[t0 + t] = s;
      }
      for (let e = 0; e < m.edges.length; e++) this.edges[e0 * 2 + e] = m.edges[e] + n0;
      for (let k = n0; k < body.n1; k++) { this.nodeBody[k] = bi; this.radius[k] = 0.45 * m.lattice.cell; }
      body.surface = m.surface;
      this.bodies.push(body);
      n0 = body.n1; t0 = body.t1; e0 = body.e1;
    }
    // 质量：四面体体积均分到 4 个节点（密度 ρ = 1，内部单位）
    for (let t = 0; t < nT; t++) for (let q = 0; q < 4; q++) this.mass[this.tets[t * 4 + q]] += this.restVol[t] / 4;
    for (let k = 0; k < nN; k++) this.invMass[k] = this.mass[k] > 0 ? 1 / this.mass[k] : 0;
    this.restQFrom(this.rest, 0, nT);
    this.x.set(this.rest); this.p.set(this.rest);
    for (const b of this.bodies) if (!b.active) this.park(b);

    // 参数
    this.firmness = opts.firmness ?? 0.5;
    this.damping = opts.damping ?? 0.35;
    this.substeps = opts.substeps ?? 8;
    this.iterations = 1;
    this.gravity = GRAVITY;
    this.grab = null;
    this.colliders = [];          // 外部运动学碰撞体（甜品按压球、压板等）
    this.selfCollision = opts.selfCollision ?? true;
    this.time = 0;
    this.frameCount = 0;
    this.stats = { lastStepMs: 0 };
  }

  // 由一组位置（通常为动作驱动的目标静止姿态）重新计算四面体的静止偏移 q
  restQFrom(P, t0, t1, list = null) {
    const T = this.tets, Q = this.restQ;
    const count = list ? list.length : t1 - t0;
    for (let ii = 0; ii < count; ii++) {
      const t = list ? list[ii] : t0 + ii;
      const a = T[t * 4] * 3, b = T[t * 4 + 1] * 3, c = T[t * 4 + 2] * 3, d = T[t * 4 + 3] * 3;
      for (let k = 0; k < 3; k++) {
        const m = (P[a + k] + P[b + k] + P[c + k] + P[d + k]) * 0.25;
        Q[t * 12 + k] = P[a + k] - m; Q[t * 12 + 3 + k] = P[b + k] - m;
        Q[t * 12 + 6 + k] = P[c + k] - m; Q[t * 12 + 9 + k] = P[d + k] - m;
      }
    }
  }

  park(b) {
    b.active = false;
    for (let k = b.n0; k < b.n1; k++) {
      this.x[k * 3] = this.rest[k * 3]; this.x[k * 3 + 1] = this.rest[k * 3 + 1] - 50; this.x[k * 3 + 2] = this.rest[k * 3 + 2];
      this.p[k * 3] = this.x[k * 3]; this.p[k * 3 + 1] = this.x[k * 3 + 1]; this.p[k * 3 + 2] = this.x[k * 3 + 2];
      this.v[k * 3] = this.v[k * 3 + 1] = this.v[k * 3 + 2] = 0;
    }
  }

  // 放置一个附属软体（液滴/小鱼）：模板静止位置 + 平移 + 绕 Y 旋转
  spawn(b, pos, vel, yaw = 0, spin = 0) {
    const m = b.mesh; let cx = 0, cy = 0, cz = 0;
    for (let k = 0; k < m.nodeCount; k++) { cx += m.rest[k * 3]; cy += m.rest[k * 3 + 1]; cz += m.rest[k * 3 + 2]; }
    cx /= m.nodeCount; cy /= m.nodeCount; cz /= m.nodeCount;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    for (let k = 0; k < m.nodeCount; k++) {
      const n = b.n0 + k;
      const lx = m.rest[k * 3] - cx, ly = m.rest[k * 3 + 1] - cy, lz = m.rest[k * 3 + 2] - cz;
      const rx = lx * c + lz * s, rz = -lx * s + lz * c;
      this.x[n * 3] = pos[0] + rx; this.x[n * 3 + 1] = pos[1] + ly; this.x[n * 3 + 2] = pos[2] + rz;
      // 角速度 spin（绕 Y）叠加到线速度
      this.v[n * 3] = vel[0] + spin * rz; this.v[n * 3 + 1] = vel[1]; this.v[n * 3 + 2] = vel[2] - spin * rx;
      this.p[n * 3] = this.x[n * 3]; this.p[n * 3 + 1] = this.x[n * 3 + 1]; this.p[n * 3 + 2] = this.x[n * 3 + 2];
    }
    for (let t = b.t0; t < b.t1; t++) { this.quat[t * 4] = this.quat[t * 4 + 1] = this.quat[t * 4 + 2] = 0; this.quat[t * 4 + 3] = 1; }
    b.active = true;
  }

  resetBody(b) {
    for (let k = b.n0 * 3; k < b.n1 * 3; k++) { this.x[k] = this.rest[k]; this.p[k] = this.rest[k]; this.v[k] = 0; }
    for (let t = b.t0; t < b.t1; t++) { this.quat[t * 4] = this.quat[t * 4 + 1] = this.quat[t * 4 + 2] = 0; this.quat[t * 4 + 3] = 1; }
    this.restQFrom(this.rest, b.t0, b.t1);
  }

  // ---------------- 主步进 ----------------
  // 推进一个固定物理帧（1/60 s）
  stepFrame(h = 1 / 60) {
    const t0 = (typeof performance !== 'undefined' ? performance.now() : 0);
    const ns = this.substeps, dt = h / ns;
    if (this.selfCollision) this.buildCollisionPairs(dt * ns);
    for (let s = 0; s < ns; s++) this.substep(dt);
    this.time += h;
    this.frameCount++;
    this.sanitize();
    this.stats.lastStepMs = (typeof performance !== 'undefined' ? performance.now() : 0) - t0;
  }

  substep(dt) {
    const x = this.x, p = this.p, v = this.v, im = this.invMass;
    const g = this.gravity * dt;
    for (const b of this.bodies) {
      if (!b.active) continue;
      for (let k = b.n0; k < b.n1; k++) {
        if (im[k] === 0) continue;
        const i = k * 3;
        v[i + 1] -= g;
        p[i] = x[i]; p[i + 1] = x[i + 1]; p[i + 2] = x[i + 2];
        x[i] += v[i] * dt; x[i + 1] += v[i + 1] * dt; x[i + 2] += v[i + 2] * dt;
      }
    }
    this.lamS.fill(0); this.lamV.fill(0);
    for (let it = 0; it < this.iterations; it++) {
      for (const b of this.bodies) {
        if (!b.active) continue;
        this.solveShape(b.t0, b.t1, dt);
        this.solveVolume(b.t0, b.t1, dt);
      }
    }
    if (this.grab) this.grab.apply(dt);
    for (const c of this.colliders) c.apply(this, dt);
    if (this.selfCollision) this.solveCollisionPairs();
    this.solveFloor();
    for (const b of this.bodies) if (b.active) this.stabilize(b, dt);
    // 速度更新
    const inv = 1 / dt, vmax = 30;
    for (const b of this.bodies) {
      if (!b.active) continue;
      for (let k = b.n0; k < b.n1; k++) {
        const i = k * 3;
        let vx = (x[i] - p[i]) * inv, vy = (x[i + 1] - p[i + 1]) * inv, vz = (x[i + 2] - p[i + 2]) * inv;
        const sp = vx * vx + vy * vy + vz * vz;
        if (sp > vmax * vmax) { const f = vmax / Math.sqrt(sp); vx *= f; vy *= f; vz *= f; }
        v[i] = vx; v[i + 1] = vy; v[i + 2] = vz;
      }
      this.solveDamping(b.e0, b.e1);
    }
  }

  // ---- 形状匹配约束 ----
  solveShape(t0, t1, dt) {
    const x = this.x, T = this.tets, Q = this.restQ, qt = this.quat, im = this.invMass, lam = this.lamS;
    // μ：Firmness 0→1 映射到 10^1.5 … 10^3.0（对数刻度，约 1.5 Hz → 8 Hz 的整体晃动频率），
    // 最低值仍由体积约束与形状约束保持拓扑连续
    const mu = Math.pow(10, 1.5 + 1.5 * this.firmness);
    const idt2 = 1 / (dt * dt);
    for (let t = t0; t < t1; t++) {
      const i0 = T[t * 4] * 3, i1 = T[t * 4 + 1] * 3, i2 = T[t * 4 + 2] * 3, i3 = T[t * 4 + 3] * 3;
      const cx = (x[i0] + x[i1] + x[i2] + x[i3]) * 0.25;
      const cy = (x[i0 + 1] + x[i1 + 1] + x[i2 + 1] + x[i3 + 1]) * 0.25;
      const cz = (x[i0 + 2] + x[i1 + 2] + x[i2 + 2] + x[i3 + 2]) * 0.25;
      const o = t * 12;
      // A = Σ d_k q_kᵀ（列 j = Σ d_k q_kj）
      let a00 = 0, a10 = 0, a20 = 0, a01 = 0, a11 = 0, a21 = 0, a02 = 0, a12 = 0, a22 = 0;
      for (let k = 0; k < 4; k++) {
        const ii = k === 0 ? i0 : k === 1 ? i1 : k === 2 ? i2 : i3;
        const dx = x[ii] - cx, dy = x[ii + 1] - cy, dz = x[ii + 2] - cz;
        const q0 = Q[o + k * 3], q1 = Q[o + k * 3 + 1], q2 = Q[o + k * 3 + 2];
        a00 += dx * q0; a10 += dy * q0; a20 += dz * q0;
        a01 += dx * q1; a11 += dy * q1; a21 += dz * q1;
        a02 += dx * q2; a12 += dy * q2; a22 += dz * q2;
      }
      // ---- Müller 2016 旋转提取：四元数暖启动（跨子步累积收敛），每次 1 次迭代 ----
      let qx = qt[t * 4], qy = qt[t * 4 + 1], qz = qt[t * 4 + 2], qw = qt[t * 4 + 3];
      let r00, r10, r20, r01, r11, r21, r02, r12, r22;
      for (let it = 0; it < 1; it++) {
        const xx = qx * qx, yy = qy * qy, zz = qz * qz, xy = qx * qy, xz = qx * qz, yz = qy * qz, wx = qw * qx, wy = qw * qy, wz = qw * qz;
        r00 = 1 - 2 * (yy + zz); r10 = 2 * (xy + wz); r20 = 2 * (xz - wy);
        r01 = 2 * (xy - wz); r11 = 1 - 2 * (xx + zz); r21 = 2 * (yz + wx);
        r02 = 2 * (xz + wy); r12 = 2 * (yz - wx); r22 = 1 - 2 * (xx + yy);
        // ω = Σ r_i × a_i / |Σ r_i·a_i|
        let ox = (r10 * a20 - r20 * a10) + (r11 * a21 - r21 * a11) + (r12 * a22 - r22 * a12);
        let oy = (r20 * a00 - r00 * a20) + (r21 * a01 - r01 * a21) + (r22 * a02 - r02 * a22);
        let oz = (r00 * a10 - r10 * a00) + (r01 * a11 - r11 * a01) + (r02 * a12 - r12 * a02);
        const den = Math.abs(r00 * a00 + r10 * a10 + r20 * a20 + r01 * a01 + r11 * a11 + r21 * a21 + r02 * a02 + r12 * a12 + r22 * a22) + 1e-12;
        ox /= den; oy /= den; oz /= den;
        const w = Math.sqrt(ox * ox + oy * oy + oz * oz);
        if (w < 1e-9) break;
        const ha = Math.min(w, 1.5) * 0.5, sh = Math.sin(ha) / w, ch = Math.cos(ha);
        const ex = ox * sh, ey = oy * sh, ez = oz * sh;
        // q ← exp(ω) ⊗ q
        const nx = ch * qx + ex * qw + ey * qz - ez * qy;
        const ny = ch * qy - ex * qz + ey * qw + ez * qx;
        const nz = ch * qz + ex * qy - ey * qx + ez * qw;
        const nw = ch * qw - ex * qx - ey * qy - ez * qz;
        const ql = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz + nw * nw);
        qx = nx * ql; qy = ny * ql; qz = nz * ql; qw = nw * ql;
      }
      qt[t * 4] = qx; qt[t * 4 + 1] = qy; qt[t * 4 + 2] = qz; qt[t * 4 + 3] = qw;
      {
        const xx = qx * qx, yy = qy * qy, zz = qz * qz, xy = qx * qy, xz = qx * qz, yz = qy * qz, wx = qw * qx, wy = qw * qy, wz = qw * qz;
        r00 = 1 - 2 * (yy + zz); r10 = 2 * (xy + wz); r20 = 2 * (xz - wy);
        r01 = 2 * (xy - wz); r11 = 1 - 2 * (xx + zz); r21 = 2 * (yz + wx);
        r02 = 2 * (xz + wy); r12 = 2 * (yz - wx); r22 = 1 - 2 * (xx + yy);
      }
      const L = this.cellLen[t];
      const alpha = (L * L) / (mu * this.restVol[t] * this.stiff[t]) * idt2;
      for (let k = 0; k < 4; k++) {
        const ii = k === 0 ? i0 : k === 1 ? i1 : k === 2 ? i2 : i3;
        const w = im[T[t * 4 + k]];
        if (w === 0) continue;
        const q0 = Q[o + k * 3], q1 = Q[o + k * 3 + 1], q2 = Q[o + k * 3 + 2];
        const gx = cx + r00 * q0 + r01 * q1 + r02 * q2;
        const gy = cy + r10 * q0 + r11 * q1 + r12 * q2;
        const gz = cz + r20 * q0 + r21 * q1 + r22 * q2;
        const dx = x[ii] - gx, dy = x[ii + 1] - gy, dz = x[ii + 2] - gz;
        const C = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (C < 1e-9) continue;
        const li = t * 4 + k;
        const dl = (-C - alpha * lam[li]) / (w + alpha);
        lam[li] += dl;
        const f = (w * dl) / C;
        x[ii] += dx * f; x[ii + 1] += dy * f; x[ii + 2] += dz * f;
      }
    }
  }

  // ---- 体积保持约束 ----
  solveVolume(t0, t1, dt, barrier = false, ceiling = Infinity) {
    const x = this.x, T = this.tets, im = this.invMass, lam = this.lamV, V0 = this.restVol;
    const kappa = 4e5; // 体积刚度（近似不可压缩，但保留少量柔度以保证稳定）
    const idt2 = 1 / (dt * dt);
    for (let t = t0; t < t1; t++) {
      const a = T[t * 4] * 3, b = T[t * 4 + 1] * 3, c = T[t * 4 + 2] * 3, d = T[t * 4 + 3] * 3;
      const e1x = x[b] - x[a], e1y = x[b + 1] - x[a + 1], e1z = x[b + 2] - x[a + 2];
      const e2x = x[c] - x[a], e2y = x[c + 1] - x[a + 1], e2z = x[c + 2] - x[a + 2];
      const e3x = x[d] - x[a], e3y = x[d + 1] - x[a + 1], e3z = x[d + 2] - x[a + 2];
      // 接触后的单边约束只处理即将塌陷的单元，避免重复求解整个体积场。
      const V = (e1x * (e2y * e3z - e2z * e3y) + e1y * (e2z * e3x - e2x * e3z) + e1z * (e2x * e3y - e2y * e3x)) / 6;
      if (barrier && V >= V0[t] * 0.35) continue;
      // ∇x1 = (x2−x0)×(x3−x0)/6, ∇x2 = (x3−x0)×(x1−x0)/6, ∇x3 = (x1−x0)×(x2−x0)/6, ∇x0 = −Σ
      const g1x = (e2y * e3z - e2z * e3y) / 6, g1y = (e2z * e3x - e2x * e3z) / 6, g1z = (e2x * e3y - e2y * e3x) / 6;
      const g2x = (e3y * e1z - e3z * e1y) / 6, g2y = (e3z * e1x - e3x * e1z) / 6, g2z = (e3x * e1y - e3y * e1x) / 6;
      const g3x = (e1y * e2z - e1z * e2y) / 6, g3y = (e1z * e2x - e1x * e2z) / 6, g3z = (e1x * e2y - e1y * e2x) / 6;
      const g0x = -g1x - g2x - g3x, g0y = -g1y - g2y - g3y, g0z = -g1z - g2z - g3z;
      const C = V - V0[t] * (barrier ? 0.45 : 1);
      const wa = im[a / 3], wb = im[b / 3], wc = im[c / 3], wd = im[d / 3];
      // 单边约束沿可移动方向投影，禁止将修正量压入桌面或压板。
      const ya = barrier && (x[a + 1] <= 0 && g0y < 0 || x[a + 1] >= ceiling && g0y > 0) ? 0 : g0y;
      const yb = barrier && (x[b + 1] <= 0 && g1y < 0 || x[b + 1] >= ceiling && g1y > 0) ? 0 : g1y;
      const yc = barrier && (x[c + 1] <= 0 && g2y < 0 || x[c + 1] >= ceiling && g2y > 0) ? 0 : g2y;
      const yd = barrier && (x[d + 1] <= 0 && g3y < 0 || x[d + 1] >= ceiling && g3y > 0) ? 0 : g3y;
      const W = wa * (g0x * g0x + ya * ya + g0z * g0z) + wb * (g1x * g1x + yb * yb + g1z * g1z)
        + wc * (g2x * g2x + yc * yc + g2z * g2z) + wd * (g3x * g3x + yd * yd + g3z * g3z);
      const alpha = barrier ? 0 : (V0[t] / kappa) * idt2;
      if (W + alpha < 1e-20) continue;
      const dl = (-C - alpha * lam[t]) / (W + alpha);
      if (!barrier) lam[t] += dl;
      x[a] += wa * dl * g0x; x[a + 1] += wa * dl * ya; x[a + 2] += wa * dl * g0z;
      x[b] += wb * dl * g1x; x[b + 1] += wb * dl * yb; x[b + 2] += wb * dl * g1z;
      x[c] += wc * dl * g2x; x[c + 1] += wc * dl * yc; x[c + 2] += wc * dl * g2z;
      x[d] += wd * dl * g3x; x[d + 1] += wd * dl * yd; x[d + 2] += wd * dl * g3z;
    }
  }

  // 外力与接触都可能破坏已经投影过的单元。先校正整体体积，再恢复局部朝向。
  stabilize(b, dt) {
    const x = this.x, p = this.p;
    // 体积梯度在内部公共面相消。接触面移除指向地面或压板外的分量。
    const grad = this.volumeGrad;
    let ceiling = Infinity;
    for (const c of this.colliders) if (c.body === b && c.y !== undefined) ceiling = Math.min(ceiling, c.y);
    // 压板与桌面同时限制竖直运动时，补做最多三次投影以允许横向膨胀。
    for (let iteration = 0; iteration < (ceiling < Infinity ? 4 : 1); iteration++) {
      grad.fill(0, b.n0 * 3, b.n1 * 3);
      const diff = b.restVolume - this.projectedVolume(b, -Infinity, grad);
      if (Math.abs(diff) < b.restVolume * (iteration ? 0.002 : 0.0001)) break;
      let norm = 0;
      for (let i = b.n0 * 3; i < b.n1 * 3; i += 3) {
        const y = x[i + 1], dy = diff * grad[i + 1];
        if ((dy < 0 && y <= 0) || (dy > 0 && y >= ceiling)) grad[i + 1] = 0;
        norm += grad[i] ** 2 + grad[i + 1] ** 2 + grad[i + 2] ** 2;
      }
      const pressure = diff / Math.max(norm, 1e-16);
      for (let i = b.n0 * 3; i < b.n1 * 3; i += 3) {
        x[i] += grad[i] * pressure;
        x[i + 1] = Math.max(0, Math.min(ceiling, x[i + 1] + grad[i + 1] * pressure));
        x[i + 2] += grad[i + 2] * pressure;
      }
    }
    // 先做稀疏单边投影。局部约束冲突时仅回退问题单元，避免一只腕卡住整个身体。
    if (this.projectedVolume(b, 0.25) > 0) return;
    for (let pass = 0; pass < 5; pass++) {
      this.solveVolume(b.t0, b.t1, dt, true, ceiling);
      for (let i = b.n0 * 3 + 1; i < b.n1 * 3; i += 3) x[i] = Math.min(ceiling, Math.max(x[i], 0));
      if (this.projectedVolume(b, 0.055) > 0) return;
    }
    // 回退可能影响相邻单元，因此每轮重新检查。极端冲突时退回本子步前的有效位置。
    for (let pass = 0; pass < 12; pass++) {
      if (this.projectedVolume(b, 0.015, null, true) > 0) return;
    }
    if (this.projectedVolume(b, 0.00001) <= 0) x.set(p.subarray(b.n0 * 3, b.n1 * 3), b.n0 * 3);
  }

  // ---- 内部阻尼：沿边的相对法向速度衰减 ----
  solveDamping(e0, e1) {
    const x = this.x, v = this.v, E = this.edges, im = this.invMass;
    const k = 0.003 + 0.16 * this.damping * this.damping;
    for (let e = e0; e < e1; e++) {
      const a = E[e * 2], b = E[e * 2 + 1];
      const wa = im[a], wb = im[b], ws = wa + wb;
      if (ws === 0) continue;
      const ia = a * 3, ib = b * 3;
      let nx = x[ib] - x[ia], ny = x[ib + 1] - x[ia + 1], nz = x[ib + 2] - x[ia + 2];
      const l = Math.sqrt(nx * nx + ny * ny + nz * nz);
      if (l < 1e-9) continue;
      nx /= l; ny /= l; nz /= l;
      const vr = (v[ib] - v[ia]) * nx + (v[ib + 1] - v[ia + 1]) * ny + (v[ib + 2] - v[ia + 2]) * nz;
      const dv = vr * k / ws;
      v[ia] += nx * dv * wa; v[ia + 1] += ny * dv * wa; v[ia + 2] += nz * dv * wa;
      v[ib] -= nx * dv * wb; v[ib + 1] -= ny * dv * wb; v[ib + 2] -= nz * dv * wb;
    }
  }

  // ---- 地面接触：法向投影 + 静/动摩擦 ----
  solveFloor() {
    const x = this.x, p = this.p, ms = 0.75, mk = 0.55;
    for (const b of this.bodies) {
      if (!b.active) continue;
      for (let k = b.n0; k < b.n1; k++) {
        const i = k * 3;
        const y = x[i + 1];
        if (y >= 0) continue;
        const pen = -y;
        x[i + 1] = 0;
        const dx = x[i] - p[i], dz = x[i + 2] - p[i + 2];
        const dl = Math.sqrt(dx * dx + dz * dz);
        if (dl < ms * pen) { x[i] = p[i]; x[i + 2] = p[i + 2]; }
        else if (dl > 0) { const f = Math.min(mk * pen / dl, 1); x[i] -= dx * f; x[i + 2] -= dz * f; }
      }
    }
  }

  // ---- 自碰撞（宽阶段） ----
  buildCollisionPairs(h) {
    const list = this.collideList; let c = 0;
    let maxR = 0;
    for (const b of this.bodies) {
      if (!b.active) continue;
      for (let k = b.n0; k < b.n1; k++) if (b.surface[k - b.n0]) { list[c++] = k; maxR = Math.max(maxR, this.radius[k]); }
    }
    this.collideCount = c;
    if (c === 0) { this.hash.pairCount = 0; return; }
    const margin = maxR * 0.6;
    this.hash.build(this.x, list, c, 2 * maxR + margin);
    const rest = this.rest, nb = this.nodeBody, bodies = this.bodies;
    this.hash.findPairs(this.x, list, c, margin, this.radius, (i, j) => {
      if (nb[i] !== nb[j]) return true;
      // 同体：排除静止距离过近（拓扑相邻）的节点
      const ex = 2.6 * bodies[nb[i]].cell;
      const dx = rest[i * 3] - rest[j * 3], dy = rest[i * 3 + 1] - rest[j * 3 + 1], dz = rest[i * 3 + 2] - rest[j * 3 + 2];
      return dx * dx + dy * dy + dz * dz > ex * ex;
    });
  }
  solveCollisionPairs() {
    const x = this.x, im = this.invMass, P = this.hash.pairs, r = this.radius;
    for (let q = 0; q < this.hash.pairCount; q++) {
      const i = P[q * 2], j = P[q * 2 + 1];
      const ii = i * 3, jj = j * 3;
      const dx = x[jj] - x[ii], dy = x[jj + 1] - x[ii + 1], dz = x[jj + 2] - x[ii + 2];
      const d2 = dx * dx + dy * dy + dz * dz, md = r[i] + r[j];
      if (d2 >= md * md || d2 < 1e-14) continue;
      const d = Math.sqrt(d2), wi = im[i], wj = im[j], ws = wi + wj;
      if (ws === 0) continue;
      const c = (md - d) / (d * ws);
      x[ii] -= dx * c * wi; x[ii + 1] -= dy * c * wi; x[ii + 2] -= dz * c * wi;
      x[jj] += dx * c * wj; x[jj + 1] += dy * c * wj; x[jj + 2] += dz * c * wj;
    }
  }

  // NaN / Infinity 防护：出现异常时把该物体恢复到静止状态
  sanitize() {
    for (const b of this.bodies) {
      if (!b.active) continue;
      let bad = false;
      for (let k = b.n0 * 3; k < b.n1 * 3; k++) { const v = this.x[k]; if (!(v > -1e4 && v < 1e4)) { bad = true; break; } }
      if (bad) { if (b.kind === 'prop') this.park(b); else this.resetBody(b); b.nanResets = (b.nanResets || 0) + 1; }
    }
  }

  // ---------------- 统计 ----------------
  bodyVolume(b) { return this.projectedVolume(b, -Infinity); }

  // 复用有符号体积扫描。正常统计不写节点，求解时可同步累加梯度或局部回退。
  projectedVolume(b, minRatio, grad = null, rollback = false) {
    const x = this.x, T = this.tets; let V = 0;
    for (let t = b.t0; t < b.t1; t++) {
      const a = T[t * 4] * 3, bb = T[t * 4 + 1] * 3, c = T[t * 4 + 2] * 3, d = T[t * 4 + 3] * 3;
      const e1x = x[bb] - x[a], e1y = x[bb + 1] - x[a + 1], e1z = x[bb + 2] - x[a + 2];
      const e2x = x[c] - x[a], e2y = x[c + 1] - x[a + 1], e2z = x[c + 2] - x[a + 2];
      const e3x = x[d] - x[a], e3y = x[d + 1] - x[a + 1], e3z = x[d + 2] - x[a + 2];
      const local = (e1x * (e2y * e3z - e2z * e3y) + e1y * (e2z * e3x - e2x * e3z) + e1z * (e2x * e3y - e2y * e3x)) / 6;
      if (local < minRatio * this.restVol[t]) {
        if (!rollback) return -1;
        for (let q = 0; q < 4; q++) {
          const i = T[t * 4 + q] * 3;
          x[i] = this.p[i]; x[i + 1] = this.p[i + 1]; x[i + 2] = this.p[i + 2];
        }
        V = -Infinity;
      }
      if (grad) {
        const ux = (e2y * e3z - e2z * e3y) / 6, uy = (e2z * e3x - e2x * e3z) / 6, uz = (e2x * e3y - e2y * e3x) / 6;
        const vx = (e3y * e1z - e3z * e1y) / 6, vy = (e3z * e1x - e3x * e1z) / 6, vz = (e3x * e1y - e3y * e1x) / 6;
        const wx = (e1y * e2z - e1z * e2y) / 6, wy = (e1z * e2x - e1x * e2z) / 6, wz = (e1x * e2y - e1y * e2x) / 6;
        grad[bb] += ux; grad[bb + 1] += uy; grad[bb + 2] += uz;
        grad[c] += vx; grad[c + 1] += vy; grad[c + 2] += vz;
        grad[d] += wx; grad[d + 1] += wy; grad[d + 2] += wz;
        grad[a] -= ux + vx + wx; grad[a + 1] -= uy + vy + wy; grad[a + 2] -= uz + vz + wz;
      }
      V += local;
    }
    return V;
  }
  invertedTets(b) {
    const x = this.x, T = this.tets; let n = 0;
    for (let t = b.t0; t < b.t1; t++) {
      const a = T[t * 4] * 3, bb = T[t * 4 + 1] * 3, c = T[t * 4 + 2] * 3, d = T[t * 4 + 3] * 3;
      const e1x = x[bb] - x[a], e1y = x[bb + 1] - x[a + 1], e1z = x[bb + 2] - x[a + 2];
      const e2x = x[c] - x[a], e2y = x[c + 1] - x[a + 1], e2z = x[c + 2] - x[a + 2];
      const e3x = x[d] - x[a], e3y = x[d + 1] - x[a + 1], e3z = x[d + 2] - x[a + 2];
      if ((e1x * (e2y * e3z - e2z * e3y) + e1y * (e2z * e3x - e2x * e3z) + e1z * (e2x * e3y - e2y * e3x)) < 0) n++;
    }
    return n;
  }
  bounds(b) {
    const x = this.x; const mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9];
    for (let k = b.n0; k < b.n1; k++) for (let c = 0; c < 3; c++) { const v = x[k * 3 + c]; if (v < mn[c]) mn[c] = v; if (v > mx[c]) mx[c] = v; }
    return { min: mn, max: mx };
  }
  centroid(b) {
    const x = this.x, m = this.mass; let cx = 0, cy = 0, cz = 0, M = 0;
    for (let k = b.n0; k < b.n1; k++) { cx += x[k * 3] * m[k]; cy += x[k * 3 + 1] * m[k]; cz += x[k * 3 + 2] * m[k]; M += m[k]; }
    return [cx / M, cy / M, cz / M];
  }
  kineticEnergy(b) {
    let E = 0; const v = this.v, m = this.mass;
    for (let k = b.n0; k < b.n1; k++) E += 0.5 * m[k] * (v[k * 3] ** 2 + v[k * 3 + 1] ** 2 + v[k * 3 + 2] ** 2);
    return E;
  }

  // 每个节点的平均形变梯度 F（用于 GPU 法线变换：n' = cof(F) n）
  // 输出 out：每节点 16 float = [pos.xyz, 1, F 列0 (xyz,0), 列1, 列2]
  packNodes(out, DmInvAll = this.DmInv) {
    const x = this.x, T = this.tets, n = this.n;
    out.fill(0);
    const cnt = this._fcount || (this._fcount = new Float32Array(n));
    cnt.fill(0);
    for (const b of this.bodies) {
      if (!b.active) continue;
      for (let t = b.t0; t < b.t1; t++) {
        const a = T[t * 4] * 3, bb = T[t * 4 + 1] * 3, c = T[t * 4 + 2] * 3, d = T[t * 4 + 3] * 3;
        const d00 = x[bb] - x[a], d10 = x[bb + 1] - x[a + 1], d20 = x[bb + 2] - x[a + 2];
        const d01 = x[c] - x[a], d11 = x[c + 1] - x[a + 1], d21 = x[c + 2] - x[a + 2];
        const d02 = x[d] - x[a], d12 = x[d + 1] - x[a + 1], d22 = x[d + 2] - x[a + 2];
        const m = DmInvAll, o = t * 9;
        // F = Ds · Dm⁻¹（列主序）
        for (let col = 0; col < 3; col++) {
          const m0 = m[o + col * 3], m1 = m[o + col * 3 + 1], m2 = m[o + col * 3 + 2];
          const f0 = d00 * m0 + d01 * m1 + d02 * m2;
          const f1 = d10 * m0 + d11 * m1 + d12 * m2;
          const f2 = d20 * m0 + d21 * m1 + d22 * m2;
          for (let q = 0; q < 4; q++) {
            const nn = T[t * 4 + q] * 16 + 4 + col * 4;
            out[nn] += f0; out[nn + 1] += f1; out[nn + 2] += f2;
          }
        }
        for (let q = 0; q < 4; q++) cnt[T[t * 4 + q]] += 1;
      }
    }
    for (let k = 0; k < n; k++) {
      const o = k * 16;
      out[o] = x[k * 3]; out[o + 1] = x[k * 3 + 1]; out[o + 2] = x[k * 3 + 2]; out[o + 3] = 1;
      const c = cnt[k];
      if (c > 0) { const ic = 1 / c; for (let q = 4; q < 16; q++) out[o + q] *= ic; }
      else { out[o + 4] = 1; out[o + 9] = 1; out[o + 14] = 1; }
    }
  }
}
