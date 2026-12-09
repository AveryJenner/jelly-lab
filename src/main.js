// main.js — JELLY LAB 应用入口
// 职责：WebGPU 渲染器初始化、模型切换、唯一的主动画循环、交互与 UI 接线。
// 物理与建模运行在 Worker（simWorker.js）；主线程持有最新节点数据用于渲染与拾取。

import { Renderer } from './renderer.js';
import { OrbitCamera } from './camera.js';
import { Interaction } from './interaction.js?v=11';
import { UI } from './ui.js';
import { dot, normalize, sub } from './math.js';
import dolphin from './models/dolphin.js';
import octopus from './models/octopus.js';
import orca from './models/orca.js';
import dessert from './models/dessert.js';
import dumbo from './models/dumbo.js?v=10.1';
import nudi from './models/nudi.js?v=10.2';

const MODELS = [dolphin, octopus, orca, dessert, dumbo, nudi];
const DEF = Object.fromEntries(MODELS.map((m) => [m.key, m]));
// 摄影棚灯光（世界空间固定）：左上前柔光箱、右前补光、后上方轮廓光
const KEY = normalize([0.36, 0.736, -0.574]);
const FILL = normalize([0.905, 0.331, 0.273]);
const RIM = normalize([-0.64, 0.74, 0.21]);

// Keep the worker and shader requests on the same release as the page entry.
const release = new URL(import.meta.url).search;

async function loadShaders() {
  const names = ['common', 'skinning', 'shadow', 'thickness', 'ground', 'jelly', 'postprocess'];
  const out = {};
  await Promise.all(names.map(async (n) => {
    const r = await fetch(new URL('./shaders/' + n + '.wgsl' + release, import.meta.url));
    if (!r.ok) throw new Error('Could not load shader ' + n + '.wgsl (' + r.status + '). Serve the project over HTTP.');
    out[n === 'postprocess' ? 'post' : n] = await r.text();
  }));
  return out;
}

class App {
  constructor() {
    this.canvas = document.getElementById('gfx');
    this.state = {};       // 每个模型的 UI 状态（调色板、滑块），切换回来时保留
    for (const m of MODELS) this.state[m.key] = { palette: 0, ...m.defaults };
    this.speed = 1; this.paused = false; this.showMesh = false;
    this.frame = null; this.render = null; this.loading = false; this.pending = null;
    this.actionStates = {}; // 保留物理线程已确认的开关，加载失败时恢复到面板。
    this.stepInFlight = false; this.returnBuf = null; this.wallAcc = 0;
    this.needsStep = this.needsDraw = true;
    this.fps = { frames: 0, t0: performance.now(), value: 0 };
    window.__jelly = this; // 便于自动化测试与调试
  }

  async start() {
    this.ui = new UI(MODELS, {
      onModel: (k) => this.switchModel(k),
      // 面板可能已显示排队中的模型，不能把参数写进正在建模的对象。
      onPalette: (key, i) => { if (DEF[key]?.palettes[i]) { this.state[key].palette = i; this.needsDraw = true; } },
      onSlider: (key, k, v) => {
        if (!Number.isFinite(v)) return;
        this.state[key][k] = v;
        this.needsDraw = true;
        if (key === this.key && k !== 'glow') this.input({ type: 'param', [k]: v });
      },
      onAction: (id) => {
        if (!this.paused && !this.loading) this.input({ type: 'action', id });
      },
      onReset: () => {
        this.interaction.cancelAll();
        this.input({ type: 'reset' });
        this.ui.clearActionStates();
      },
      onSpeed: (s) => { this.speed = s; },
      onMesh: (b) => { this.showMesh = b; this.needsDraw = true; },
      onPause: () => {
        this.paused = !this.paused;
        this.needsStep = true;
        if (this.paused) this.interaction?.cancelAll();
        this.ui.setPaused(this.paused);
      },
    });
    // WebGPU 初始化前暂不接受模型请求。
    document.getElementById('switcher').inert = true;
    const showError = (msg) => { if (!this.fatal) { this.fatal = true; this.ui.error('Rendering stopped', msg); } };
    try {
      const shaders = await loadShaders();
      this.renderer = new Renderer(this.canvas, showError);
      await this.renderer.init(shaders);
    } catch (e) {
      console.error(e);
      this.ui.error('WebGPU unavailable', (e && e.message) || String(e));
      this.fatal = true;
      return;
    }
    this.camera = new OrbitCamera();
    this.interaction = new Interaction(this.canvas, this.camera, this);
    this.sim = new Worker(new URL('./physics/simWorker.js' + release, import.meta.url), { type: 'module' });
    this.sim.onmessage = (e) => this.onSim(e.data);
    this.sim.onerror = (e) => { console.error(e); showError('Physics worker failed: ' + (e.message || 'unknown error')); };
    this.resize();
    new ResizeObserver(() => this.resize()).observe(document.body);
    window.addEventListener('resize', () => this.resize());
    document.getElementById('switcher').inert = false;
    this.switchModel('dolphin');
    document.addEventListener('visibilitychange', () => {
      this.last = performance.now();
      this.needsDraw = true;
    });
    this.last = performance.now();
    requestAnimationFrame((t) => this.loop(t));
  }

  resize() {
    // The renderer already supersamples by up to 1.5x. Bound the extra
    // high-DPI cost on touch screens, including large portrait tablets.
    const touch = matchMedia('(pointer: coarse)').matches;
    const area = Math.max(1, this.canvas.clientWidth * this.canvas.clientHeight);
    const cap = touch ? Math.min(1.5, Math.sqrt(960000 / area)) : 1.75;
    const dpr = Math.min(window.devicePixelRatio || 1, Math.max(1, cap));
    this.needsDraw = true;
    const w = Math.max(1, Math.floor(this.canvas.clientWidth * dpr)), h = Math.max(1, Math.floor(this.canvas.clientHeight * dpr));
    this.renderer.resize(w, h);
    // Keep the specimen clear of the bottom drawer on phones and portrait tablets.
    const mobile = matchMedia('(max-width: 920px), (max-aspect-ratio: 9/10), (max-height: 560px)').matches;
    this.camera.shift = mobile ? [0, this.canvas.clientHeight <= 560 ? 0 : -.12] : [.14, .1];
    if (this.render && this.fitInfo) this.fitCamera(false);
  }

  switchModel(key) {
    if (!this.sim || !Object.hasOwn(DEF, key)) return;
    if (this.loading) {
      this.pending = key;
      this.ui.setModel(DEF[key], this.state[key]);
      this.ui.status('CASTING ' + DEF[key].title.toUpperCase() + ' …');
      return;
    }
    if (key === this.key && this.render) return;
    this.interaction.cancelAll();
    this.loading = true;
    this.ui.setLoading(true);
    this.key = key;
    this.ui.setModel(DEF[key], this.state[key]);
    this.ui.status('CASTING ' + DEF[key].title.toUpperCase() + ' …');
    const st = this.state[key];
    this.sim.postMessage({ type: 'load', key, params: { firmness: st.firmness, damping: st.damping } });
  }

  onSim(m) {
    if (m.type === 'loaded') {
      if (m.key !== this.key) return;
      this.render = m;
      this.needsStep = true;
      this.actionStates = {};
      this.renderer.setModel(m.render, m.nodeCount, m.edges);
      this.frame = null; this.returnBuf = null; this.stepInFlight = false;
      this.cpuPos = new Float32Array(m.render.vertexCount * 3);
      this.cpuStamp = new Uint32Array(m.render.vertexCount); this.stamp = 1;
      const b = m.bounds;
      const c = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
      const ext = [(b.max[0] - b.min[0]) / 2, (b.max[1] - b.min[1]) / 2, (b.max[2] - b.min[2]) / 2];
      const r = Math.hypot(ext[0], ext[1], ext[2]);
      this.fitInfo = { c, ext, r };
      this.fitCamera(!this.everFitted); this.everFitted = true;
      this.ui.clearActionStates();
      this.loading = false;
      this.ui.status(null);
      this.ui.setLoading(false);
      console.info(`[JELLY LAB] ${m.key}: ${m.stats.nodes} nodes, ${m.stats.tets} tets, ${m.stats.verts} render verts, ${m.stats.tris} tris, build ${m.buildMs.toFixed(0)} ms`);
      if (this.pending && this.pending !== this.key) { const p = this.pending; this.pending = null; this.switchModel(p); }
      this.pending = null;
    } else if (m.type === 'frame') {
      this.stepInFlight = false;
      if (this.loading || !this.render || m.nodes.byteLength !== this.render.nodeCount * 64) return;
      if (this.frame && this.frame.nodes && this.frame.nodes.byteLength === m.nodes.byteLength) this.returnBuf = this.frame.nodes;
      this.needsDraw = true;
      this.frame = { ...m, nodesF: new Float32Array(m.nodes), readouts: m.readouts || (this.frame && this.frame.readouts) };
      if (m.readouts) this.ui.setReadouts(m.readouts);
      if (m.health) this.health = m.health;
    } else if (m.type === 'resetDone') {
      this.actionStates = {};
      this.ui.clearActionStates();
    } else if (m.type === 'actionState') {
      if (typeof m.state === 'boolean') this.actionStates[m.id] = m.state;
      if (!this.loading) this.ui.setActionState(m.id, m.state);
    } else if (m.type === 'grabCancelled') {
      this.interaction.grabLost();
    } else if (m.type === 'error') {
      console.error(m.message, m.stack);
      // 加载失败时恢复上一个已完成的模型，允许用户直接重试。
      if (this.loading && m.request === 'load') {
        this.loading = false;
        this.ui.setLoading(false);
        this.key = this.render?.key;
        const retry = this.pending;
        this.pending = null;
        if (this.key) {
          this.ui.setModel(DEF[this.key], this.state[this.key]);
          for (const [id, on] of Object.entries(this.actionStates)) this.ui.setActionState(id, on);
          if (this.frame?.readouts) this.ui.setReadouts(this.frame.readouts);
        }
        this.ui.status('Model load failed. Select a model to retry.');
        if (retry && retry !== this.key) this.switchModel(retry);
        return;
      }
      this.ui.error('Simulation error', m.message);
    }
  }

  fitCamera(immediate) {
    const def = DEF[this.key], f = this.fitInfo;
    this.camera.fit(f.c, f.ext, def.camera, this.canvas.clientWidth / Math.max(1, this.canvas.clientHeight), immediate);
  }

  // ---------- 拾取（主线程，基于最新物理节点做 CPU 蒙皮） ----------
  vertexPos(v) {
    const o = v * 3;
    if (this.cpuStamp[v] === this.stamp) return o;
    const R = this.render.render, N = this.frame.nodesF, P = this.cpuPos;
    let x = 0, y = 0, z = 0;
    for (let q = 0; q < 4; q++) {
      const n = R.bindIdx[v * 4 + q] * 16, w = R.bindW[v * 4 + q];
      x += N[n] * w; y += N[n + 1] * w; z += N[n + 2] * w;
    }
    P[o] = x; P[o + 1] = y; P[o + 2] = z; this.cpuStamp[v] = this.stamp;
    return o;
  }
  pick(ro, rd) {
    if (!this.frame || this.loading) return null;
    this.stamp++;
    const R = this.render.render, I = R.indices, P = this.cpuPos;
    const ranges = R.ranges.shell.map((r) => ({ ...r, body: 0 })).concat(R.ranges.prop.filter((r) => this.frame.active[r.body]));
    let best = 1e9, hitBody = -1, tri = 0, bu = 0, bv = 0;
    for (const r of ranges) {
      if (!this.rayBody(ro, rd, r.body)) continue;
      for (let t = r.first; t < r.first + r.count; t += 3) {
        const a = this.vertexPos(I[t]), b = this.vertexPos(I[t + 1]), c = this.vertexPos(I[t + 2]);
        // Möller–Trumbore
        const e1x = P[b] - P[a], e1y = P[b + 1] - P[a + 1], e1z = P[b + 2] - P[a + 2];
        const e2x = P[c] - P[a], e2y = P[c + 1] - P[a + 1], e2z = P[c + 2] - P[a + 2];
        const px = rd[1] * e2z - rd[2] * e2y, py = rd[2] * e2x - rd[0] * e2z, pz = rd[0] * e2y - rd[1] * e2x;
        const det = e1x * px + e1y * py + e1z * pz;
        if (Math.abs(det) < 1e-12) continue;
        const inv = 1 / det;
        const tx = ro[0] - P[a], ty = ro[1] - P[a + 1], tz = ro[2] - P[a + 2];
        const u = (tx * px + ty * py + tz * pz) * inv; if (u < 0 || u > 1) continue;
        const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
        const v = (rd[0] * qx + rd[1] * qy + rd[2] * qz) * inv; if (v < 0 || u + v > 1) continue;
        const d = (e2x * qx + e2y * qy + e2z * qz) * inv;
        if (d > 1e-4 && d < best) { best = d; hitBody = r.body; tri = t; bu = u; bv = v; }
      }
    }
    if (hitBody < 0) return null;
    // 重心坐标回到静止表面。抬头、翻转或卷腕后仍按命中部位抓取。
    const rest = [0, 1, 2].map(j => (1 - bu - bv) * R.attrA[4 * I[tri] + j]
      + bu * R.attrA[4 * I[tri + 1] + j] + bv * R.attrA[4 * I[tri + 2] + j]);
    return { body: hitBody, rest, point: [ro[0] + rd[0] * best, ro[1] + rd[1] * best, ro[2] + rd[2] * best] };
  }
  // 射线与物体节点包围盒粗测
  rayBody(ro, rd, bi) {
    const b = this.render.bodies[bi], N = this.frame.nodesF;
    let mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9];
    for (let n = b.n0; n < b.n1; n++) for (let c = 0; c < 3; c++) { const v = N[n * 16 + c]; if (v < mn[c]) mn[c] = v; if (v > mx[c]) mx[c] = v; }
    let t0 = 0, t1 = 1e9; const pad = b.cell;
    for (let c = 0; c < 3; c++) {
      const inv = 1 / (rd[c] || 1e-12);
      let a = (mn[c] - pad - ro[c]) * inv, d = (mx[c] + pad - ro[c]) * inv;
      if (a > d) { const t = a; a = d; d = t; }
      t0 = Math.max(t0, a); t1 = Math.min(t1, d);
      if (t0 > t1) return false;
    }
    return true;
  }
  // 悬停：射线与节点球（轻量）
  hover(ro, rd) {
    if (!this.frame || this.loading) return false;
    const N = this.frame.nodesF;
    for (let bi = 0; bi < this.render.bodies.length; bi++) {
      const b = this.render.bodies[bi];
      if (!this.frame.active[bi]) continue;
      const r2 = (b.cell * 0.75) ** 2;
      for (let n = b.n0; n < b.n1; n++) {
        const dx = N[n * 16] - ro[0], dy = N[n * 16 + 1] - ro[1], dz = N[n * 16 + 2] - ro[2];
        const t = dx * rd[0] + dy * rd[1] + dz * rd[2];
        if (t < 0) continue;
        if (dx * dx + dy * dy + dz * dz - t * t < r2) return true;
      }
    }
    return false;
  }
  // Keep this flag separate from the last frame. A sleeping frame may
  // still be in flight when a new grab or action arrives.
  input(msg) {
    this.needsStep = true;
    this.sim.postMessage(msg);
  }

  grabStart(hit, time) {
    let c = this.frame.centroid;
    if (hit.body !== 0) {
      const b = this.render.bodies[hit.body], N = this.frame.nodesF; c = [0, 0, 0];
      for (let n = b.n0; n < b.n1; n++) for (let k = 0; k < 3; k++) c[k] += N[n * 16 + k] / (b.n1 - b.n0);
    }
    let ax = [hit.point[0] - c[0], hit.point[1] - c[1], hit.point[2] - c[2]];
    if (Math.hypot(...ax) < 1e-3) ax = this.camera.forward.slice();
    // 拾取平面上一个屏幕高度对应的世界距离，统一不同模型和缩放下的甩动手感。
    const depth = dot(sub(hit.point, this.camera.eye), this.camera.forward);
    const viewHeight = 2 * depth * Math.tan(this.camera.fov / 2);
    this.input({ type: 'grabStart', body: hit.body, point: hit.point, rest: hit.rest, axis: normalize(ax), time, viewHeight });
  }
  grabMove(p, time) { this.sim.postMessage({ type: 'grabMove', point: p, time }); }
  twist(a) { this.sim.postMessage({ type: 'twist', angle: a }); }
  grabEnd(cancelled, time) { this.sim.postMessage({ type: 'grabEnd', cancelled, time }); }

  // ---------- 唯一的主动画循环 ----------
  loop(now) {
    requestAnimationFrame((t) => this.loop(t));
    if (this.fatal) return;
    const dt = Math.min((now - this.last) / 1000, 0.1);
    this.last = now;
    const active = this.needsStep || (!this.paused && !this.frame?.sleeping);
    this.wallAcc = active && !this.loading ? this.wallAcc + dt : 0;
    if (active && !this.loading && this.render && !this.stepInFlight) {
      this.needsStep = false;
      const msg = { type: 'step', dt: this.wallAcc, speed: this.speed, paused: this.paused };
      const transfer = [];
      if (this.returnBuf) { msg.buffer = this.returnBuf; transfer.push(this.returnBuf); this.returnBuf = null; if (this.frame) this.frame = { ...this.frame }; }
      this.sim.postMessage(msg, transfer);
      this.stepInFlight = true; this.wallAcc = 0;
    }
    this.camera.update(dt, this.canvas.clientWidth / Math.max(1, this.canvas.clientHeight));
    // Keep the last presented image until the camera, material or pose changes.
    const matrix = this.camera.viewProj;
    if (this.frame && !this.loading && this.frame.nodesF.byteLength &&
        (this.needsDraw || !this.lastView || matrix.some((x,i) => Math.abs(x-this.lastView[i]) > 1e-5))) {
      this.draw();
      this.fps.frames++;
      this.lastView = matrix;
      this.needsDraw = false;
    }
    // 只统计真正提交的渲染帧。
    if (now - this.fps.t0 > 1000) { this.fps.value = (this.fps.frames * 1000) / (now - this.fps.t0); this.fps.frames = 0; this.fps.t0 = now; }
  }

  draw() {
    const def = DEF[this.key], st = this.state[this.key], R = this.render.render, F = this.frame;
    const pal = def.palettes[st.palette];
    const draws = {
      jelly: R.ranges.shell.concat(R.ranges.prop.filter((r) => F.active[r.body])),
      core: R.ranges.core,
      opaque: R.ranges.opaque,
      inner: R.ranges.inner.concat(R.ranges.stomach.filter((r) => F.stomach && F.stomach[r.slot])),
    };
    const c = F.centroid;
    this.renderer.render(F.nodesF, {
      camera: this.camera, lightDir: KEY, fillDir: FILL, rimDir: RIM,
      center: [c[0], Math.max(c[1], 0.15), c[2]], radius: this.fitInfo.r,
      material: pal, time: F.time, glow: st.glow, modelId: def.modelId, white: F.white || 0,
      showMesh: this.showMesh, draws, exposure: 1.1,
    });
  }
}

new App().start();