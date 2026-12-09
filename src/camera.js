// camera.js — 透视产品摄影相机：轨道旋转 / 缩放 / 平移，带惯性与阻尼
// 构图：通过投影矩阵的镜头平移（lens shift）把模型中心放到画面约 43% / 55% 位置，
// 不旋转相机、不引入额外透视畸变。
import { lookAt, perspective, mul4, invert4, clamp } from './math.js';

export class OrbitCamera {
  constructor() {
    this.fov = (34 * Math.PI) / 180;
    this.az = 0.6; this.el = 0.36; this.dist = 4; this.target = [0, 0.2, 0];
    this.goal = { az: 0.6, el: 0.36, dist: 4, target: [0, 0.2, 0] };
    this.vel = { az: 0, el: 0 };
    this.fitDist = 4;
    this.shift = [0.14, 0.1];
    this.dragging = false;
  }
  // ext: 模型半尺寸 [x, y, z]；按水平占比 fill 与竖直投影尺寸共同确定距离
  fit(center, ext, opts, aspect, immediate = false) {
    const tanV = Math.tan(this.fov / 2), tanH = tanV * aspect;
    const fill = aspect < 0.9 ? 0.86 : opts.fill;
    const rxz = Math.max(ext[0], ext[2]);
    let d = rxz / (fill * tanH);
    const rv = Math.min(ext[0], ext[2]) * Math.sin(opts.el) + ext[1] * Math.cos(opts.el);
    d = Math.max(d, rv / ((aspect < 0.9 ? 0.5 : 0.62) * tanV));
    this.fitDist = d;
    this.goal.az = opts.az; this.goal.el = opts.el; this.goal.dist = d;
    this.goal.target = [center[0], Math.max(center[1] * 0.7, 0.12), center[2]];
    this.vel.az = this.vel.el = 0;
    if (immediate) { this.az = opts.az; this.el = opts.el; this.dist = d; this.target = this.goal.target.slice(); }
  }
  orbit(dx, dy) {
    this.goal.az -= dx * 0.0058; this.goal.el = clamp(this.goal.el + dy * 0.0045, 0.04, 1.45);
    this.vel.az = -dx * 0.0058 * 60; this.vel.el = dy * 0.0045 * 60;
  }
  rotateBy(a) { this.goal.az += a; }
  zoom(f) { this.goal.dist = clamp(this.goal.dist * f, this.fitDist * 0.35, this.fitDist * 2.6); }
  pan(dx, dy, h) {
    const k = (this.dist * Math.tan(this.fov / 2) * 2) / h;
    const r = [Math.cos(this.az), 0, -Math.sin(this.az)];
    const u = [-Math.sin(this.el) * Math.sin(this.az), Math.cos(this.el), -Math.sin(this.el) * Math.cos(this.az)];
    for (let i = 0; i < 3; i++) this.goal.target[i] += (-r[i] * dx + u[i] * dy) * k;
    this.goal.target[1] = clamp(this.goal.target[1], -0.2, 2);
  }
  release() { this.dragging = false; }
  update(dt, aspect) {
    // 松手后的惯性滑行（指数衰减）
    if (!this.dragging) {
      const decay = Math.exp(-dt * 5);
      this.goal.az += this.vel.az * dt * 0.35; this.goal.el = clamp(this.goal.el + this.vel.el * dt * 0.35, 0.04, 1.45);
      this.vel.az *= decay; this.vel.el *= decay;
    } else { this.vel.az *= 0.8; this.vel.el *= 0.8; }
    // 阻尼跟随
    const k = 1 - Math.exp(-dt * 9);
    this.az += (this.goal.az - this.az) * k;
    this.el += (this.goal.el - this.el) * k;
    this.dist += (this.goal.dist - this.dist) * k;
    for (let i = 0; i < 3; i++) this.target[i] += (this.goal.target[i] - this.target[i]) * k;
    const ce = Math.cos(this.el);
    this.eye = [this.target[0] + this.dist * ce * Math.sin(this.az), this.target[1] + this.dist * Math.sin(this.el), this.target[2] + this.dist * ce * Math.cos(this.az)];
    this.view = lookAt(this.eye, this.target, [0, 1, 0]);
    this.proj = perspective(this.fov, aspect, Math.max(0.02, this.dist * 0.05), this.dist * 12 + 20, this.shift[0], this.shift[1]);
    this.viewProj = mul4(this.proj, this.view);
    this.invViewProj = invert4(this.viewProj);
    this.refDepth = this.dist;
    this.forward = [-ce * Math.sin(this.az), -Math.sin(this.el), -ce * Math.cos(this.az)];
  }
  // 屏幕像素 → 世界射线
  ray(px, py, w, h) {
    const x = (px / w) * 2 - 1, y = 1 - (py / h) * 2;
    const m = this.invViewProj;
    const tr = (z) => {
      const X = m[0] * x + m[4] * y + m[8] * z + m[12], Y = m[1] * x + m[5] * y + m[9] * z + m[13];
      const Z = m[2] * x + m[6] * y + m[10] * z + m[14], W = m[3] * x + m[7] * y + m[11] * z + m[15];
      return [X / W, Y / W, Z / W];
    };
    const a = tr(0), b = tr(1);
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], l = Math.hypot(...d);
    return { ro: a, rd: d.map((v) => v / l) };
  }
}
