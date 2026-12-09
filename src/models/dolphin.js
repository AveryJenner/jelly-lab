// dolphin.js — 01 / Dolphin Jelly
import { dolphinSDF, dolphinBody, dolphinCoreSDF, YC, HT, HB, W } from './dolphinShape.js';
import { sphere } from '../geometry/sdf.js';
import { surfacePoint } from './shapes.js';
import { uvSphere, MAT } from './common.js';
import { material } from './palette.js';
import { SpineBend } from './actuators.js';
import { smoothstep } from '../math.js';

export default {
  key: 'dolphin', label: 'Dolphin', number: '045', modelId: 0,
  title: 'Dolphin Jelly',
  description: 'A bottlenose dolphin cast in two layers of soft, translucent jelly. Pull its fins, twist its body, or give its tail a little kick.',
  inside: {
    Shape: 'Signed distance field: cubic splines define elliptical cross-sections from the tail to the rounded melon, blended with a slender rostrum, a crescent blowhole cut, and swept fins with lens-shaped sections that thin towards their edges. Surface Nets extracts the render mesh.',
    Colour: 'Two jelly layers: a clear tinted shell with RGB Beer–Lambert absorption and a milky belly core whose thickness is integrated from its own geometry. Cape, counter-shading wave, eye stripe, mouth line and rake marks are computed in rest space, so they ride the deformation.',
    Simulation: 'XPBD on a 5-tet-per-cell lattice: co-rotational shape matching, signed-volume constraints with accumulated Lagrange multipliers, edge damping, floor friction and spatial-hash self collision. Fin roots are stiffer than fin tips.',
    Interaction: 'Kick tail rewrites the rest shape of the tail tets with a curvature wave that grows towards the flukes; the tail strikes the table and the reaction lifts the body. Spout fires soft-body droplets along the live blowhole normal — they can be grabbed and thrown.',
  },
  defaults: { firmness: 0.45, damping: 0.35, glow: 0.4 },
  showGlow: true,
  camera: { az: 0.42, el: 0.25, fill: 0.57 },
  palettes: [
    { name: 'Sky', swatch: ['#b9deef', '#75a9c6'], ...material({ shell: '#b9deef', scatter: '#b9deef', ref: 0.43, scatterK: 0.47, neutral: 0.10, dark: '#75a9c6', darkAbs: 1.11, light: '#fff9f4', core: '#fffbf7', coreAbs: [4,4,4], coreK: 6, drop: '#b9deef' }) },
    { name: 'Mint', swatch: ['#bfe8dc', '#72b6ac'], ...material({ shell: '#bfe8dc', scatter: '#bfe8dc', ref: 0.43, scatterK: 0.47, neutral: 0.10, dark: '#72b6ac', darkAbs: 1.11, light: '#fff9f4', core: '#fffbf7', coreAbs: [4,4,4], coreK: 6, drop: '#bfe8dc' }) },
    { name: 'Sakura', swatch: ['#f6ced8', '#ce879c'], ...material({ shell: '#f6ced8', scatter: '#f6ced8', ref: 0.43, scatterK: 0.47, neutral: 0.10, dark: '#ce879c', darkAbs: 1.11, light: '#fff9f4', core: '#fffbf7', coreAbs: [4,4,4], coreK: 6, drop: '#f6ced8' }) },
  ],
  actions: [{ id: 'kick', label: 'Kick tail', primary: true }, { id: 'spout', label: 'Spout' }],
  readoutLabels: ['MASS', 'VOLUME', 'LENGTH', 'LOOSE DROPS'],

  build() {
    return {
      main: {
        sdf: dolphinSDF, bmin: [-1.2, 0, -0.5], bmax: [1.03, 0.64, 0.5], renderStep: 0.0086, cell: 0.066,
        coreSdf: dolphinCoreSDF, coreStep: 0.02,
        bubbles: { count: 15, rmin: 0.0026, rmax: 0.009, depth: 0.014, seed: 3 },
        // 鳍：根部硬、尖端软
        stiffFn: (x, y, z) => {
          // 鳍根支撑镰刀形轮廓，胸鳍和尾鳍保留柔性。
          if (y > 0.27 && Math.abs(x) < 0.26) return 9;
          const d = dolphinBody(x, y, z);
          return d > 0.01 ? 1.35 - 0.8 * smoothstep(0.02, 0.2, d) : 1.0;
        },
        shellAttr: (P, N) => {
          const n = P.length / 3, a = new Float32Array(n * 4);
          for (let i = 0; i < n; i++) {
            const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2];
            const yc = YC(x), dy = y - yc;
            a[i * 4] = x; a[i * 4 + 1] = dy > 0 ? dy / HT(x) : dy / HB(x); a[i * 4 + 2] = z / W(x);
            a[i * 4 + 3] = smoothstep(0.004, 0.03, dolphinBody(x, y, z));
          }
          return a;
        },
      },
      parts: () => {
        const parts = [];
        for (const side of [1, -1]) {
          const sp = surfacePoint(dolphinSDF, [0.565, 0.139, 0], [0, 0, side]);
          const c = [sp.p[0] - sp.n[0] * 0.007, sp.p[1] - sp.n[1] * 0.007, sp.p[2] - sp.n[2] * 0.007];
          parts.push({ name: 'eye', kind: 'opaque', matId: MAT.EYE_DARK, ...uvSphere(c, 0.0155, 22, 16, [1.10, 0.94, 1]) });
        }
        return parts;
      },
      props: [{ key: 'drop', count: 8, matId: MAT.DROP, spec: {
        sdf: sphere([0, 0.06, 0], 0.05), bmin: [-0.065, 0, -0.065], bmax: [0.065, 0.12, 0.065], renderStep: 0.0085, cell: 0.034 } }],
      trackers: {
        beak: [0.993, 0.099, 0], notch: [-0.93, YC(-0.9), 0],
        blow: [0.43, YC(0.43) + HT(0.43) - 0.01, 0], blowUp: [0.43, YC(0.43) + HT(0.43) + 0.04, 0],
      },
    };
  },

  createController(app) {
    const { world } = app;
    const body = world.bodies[0];
    const bend = new SpineBend(world, body, { pivot: 0.3, xmin: -0.9, YC });
    let kickT = -1, spoutQ = [];
    const ctl = {
      action(id) {
        if (id === 'kick') kickT = 0;
        if (id === 'spout') { const t = app.time; spoutQ.push(t, t + 0.1, t + 0.2); }
      },
      update(dt) {
        // ---- Kick tail：沿脊柱向尾部增强的行波曲率 ----
        if (kickT >= 0) {
          kickT += dt;
          const T = 1.5;
          if (kickT > T) { kickT = -1; bend.restore(); }
          else {
            const env = Math.sin(Math.PI * Math.min(kickT / T, 1));
            const w = 2 * Math.PI * 1.25;
            bend.apply((x) => {
              const e = smoothstep(0.3, -0.85, x);
              return 3.0 * e * e * env * Math.sin(w * kickT - 3.2 * (0.3 - x));
            });
          }
        }
        // ---- Spout：沿实时喷水孔法线喷出凝胶液滴 ----
        while (spoutQ.length && spoutQ[0] <= app.time) {
          spoutQ.shift();
          const p = app.track('blow'), q = app.track('blowUp');
          let d = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
          const l = Math.hypot(...d) || 1; d = d.map((v) => v / l);
          const r = () => (Math.random() - 0.5) * 0.5;
          const sp = 3.3 + Math.random() * 0.5;
          app.spawn('drop', [q[0] + d[0] * 0.05, q[1] + d[1] * 0.05, q[2] + d[2] * 0.05], [d[0] * sp + r(), d[1] * sp, d[2] * sp + r()]);
        }
        // 动作执行中（含等待与保持阶段）禁止休眠。
        return kickT >= 0 || spoutQ.length > 0;
      },
      reset() { kickT = -1; spoutQ = []; bend.restore(); },
      readouts() {
        const a = app.track('beak'), b = app.track('notch');
        return [
          { v: Math.round(app.massGrams).toLocaleString('en-US').replace(/,/g, ' '), u: 'g' },
          { v: (app.volumeRatio() * 100).toFixed(1), u: '%' },
          { v: (Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) * app.unitCm).toFixed(1), u: 'cm' },
          { v: String(app.activeProps('drop')), u: '' },
        ];
      },
    };
    return ctl;
  },
};