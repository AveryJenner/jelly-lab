// interaction.js — 鼠标与触摸交互
// 点击模型 → 抓取软体；点击空白 → 旋转相机；右键/中键拖动 → 平移；
// 抓取时滚轮 → 扭转软体；未抓取时滚轮 → 缩放；双指：缩放 + 旋转（抓取时第二指 → 扭转）。
// 处理 Pointer Capture、pointercancel、lostpointercapture、窗口失焦与多点触摸结束，杜绝抓取残留。

export class Interaction {
  constructor(canvas, camera, app) {
    this.c = canvas; this.cam = camera; this.app = app;
    this.pointers = new Map();
    this.mode = 'idle';
    this.grabPointer = -1;
    this.twist = 0;
    this.lastHover = 0;
    const on = (t, f, o) => canvas.addEventListener(t, f, o);
    this.handlers = {
      down: (e) => this.onDown(e), move: (e) => this.onMove(e), up: (e) => this.onUp(e),
      wheel: (e) => this.onWheel(e), ctx: (e) => e.preventDefault(), blur: () => this.cancelAll(),
      vis: () => { if (document.hidden) this.cancelAll(); },
    };
    on('pointerdown', this.handlers.down);
    on('pointermove', this.handlers.move);
    on('pointerup', this.handlers.up);
    on('pointercancel', this.handlers.up);
    on('lostpointercapture', this.handlers.up);
    on('wheel', this.handlers.wheel, { passive: false });
    on('contextmenu', this.handlers.ctx);
    window.addEventListener('blur', this.handlers.blur);
    document.addEventListener('visibilitychange', this.handlers.vis);
  }

  local(e) { const r = this.c.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top, r.width, r.height]; }

  onDown(e) {
    e.preventDefault();
    if (this.pointers.size >= 2) return;
    try { this.c.setPointerCapture(e.pointerId); } catch (_) { /* 某些合成事件不支持 */ }
    const [x, y, w, h] = this.local(e);
    this.pointers.set(e.pointerId, { x, y, sx: x, sy: y });
    if (this.pointers.size === 1) {
      if (e.button === 2 || e.button === 1) { this.mode = 'pan'; this.cam.dragging = true; return; }
      const { ro, rd } = this.cam.ray(x, y, w, h);
      const hit = this.app.paused ? null : this.app.pick(ro, rd);
      if (hit) {
        this.mode = 'grab'; this.grabPointer = e.pointerId; this.twist = 0;
        this.grabPoint = hit.point; this.planeN = this.cam.forward.slice();
        this.app.grabStart(hit, e.timeStamp * .001);
        this.c.style.cursor = 'grabbing';
      } else { this.mode = 'orbit'; this.cam.dragging = true; this.c.style.cursor = 'default'; }
    } else if (this.pointers.size === 2) {
      const pts = [...this.pointers.values()];
      this.pinch0 = { d: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y), a: Math.atan2(pts[1].y - pts[0].y, pts[1].x - pts[0].x), mx: (pts[0].x + pts[1].x) / 2, my: (pts[0].y + pts[1].y) / 2 };
      if (this.mode === 'grab') this.mode = 'grabTwist';
      else this.mode = 'pinch';
    }
  }

  planePoint(x, y, w, h) {
    const { ro, rd } = this.cam.ray(x, y, w, h);
    const n = this.planeN, p = this.grabPoint;
    const den = rd[0] * n[0] + rd[1] * n[1] + rd[2] * n[2];
    if (Math.abs(den) < 1e-5) return null;
    let t = ((p[0] - ro[0]) * n[0] + (p[1] - ro[1]) * n[1] + (p[2] - ro[2]) * n[2]) / den;
    // 拖到画面下方时沿视线落到桌面，避免只截断高度后目标偏离光标。
    if (ro[1] > .01 && rd[1] < -1e-5) t = Math.min(t, (.01 - ro[1]) / rd[1]);
    return [ro[0] + rd[0] * t, ro[1] + rd[1] * t, ro[2] + rd[2] * t];
  }

  onMove(e) {
    const [x, y, w, h] = this.local(e);
    const p = this.pointers.get(e.pointerId);
    if (!p) {
      // 悬停：节流的轻量拾取，切换 grab 光标
      const now = performance.now();
      if (e.pointerType === 'mouse' && now - this.lastHover > 60) {
        this.lastHover = now;
        const { ro, rd } = this.cam.ray(x, y, w, h);
        this.c.style.cursor = !this.app.paused && this.app.hover(ro, rd) ? 'grab' : 'default';
      }
      return;
    }
    const dx = x - p.x, dy = y - p.y;
    p.x = x; p.y = y;
    if (this.mode === 'orbit') this.cam.orbit(dx, dy);
    else if (this.mode === 'pan') this.cam.pan(dx, dy, h);
    else if (this.mode === 'grab' || this.mode === 'grabTwist') {
      if (e.pointerId === this.grabPointer) {
        const q = this.planePoint(x, y, w, h);
        if (q) this.app.grabMove(q, e.timeStamp * .001);
      }
      if (this.mode === 'grabTwist' && this.pointers.size >= 2) {
        const pts = [...this.pointers.values()];
        const a = Math.atan2(pts[1].y - pts[0].y, pts[1].x - pts[0].x);
        // 按相邻两帧的最短角差累积，跨 ±π 时不跳整圈。两指重合时方向无定义。
        const d = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        const da = a - this.pinch0.a;
        if (d > 2 && this.pinch0.d > 2) {
          this.twist = Math.max(-4, Math.min(4, this.twist + Math.atan2(Math.sin(da), Math.cos(da))));
        }
        this.pinch0.a = a; this.pinch0.d = d;
        this.app.twist(this.twist);
      }
    } else if (this.mode === 'pinch' && this.pointers.size >= 2) {
      const pts = [...this.pointers.values()];
      const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      const a = Math.atan2(pts[1].y - pts[0].y, pts[1].x - pts[0].x);
      const mx = (pts[0].x + pts[1].x) / 2, my = (pts[0].y + pts[1].y) / 2;
      if (d > 2 && this.pinch0.d > 2) {
        this.cam.zoom(this.pinch0.d / d);
        const da = a - this.pinch0.a;
        this.cam.rotateBy(-Math.atan2(Math.sin(da), Math.cos(da)));
      }
      this.cam.pan(mx - this.pinch0.mx, my - this.pinch0.my, h);
      this.pinch0 = { d, a, mx, my };
    }
  }

  onUp(e) {
    if (!this.pointers.has(e.pointerId)) return;
    this.pointers.delete(e.pointerId);
    try { if (this.c.hasPointerCapture(e.pointerId)) this.c.releasePointerCapture(e.pointerId); } catch (_) { /* noop */ }
    if (this.mode === 'grab' || this.mode === 'grabTwist') {
      if (e.pointerId === this.grabPointer) { this.endGrab(e.type !== 'pointerup', e.timeStamp * .001); this.mode = this.pointers.size ? 'orbit' : 'idle'; }
      else if (this.pointers.size === 1) this.mode = 'grab';
    } else if (this.mode === 'pinch') {
      this.mode = this.pointers.size === 1 ? 'orbit' : 'idle';
    } else if (this.pointers.size === 0) this.mode = 'idle';
    if (this.pointers.size === 0) { this.cam.release(); this.mode = 'idle'; }
  }

  onWheel(e) {
    e.preventDefault();
    const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    if (this.mode === 'grab' || this.mode === 'grabTwist') {
      this.twist += dy * 0.0045;
      this.twist = Math.max(-4, Math.min(4, this.twist));
      this.app.twist(this.twist);
    } else this.cam.zoom(Math.exp(dy * 0.0011));
  }

  endGrab(cancelled = false, time) {
    if (this.grabPointer >= 0) this.app.grabEnd(cancelled, time);
    this.grabPointer = -1; this.twist = 0;
    this.c.style.cursor = 'default';
  }

  // 外部取消（切换模型、失焦、Worker 回收被抓物体）
  cancelAll() {
    for (const id of this.pointers.keys()) { try { this.c.releasePointerCapture(id); } catch (_) { /* noop */ } }
    this.pointers.clear();
    if (this.mode === 'grab' || this.mode === 'grabTwist') this.endGrab(true);
    this.c.style.cursor = 'default'; this.mode = 'idle'; this.cam.release();
  }
  grabLost() { if (this.mode === 'grab' || this.mode === 'grabTwist') { this.grabPointer = -1; this.mode = this.pointers.size ? 'orbit' : 'idle'; this.c.style.cursor = 'default'; } }
}
