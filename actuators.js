// actuators.js — 通过修改局部四面体静止形状驱动的"肌肉"动作，以及运动学碰撞体
// 原理：不直接移动顶点，而是改变形状匹配约束的目标静止偏移 q（world.restQFrom），
// 软体在惯性、重力、地面接触与体积约束下自然地"追赶"新的静止形状。
// 体积约束仍以原始静止体积为目标 → 弯曲时脊柱上/下侧的纵向伸缩由截面补偿保持体积。

// 背腹方向的脊柱弯曲：κ(x) 为沿体轴的曲率（rad/单位长度），θ>0 时尾部抬起
export class SpineBend {
  constructor(world, body, opts) {
    this.world = world; this.body = body;
    this.pivot = opts.pivot; this.xmin = opts.xmin; this.YC = opts.YC;
    const x = world.rest;
    const nodes = [];
    for (let n = body.n0; n < body.n1; n++) if (x[n * 3] < this.pivot + 0.02) nodes.push(n);
    this.nodes = new Int32Array(nodes);
    const mark = new Uint8Array(world.n); for (const n of nodes) mark[n] = 1;
    const tets = [];
    for (let t = body.t0; t < body.t1; t++) {
      const T = world.tets;
      if (mark[T[t * 4]] || mark[T[t * 4 + 1]] || mark[T[t * 4 + 2]] || mark[T[t * 4 + 3]]) tets.push(t);
    }
    this.tets = new Int32Array(tets);
    this.target = world.rest.slice();
    this.N = 64;
    this.sx = new Float32Array(this.N + 1); this.sy = new Float32Array(this.N + 1); this.th = new Float32Array(this.N + 1);
    this.active = false;
  }
  // 积分弯曲后的脊柱并更新目标静止形状
  apply(kappa) {
    const { N, pivot, xmin, YC } = this;
    const h = (pivot - xmin) / N;
    let px = pivot, py = YC(pivot), th = 0;
    this.sx[0] = px; this.sy[0] = py; this.th[0] = 0;
    for (let i = 1; i <= N; i++) {
      const x0 = pivot - (i - 1) * h, x1 = pivot - i * h;
      th += kappa(x0 - h * 0.5) * h;
      // 静止脊柱段 (−h, ΔYC) 旋转 −θ
      const dx = -h, dy = YC(x1) - YC(x0);
      const c = Math.cos(th), s = Math.sin(th);
      px += dx * c + dy * s; py += -dx * s + dy * c;
      this.sx[i] = px; this.sy[i] = py; this.th[i] = th;
    }
    const R = this.world.rest, T = this.target;
    for (const n of this.nodes) {
      const x = R[n * 3], y = R[n * 3 + 1];
      if (x >= pivot) { T[n * 3] = x; T[n * 3 + 1] = y; continue; }
      let f = (pivot - x) / h; f = Math.min(Math.max(f, 0), N - 1e-4);
      const i = Math.floor(f), u = f - i;
      const Sx = this.sx[i] + (this.sx[i + 1] - this.sx[i]) * u;
      const Sy = this.sy[i] + (this.sy[i + 1] - this.sy[i]) * u;
      const t = this.th[i] + (this.th[i + 1] - this.th[i]) * u;
      // 超出脊柱采样范围（尾鳍末端）时沿切线外推
      const extra = x < xmin ? xmin - x : 0;
      const dy = y - YC(Math.max(x, xmin));
      const ct = Math.cos(t), st = Math.sin(t);
      T[n * 3] = Sx - extra * ct + st * dy;
      T[n * 3 + 1] = Sy + extra * st + ct * dy;
    }
    this.world.restQFrom(T, 0, 0, this.tets);
    this.active = true;
  }
  restore() {
    if (!this.active) return;
    this.world.restQFrom(this.world.rest, 0, 0, this.tets);
    this.active = false;
  }
}

// 运动学球形按压体（Poke）
export class SphereCollider {
  constructor(body, c, r) { this.body = body; this.c = c.slice(); this.r = r; }
  apply(w) {
    const x = w.x, c = this.c, r = this.r;
    for (let n = this.body.n0; n < this.body.n1; n++) {
      const dx = x[n * 3] - c[0], dy = x[n * 3 + 1] - c[1], dz = x[n * 3 + 2] - c[2];
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 >= r * r || d2 < 1e-12) continue;
      const d = Math.sqrt(d2), k = r / d;
      x[n * 3] = c[0] + dx * k; x[n * 3 + 1] = c[1] + dy * k; x[n * 3 + 2] = c[2] + dz * k;
    }
  }
}

// 运动学水平压板（Squish）：y ≤ plane，带摩擦（接触时抑制切向滑移）
export class PlaneCollider {
  constructor(body, y) { this.body = body; this.y = y; }
  apply(w) {
    const x = w.x, p = w.p, Y = this.y;
    for (let n = this.body.n0; n < this.body.n1; n++) {
      const i = n * 3;
      if (x[i + 1] <= Y) continue;
      const pen = x[i + 1] - Y;
      x[i + 1] = Y;
      const dx = x[i] - p[i], dz = x[i + 2] - p[i + 2];
      const dl = Math.hypot(dx, dz);
      if (dl < 0.5 * pen) { x[i] = p[i]; x[i + 2] = p[i + 2]; }
      else if (dl > 0) { const f = Math.min(0.3 * pen / dl, 1); x[i] -= dx * f; x[i + 2] -= dz * f; }
    }
  }
}

// 动作时间线小工具
export const easeInOut = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
