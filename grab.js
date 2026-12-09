// grab.js — 软抓取约束（Soft Grab）+ 扭转（Twist）+ 抛掷（Throw）
// 抓取：以射线命中点 P 为中心，选取半径 R 内同一物体的节点，按距离平滑衰减的权重 wp
//   约束目标：target_k = T + Rot(axis, θ·wt_k) · o_k，o_k 为抓取瞬间节点相对 P 的偏移
//   XPBD：C = |x_k - target_k|，α̃ = α_grab / (dt² · wp_k²)，权重越小约束越软 → 局部隆起与弹性传递
// 扭转：滚轮/第二指旋转累积 θ，在更大半径 Rt 内按 wt_k 施加旋转目标，形成螺旋扭曲应力
// 抛掷：记录最近 ~100ms 的目标轨迹，释放时把速度（限幅）注入被抓节点

export class Grab {
  constructor(world, bodyIndex, hit, radius, twistRadius, axis, region = null) {
    this.world = world;
    this.body = bodyIndex;
    this.target = hit.slice();
    this.origin = hit.slice();
    this.axis = axis;
    this.angle = 0;
    this.appliedAngle = 0;
    this.history = [];
    const b = world.bodies[bodyIndex];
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
    this.target[0] = p[0]; this.target[1] = Math.max(p[1], 0.01); this.target[2] = p[2];
    this.history.push([time, this.target[0], this.target[1], this.target[2]]);
    while (this.history.length > 2 && time - this.history[0][0] > 0.1) this.history.shift();
  }

  // 每个子步调用
  apply(dt) {
    const w = this.world, x = w.x, im = w.invMass;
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
  release(maxSpeed = 7) {
    const h = this.history;
    let vx = 0, vy = 0, vz = 0;
    if (h.length >= 2) {
      const a = h[0], b = h[h.length - 1], dt = Math.max(b[0] - a[0], 1e-3);
      vx = (b[1] - a[1]) / dt; vy = (b[2] - a[2]) / dt; vz = (b[3] - a[3]) / dt;
    }
    const sp = Math.hypot(vx, vy, vz);
    if (sp > maxSpeed) { vx *= maxSpeed / sp; vy *= maxSpeed / sp; vz *= maxSpeed / sp; }
    const w = this.world;
    for (let i = 0; i < this.nodes.length; i++) {
      const n = this.nodes[i], k = this.wp[i] * 0.8;
      if (k <= 0) continue;
      w.v[n * 3] += (vx - w.v[n * 3]) * k;
      w.v[n * 3 + 1] += (vy - w.v[n * 3 + 1]) * k;
      w.v[n * 3 + 2] += (vz - w.v[n * 3 + 2]) * k;
    }
    return [vx, vy, vz];
  }
}
