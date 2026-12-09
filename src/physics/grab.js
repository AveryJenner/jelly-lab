// grab.js — 软抓取约束（Soft Grab）+ 扭转（Twist）+ 抛掷（Throw）
// 抓取：以射线命中点 P 为中心，选取半径 R 内同一物体的节点，按距离平滑衰减的权重 wp
//   约束目标：target_k = T + Rot(axis, θ·wt_k) · o_k，o_k 为抓取瞬间节点相对 P 的偏移
//   XPBD：C = |x_k - target_k|，α̃ = α_grab / (dt² · wp_k²)，权重越小约束越软 → 局部隆起与弹性传递
// 扭转：滚轮/第二指旋转累积 θ，在更大半径 Rt 内按 wt_k 施加旋转目标，形成螺旋扭曲应力
// 大幅甩动时由整体平移承担长距离位移，局部约束保留拉伸、摆动和扭转。
import { smoothstep } from '../math.js';

export class Grab {
  constructor(world, bodyIndex, hit, radius, twistRadius, axis, region = null, viewHeight = 2.2) {
    this.world = world;
    this.body = bodyIndex;
    this.target = hit.slice();
    this.origin = hit.slice();
    this.axis = axis;
    this.angle = 0;
    this.appliedAngle = 0;
    this.history = [];
    const b = world.bodies[bodyIndex];
    this.main = b.kind !== 'prop';
    this.viewHeight = Math.max(.1, viewHeight);
    this.carry = 0;
    this.minCarry = 0;
    this.center = world.centroid(b);
    const x = world.x;
    const nodes = [], wp = [], wt = [], off = [];
    for (let n = b.n0; n < b.n1; n++) {
      // 平移、扭转与抛掷共用这组节点，避免松手时牵连邻近部位。
      if (region !== null && b.mesh.nodeLabel[n - b.n0] !== region) continue;
      const dx = x[n * 3] - hit[0], dy = x[n * 3 + 1] - hit[1], dz = x[n * 3 + 2] - hit[2];
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d > twistRadius) continue;
      const a = Math.max(0, 1 - d / radius), t = Math.max(0, 1 - d / twistRadius);
      nodes.push(n);
      wp.push(a * a * (3 - 2 * a));     // 平滑衰减
      wt.push(t * t * (3 - 2 * t));
      off.push(dx, dy, dz);
    }
    // 保证至少有一个节点被强约束（最近节点）
    if (!wp.some((v) => v > 0.5) && nodes.length) {
      let bi = 0, bd = 1e9;
      for (let i = 0; i < nodes.length; i++) {
        const d = off[i * 3] ** 2 + off[i * 3 + 1] ** 2 + off[i * 3 + 2] ** 2;
        if (d < bd) { bd = d; bi = i; }
      }
      wp[bi] = 1;
    }
    this.nodes = new Int32Array(nodes);
    this.wp = new Float32Array(wp);
    this.wt = new Float32Array(wt);
    this.off = new Float32Array(off);
  }

  setTarget(p, time) {
    if (!p || !Number.isFinite(time) || !Number.isFinite(p[0]) || !Number.isFinite(p[1]) || !Number.isFinite(p[2])) return;
    const last = this.history.at(-1);
    if (last && time < last[0]) return;
    this.target[0] = p[0]; this.target[1] = Math.max(p[1], 0.01); this.target[2] = p[2];
    if (last && time === last[0]) this.history.pop();
    this.history.push([time, this.target[0], this.target[1], this.target[2]]);
    while (this.history.length > 2 && time - this.history[0][0] > 0.075) this.history.shift();
    // 快速划动提前带起整只模型，慢拉时留出更长的局部形变区间。
    if (this.main) {
      const a = this.history[0], t = this.target, o = this.origin;
      const speed = Math.hypot(t[0] - a[1], t[1] - a[2], t[2] - a[3]) / (this.viewHeight * Math.max(.012, time - a[0]));
      // 以屏高估算拖动幅度，远景时仍以晶格间距限制局部拉伸。
      const unit = Math.min(this.world.bodies[this.body].cell, this.viewHeight * .035);
      const reach = Math.hypot(t[0] - o[0], t[1] - o[1], t[2] - o[2]) / unit;
      this.minCarry = smoothstep(3.5, 7, reach);
      this.carry = Math.max(this.carry, smoothstep(2.1, 5, reach) * smoothstep(.7, 1.6, speed));
    }
  }

  // 平移当前和前一步的位置，避免把一次鼠标跳变换算成巨大的节点速度。
  // 只消除整体漂移，保留节点之间的相对速度，松手时再注入实际抛速。
  follow(dt) {
    const w = this.world, b = w.bodies[this.body], x = w.x, p = w.p;
    this.carry = Math.max(this.minCarry, this.carry * Math.exp(-dt * 6));
    if (this.carry < .001) return;
    const dx = this.target[0] - this.origin[0], dy = this.target[1] - this.origin[1], dz = this.target[2] - this.origin[2];
    let cx = 0, cy = 0, cz = 0, vx = 0, vy = 0, vz = 0, mass = 0, floor = Infinity;
    for (let n = b.n0; n < b.n1; n++) {
      const i = 3 * n, m = w.mass[n];
      mass += m;
      cx += x[i] * m; cy += x[i + 1] * m; cz += x[i + 2] * m;
      vx += (x[i] - p[i]) * m; vy += (x[i + 1] - p[i + 1]) * m; vz += (x[i + 2] - p[i + 2]) * m;
      floor = Math.min(floor, x[i + 1]);
    }
    const ex = this.center[0] + dx - cx / mass, ey = this.center[1] + dy - cy / mass, ez = this.center[2] + dz - cz / mass;
    // 跟随率与子步数解耦。向下移动最多到最低节点触地，余量交给局部挤压。
    const f = this.carry * Math.min(1 - Math.exp(-dt * 105), 55 * dt / (Math.hypot(ex, ey, ez) + 1e-8));
    const sx = ex * f, sy = Math.max(ey * f, Math.min(0, -floor)), sz = ez * f;
    const damp = this.carry * (1 - Math.exp(-dt * 40)) / mass;
    const ux = sx - vx * damp, uy = sy - vy * damp, uz = sz - vz * damp;
    for (let i = b.n0 * 3; i < b.n1 * 3; i += 3) {
      x[i] += ux; x[i + 1] += uy; x[i + 2] += uz;
      p[i] += sx; p[i + 1] += sy; p[i + 2] += sz;
    }
  }

  // 每个子步调用
  apply(dt) {
    const w = this.world, x = w.x, im = w.invMass;
    if (this.main) this.follow(dt);
    // 在子步内跟随角目标，限制单次滚轮脉冲带来的角速度。
    const turn = dt * 16;
    this.appliedAngle += Math.max(-turn, Math.min(turn, this.angle - this.appliedAngle));
    const T = this.target, ax = this.axis, th = this.appliedAngle;
    // 让抓取刚度与节点质量解耦，限制目标跳变引起的单步拉伸。
    // 提高主体跟随力度，保留小水滴与小鱼的原始抓取柔度及单步安全限幅。
    const alpha = (w.bodies[this.body].kind === 'prop' ? 2.5e-5 : 4.5e-6) / (dt * dt);
    const maxMove = w.bodies[this.body].cell * 0.22;
    for (let i = 0; i < this.nodes.length; i++) {
      const n = this.nodes[i];
      const wpi = this.wp[i], wti = this.wt[i];
      const kTwist = th !== 0 ? 0.25 * wti * wti : 0;
      const k = Math.max(wpi * wpi, kTwist);
      if (k < 1e-4) continue;
      let ox = this.off[i * 3], oy = this.off[i * 3 + 1], oz = this.off[i * 3 + 2];
      if (th !== 0) {
        // Rodrigues 旋转：角度按 wt 衰减 → 螺旋形变
        const a = th * wti, c = Math.cos(a), s = Math.sin(a);
        const kd = (ax[0] * ox + ax[1] * oy + ax[2] * oz) * (1 - c);
        const cx = ax[1] * oz - ax[2] * oy, cy = ax[2] * ox - ax[0] * oz, cz = ax[0] * oy - ax[1] * ox;
        const rx = ox * c + cx * s + ax[0] * kd, ry = oy * c + cy * s + ax[1] * kd, rz = oz * c + cz * s + ax[2] * kd;
        ox = rx; oy = ry; oz = rz;
      }
      const tx = T[0] + ox, ty = Math.max(T[1] + oy, 0), tz = T[2] + oz;
      const wn = im[n];
      if (wn === 0) continue;
      const j = n * 3;
      const dx = tx - x[j], dy = ty - x[j + 1], dz = tz - x[j + 2];
      const f = Math.min(k / (k + alpha), maxMove / (Math.sqrt(dx * dx + dy * dy + dz * dz) + 1e-9));
      x[j] += dx * f; x[j + 1] += dy * f; x[j + 2] += dz * f;
    }
  }

  // 释放：返回限幅后的抛掷速度并注入
  release(time = this.history.at(-1)?.[0]) {
    const h = this.history;
    let vx = 0, vy = 0, vz = 0;
    if (h.length >= 2 && Number.isFinite(time)) {
      const a = h[0], b = h[h.length - 1];
      // 稀疏事件限幅，最后一次移动后停留 95 ms 即视为放下。
      const dt = Math.max(.012, Math.min(.075, b[0] - a[0]));
      const gain = (1 - smoothstep(.025, .095, time - b[0])) / dt;
      vx = (b[1] - a[1]) * gain; vy = (b[2] - a[2]) * gain; vz = (b[3] - a[3]) * gain;
    }
    const maxSpeed = this.main ? Math.min(6, 2.5 * this.viewHeight) : 7;
    const sp = Math.hypot(vx, vy, vz);
    if (sp > maxSpeed) { vx *= maxSpeed / sp; vy *= maxSpeed / sp; vz *= maxSpeed / sp; }
    const w = this.world;
    const carry = this.main ? Math.max(this.carry, smoothstep(.7, 1.6, sp / this.viewHeight)) : 0;
    if (carry > 0) {
      // 快甩时只替换质心速度，保留旋转和弹性回摆。停住再松手不抛出。
      const b = w.bodies[this.body], v = w.v;
      let mx = 0, my = 0, mz = 0, mass = 0;
      for (let n = b.n0; n < b.n1; n++) {
        const i = n * 3, m = w.mass[n];
        mx += m * v[i]; my += m * v[i + 1]; mz += m * v[i + 2]; mass += m;
      }
      const dx = (vx - mx / mass) * carry, dy = (vy - my / mass) * carry, dz = (vz - mz / mass) * carry;
      for (let i = b.n0 * 3; i < b.n1 * 3; i += 3) {
        v[i] += dx; v[i + 1] += dy; v[i + 2] += dz;
      }
    }
    for (let i = 0; i < this.nodes.length; i++) {
      const n = this.nodes[i], k = this.wp[i] * 0.8 * (1 - carry);
      if (k <= 0) continue;
      w.v[n * 3] += (vx - w.v[n * 3]) * k;
      w.v[n * 3 + 1] += (vy - w.v[n * 3 + 1]) * k;
      w.v[n * 3 + 2] += (vz - w.v[n * 3 + 2]) * k;
    }
    return [vx, vy, vz];
  }
}
