// octopus.js — 02 / Octopus Jelly
import { octopusSDF, octoCoreSDF, octoLabel, ARMS, ARM_COUNT, armFrame, armRadius, armParam, twistAt, ARM_SAMPLES } from './octopusShape.js';
import { uvSphere, MAT } from './common.js';
import { surfacePoint, lathe, mergeMeshes } from './shapes.js';
import { material } from './palette.js';
import { easeInOut } from './actuators.js';
import { smoothstep } from './math.js';

// 吸盘剖面 (ρ, h, 杯深参数)：中央内凹、隆起的环形边缘、外壁埋入腕体
const SUCKER = [[0, -0.2, 1], [0.28, -0.16, 0.92], [0.5, 0.04, 0.62], [0.68, 0.3, 0.3], [0.84, 0.38, 0.08], [1.0, 0.27, 0], [1.07, 0.04, 0], [1.0, -0.45, 0]];

function buildSuckers() {
  const groups = [];
  for (let i = 0; i < ARM_COUNT; i++) {
    const a = ARMS[i], f = armFrame(a), L = a.length, n = ARM_SAMPLES;
    const list = [];
    for (const row of [-1, 1]) {
      let s = 0.34 + (row > 0 ? 0.018 : 0);
      while (s < 0.965) {
        const k = Math.min(Math.floor(s * n), n - 1), u = s * n - k;
        const lerp3 = (A, B) => [A[0] + (B[0] - A[0]) * u, A[1] + (B[1] - A[1]) * u, A[2] + (B[2] - A[2]) * u];
        const P = lerp3(f.P[k], f.P[k + 1]), T = lerp3(f.T[k], f.T[k + 1]);
        const B = lerp3(f.B[k], f.B[k + 1]), Nd = lerp3(f.Nd[k], f.Nd[k + 1]);
        const rad = armRadius(s);
        const rs = 0.326 * rad + 0.002;
        // 轴向扭转：使吸盘面朝外翻
        const tau = twistAt(a, s), ct = Math.cos(tau), st = Math.sin(tau);
        const Nd2 = [Nd[0] * ct + B[0] * st, Nd[1] * ct + B[1] * st, Nd[2] * ct + B[2] * st];
        const B2 = [B[0] * ct - Nd[0] * st, B[1] * ct - Nd[1] * st, B[2] * ct - Nd[2] * st];
        const beta = 0.5 * row;
        let d = [-Nd2[0] * Math.cos(beta) + B2[0] * Math.sin(beta), -Nd2[1] * Math.cos(beta) + B2[1] * Math.sin(beta), -Nd2[2] * Math.cos(beta) + B2[2] * Math.sin(beta)];
        const dl = Math.hypot(...d); d = d.map((v) => v / dl);
        const sink = d[1] < -0.35 ? 0.53 : 0.075;     // 压在桌面上的吸盘更深地嵌入腕体
        const c = [P[0] + d[0] * (rad - rs * sink), P[1] + d[1] * (rad - rs * sink), P[2] + d[2] * (rad - rs * sink)];
        const m = lathe(c, d, rs, SUCKER, 12);
        // 扩展属性：x = 杯深，y = 所在腕的 s（白腕时一同变色）
        for (let q = 0; q < m.attr.length; q += 4) m.attr[q + 1] = s;
        list.push(m);
        s += (2.65 * rs) / L;
      }
    }
    const g = mergeMeshes(list);
    groups.push({ name: 'suckers' + i, kind: 'opaque', matId: MAT.SUCKER, ...g, labelOf: (x, y, z) => (Math.hypot(x, z) < 0.36 ? 0 : i + 1) });
  }
  return groups;
}

export default {
  key: 'octopus', label: 'Octopus', number: '046', modelId: 1,
  title: 'Octopus Jelly',
  description: 'A translucent octopus with eight curling arms, rubbery suction cups and a softly glowing core.',
  inside: {
    Shape: 'Two softly blended ellipsoids form the rounded head and base. Eight tapered arms sweep outwards and curl up from the table.',
    Colour: 'A pastel shell surrounds a soft jelly centre. The blush and smile follow the skin, and two rows of little suction cups turn with each arm.',
    Simulation: 'Region labels split lattice nodes between neighbouring arms, so each arm is a separate soft limb joined only at the body. Spatial-hash self collision keeps curled arms from passing through each other. Arm tips are softer than roots.',
    Interaction: 'Curl arms re-integrates each arm’s centreline with a stronger, tightening curvature and rewrites only the arm tets’ rest shapes, with staggered start times. White arms sweeps milky pigment from the tips towards the roots.',
  },
  defaults: { firmness: 0.38, damping: 0.35, glow: 0.4 },
  showGlow: true,
  camera: { az: 0.0, el: 0.295, fill: 0.536 },
  palettes: [
    { name: 'Peach', swatch: ['#f6c4b9', '#dd958e'], ...material({ shell: '#f6c4b9', scatter: '#f6c4b9', ref: 0.64, scatterK: 0.44, neutral: 0.09, dark: '#dd958e', darkAbs: 1.08, light: '#fffafa', core: '#f6c4b9', coreAbs: [2.2,2.2,2.2], coreK: 3.4, sucker: '#ffe6e6' }) },
    { name: 'Ice', swatch: ['#bcebf1', '#77bfd4'], ...material({ shell: '#bcebf1', scatter: '#bcebf1', ref: 0.64, scatterK: 0.44, neutral: 0.09, dark: '#77bfd4', darkAbs: 1.08, light: '#fffafa', core: '#bcebf1', coreAbs: [2.2,2.2,2.2], coreK: 3.4, sucker: '#ffe6e6' }) },
    { name: 'Pistachio', swatch: ['#cde6bf', '#91ba87'], ...material({ shell: '#cde6bf', scatter: '#cde6bf', ref: 0.64, scatterK: 0.44, neutral: 0.09, dark: '#91ba87', darkAbs: 1.08, light: '#fffafa', core: '#cde6bf', coreAbs: [2.2,2.2,2.2], coreK: 3.4, sucker: '#ffe6e6' }) },
  ],
  actions: [{ id: 'white', label: 'White arms', primary: true, toggle: true }, { id: 'curl', label: 'Curl arms', toggle: true }],
  readoutLabels: ['MASS', 'VOLUME', 'DENSITY', 'WIDTH'],

  build() {
    const frames = ARMS.map((a) => armFrame(a));
    return {
      main: {
        sdf: octopusSDF, bmin: [-1.1, 0, -1.1], bmax: [1.1, 0.95, 1.1], renderStep: 0.0124, cell: 0.072,
        labelFn: octoLabel, vertexLabel: octoLabel, coreSdf: octoCoreSDF, coreStep: 0.02,
        bubbles: { count: 22, rmin: 0.002, rmax: 0.008, depth: 0.02, seed: 5, accept: (x, y, z) => Math.hypot(x, z) < 0.35 },
        // 腕：根部较硬，向腕尖逐渐变软
        stiffFn: (x, y, z, label) => {
          if (!label) return 1.6;
          const p = armParam(x, y, z, frames);
          // 卷曲段需要支撑自身重量：卷曲区域略硬，腕中段较软
          return 2.4 - 1.1 * p.s + 3.4 * smoothstep(0.49, 0.69, p.s);
        },
        shellAttr: (P) => {
          const n = P.length / 3, a = new Float32Array(n * 4);
          for (let i = 0; i < n; i++) {
            const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2];
            const rr = Math.hypot(x, z);
            if (rr < 0.30 || y > 0.29 && rr < 0.50) continue;
            const p = armParam(x, y, z, frames);
            a[i * 4] = p.s * smoothstep(0.322, 0.505, rr); a[i * 4 + 1] = p.arm;
          }
          return a;
        },
      },
      parts: () => {
        const parts = [];
        // C 版豆豆眼沿表面法线略埋入头部，复用海豚眼睛的高光材质。
        for (const side of [-1, 1]) {
          const r = .0255, sp = surfacePoint(octopusSDF, [.184 * side, .428, 0], [0, 0, 1]);
          const c = sp.p.map((v, j) => v - r * .34 * sp.n[j]);
          parts.push({ name: 'eye', kind: 'opaque', matId: MAT.EYE_DARK,
            ...uvSphere(c, r, 24, 18, [1, 1.025, 1]), labelOf: () => 0 });
        }
        return parts.concat(buildSuckers());
      },
      trackers: {},
      frames,
    };
  },

  createController(app) {
    const { world } = app;
    const body = world.bodies[0];
    const frames0 = app.buildData.frames;
    // ---- 节点 → 腕参数映射（静止空间局部坐标） ----
    const R = world.rest;
    const map = [];
    const armTets = [];
    for (let n = body.n0; n < body.n1; n++) {
      const L = body.mesh.nodeLabel[n - body.n0];
      if (!L) continue;
      const i = L - 1, f = frames0[i];
      const x = R[n * 3], y = R[n * 3 + 1], z = R[n * 3 + 2];
      let best = 1e9, bk = 0;
      for (let k = 0; k < f.P.length; k++) { const p = f.P[k]; const d = (x - p[0]) ** 2 + (y - p[1]) ** 2 + (z - p[2]) ** 2; if (d < best) { best = d; bk = k; } }
      const p = f.P[bk], dx = x - p[0], dy = y - p[1], dz = z - p[2];
      const T = f.T[bk], B = f.B[bk], N = f.Nd[bk];
      map.push({ n, arm: i, k: bk, at: dx * T[0] + dy * T[1] + dz * T[2], ab: dx * B[0] + dy * B[1] + dz * B[2], an: dx * N[0] + dy * N[1] + dz * N[2] });
    }
    for (let t = body.t0; t < body.t1; t++) if (body.mesh.tetLabel[t - body.t0]) armTets.push(t);
    const armTetList = new Int32Array(armTets);
    const target = world.rest.slice();
    const prog = new Float32Array(ARM_COUNT);
    let curlOn = false, curlT = 0, whiteOn = false;
    app.whiteProgress = 0;
    let dirty = false;

    function applyCurl() {
      const fr = ARMS.map((a, i) => armFrame(a, 1 + 0.68 * easeInOut(prog[i]), 1 + 0.12 * easeInOut(prog[i])));
      for (const m of map) {
        const f = fr[m.arm], k = m.k, P = f.P[k], T = f.T[k], B = f.B[k], N = f.Nd[k];
        target[m.n * 3] = P[0] + T[0] * m.at + B[0] * m.ab + N[0] * m.an;
        target[m.n * 3 + 1] = P[1] + T[1] * m.at + B[1] * m.ab + N[1] * m.an;
        target[m.n * 3 + 2] = P[2] + T[2] * m.at + B[2] * m.ab + N[2] * m.an;
      }
      world.restQFrom(target, 0, 0, armTetList);
    }

    return {
      action(id) {
        if (id === 'curl') { curlOn = !curlOn; curlT = 0; return curlOn; }
        if (id === 'white') { whiteOn = !whiteOn; return whiteOn; }
      },
      update(dt) {
        curlT += dt;
        let changed = false;
        for (let i = 0; i < ARM_COUNT; i++) {
          const start = ARMS[i].delay + i * 0.05;
          if (curlT < start) continue;
          const tgt = curlOn ? 1 : 0;
          const v = prog[i] + Math.sign(tgt - prog[i]) * Math.min(Math.abs(tgt - prog[i]), dt / 0.9);
          if (v !== prog[i]) { prog[i] = v; changed = true; }
        }
        if (changed) { applyCurl(); dirty = true; }
        else if (dirty && !curlOn && prog.every((v) => v === 0)) { world.restQFrom(world.rest, 0, 0, armTetList); dirty = false; }
        const wt = whiteOn ? 1 : 0;
        app.whiteProgress += Math.sign(wt - app.whiteProgress) * Math.min(Math.abs(wt - app.whiteProgress), dt / 1.6);
        // 动作执行中（含等待与保持阶段）禁止休眠。
        return app.whiteProgress !== wt || prog.some(v => v !== (curlOn ? 1 : 0));
      },
      reset() {
        // 两个动作都从休息姿态重新开始，避免旧的渐变继续推进。
        curlOn = whiteOn = dirty = false;
        curlT = app.whiteProgress = 0;
        prog.fill(0);
        world.restQFrom(world.rest, 0, 0, armTetList);
      },
      state() { return { curl: curlOn, white: whiteOn }; },
      readouts() {
        const bb = world.bounds(body);
        const vol = app.volumeRatio();
        const w = Math.max(bb.max[0] - bb.min[0], bb.max[2] - bb.min[2]) * app.unitCm;
        return [
          { v: Math.round(app.massGrams).toLocaleString('en-US').replace(/,/g, ' '), u: 'g' },
          { v: (vol * 100).toFixed(1), u: '%' },
          { v: (app.densityRest / vol).toFixed(3), u: 'g/cm³' },
          { v: w.toFixed(1), u: 'cm' },
        ];
      },
    };
  },
};
