// orca.js — 03 / Orca Jelly
import { orcaSDF, orcaTrunk, orcaCoreSDF, orcaLabel, fishSDF, mouthY, CORNER_X, GAP, FLUKE_Y, YC, HT, HB, W } from './orcaShape.js';
import { bindPoints, skinPoint } from '../geometry/skinning.js';
import { surfaceNets } from '../geometry/surfaceNets.js';
import { uvSphere, MAT } from './common.js';
import { surfacePoint, lathe, mergeMeshes } from './shapes.js';
import { material } from './palette.js';
import { SpineBend, easeInOut } from './actuators.js';
import { smoothstep, rng } from '../math.js';

const TOOTH = [[0,-.19,0], [.72,-.16,0], [.81,0,.1], [.61,.60,.55], [.32,1.09,.9], [.15,1.23,1], [0,1.26,1]].reverse();
const STOMACH = [[0.05, 0.2, 0.0], [0.18, 0.19, 0.06], [-0.08, 0.19, -0.05], [0.1, 0.25, -0.06], [-0.02, 0.25, 0.07]];

export default {
  key: 'orca', label: 'Orca', number: '047', modelId: 2,
  title: 'Orca Jelly',
  description: 'A soft-body orca cast in two layers of gummy jelly, lying on its belly on a table. Pull it about, twist it, feed it.',
  inside: {
    Shape: 'A broader swept cross-section with a blunt head bulb (no beak), a tall upright dorsal fin, broad paddle pectorals and heavy flukes with a centre notch. A slit and an inner cavity are carved from the SDF; region labels cut the tetrahedral lattice into a real upper and lower jaw.',
    Colour: 'Clear tinted gel over a milky core. White chin, throat, belly and flank patches, separate oval eye patches above the small wet eyes, and a grey saddle behind the fin are computed in rest space. Candy-white conical teeth line both jaws.',
    Simulation: 'XPBD shape matching and volume constraints on the lattice, with the jaw hinge driven by rewriting the rest shape of the jaw tets. Swallowed fish are bound to the orca’s tetrahedra so they ride every deformation inside the stomach.',
    Interaction: 'Feed drops a soft-body jelly fish; carry it to the mouth and the orca opens, catches and swallows it. Bite drives an elastic open–close with rebound. Tail slap lifts the flukes and slams them into the table.',
  },
  defaults: { firmness: 0.5, damping: 0.35, glow: 0.4 },
  showGlow: true,
  camera: { az: 0.46, el: 0.28, fill: 0.565 },
  palettes: [
    { name: 'Classic', swatch: ['#9a9ea6', '#24262b'], ...material({ shell: '#54585f', ref: 0.36, neutral: 0.6, scatter: '#9aa0a8', scatterK: 0.5, dark: '#070809', darkAbs: 2.6, light: '#f2f2ef', lightAbs: 0.12, core: '#f4f3ef', drop: '#c5c8cc' }) },
    { name: 'Mist', swatch: ['#adc9de', '#698ca8'], ...material({ shell: '#adc9de', scatter: '#adc9de', ref: 0.41, scatterK: 0.47, neutral: 0.17, dark: '#698ca8', darkAbs: 1.28, light: '#fffaf5', core: '#fffbf7', coreAbs: [4,4,4], coreK: 6 }) },
    { name: 'Taro', swatch: ['#d8c9eb', '#a08abd'], ...material({ shell: '#d8c9eb', scatter: '#d8c9eb', ref: 0.41, scatterK: 0.47, neutral: 0.17, dark: '#a08abd', darkAbs: 1.28, light: '#fffaf5', core: '#fffbf7', coreAbs: [4,4,4], coreK: 6 }) },
    { name: 'Milk Tea', swatch: ['#e7cfbb', '#b89077'], ...material({ shell: '#e7cfbb', scatter: '#e7cfbb', ref: 0.41, scatterK: 0.47, neutral: 0.17, dark: '#b89077', darkAbs: 1.28, light: '#fffaf5', core: '#fffbf7', coreAbs: [4,4,4], coreK: 6 }) },
  ],
  actions: [{ id: 'feed', label: 'Feed', primary: true }, { id: 'bite', label: 'Bite' }, { id: 'slap', label: 'Tail slap' }],
  readoutLabels: ['MASS', 'LENGTH', 'GAPE', 'FISH SWALLOWED'],

  build() {
    // 胃中小鱼（预先绑定到虎鲸四面体的槽位，吞下后激活显示）
    const fishMesh = surfaceNets(fishSDF, [-0.17, 0, -0.045], [0.11, 0.13, 0.045], 0.007);
    const R = rng(9);
    const stomach = STOMACH.map((c, i) => {
      const yaw = R() * Math.PI * 2, cs = Math.cos(yaw), sn = Math.sin(yaw), sc = 0.75;
      const P = new Float32Array(fishMesh.positions.length), N = new Float32Array(fishMesh.normals.length);
      for (let v = 0; v < P.length / 3; v++) {
        const x = fishMesh.positions[v * 3] * sc, y = (fishMesh.positions[v * 3 + 1] - 0.07) * sc, z = fishMesh.positions[v * 3 + 2] * sc;
        P[v * 3] = c[0] + x * cs + z * sn; P[v * 3 + 1] = c[1] + y; P[v * 3 + 2] = c[2] - x * sn + z * cs;
        const nx = fishMesh.normals[v * 3], nz = fishMesh.normals[v * 3 + 2];
        N[v * 3] = nx * cs + nz * sn; N[v * 3 + 1] = fishMesh.normals[v * 3 + 1]; N[v * 3 + 2] = -nx * sn + nz * cs;
      }
      return { name: 'stomach', kind: 'stomach', slot: i, matId: MAT.STOMACH, positions: P, normals: N, indices: fishMesh.indices, labelOf: () => 0 };
    });
    return {
      main: {
        sdf: orcaSDF, bmin: [-1.32, 0, -0.62], bmax: [1.03, 0.98, 0.62], renderStep: 0.0096, cell: 0.08,
        labelFn: orcaLabel, vertexLabel: orcaLabel, coreSdf: orcaCoreSDF, coreStep: 0.022,
        bubbles: { count: 20, rmin: 0.003, rmax: 0.010, depth: 0.014, seed: 8, accept: (x, y) => x < 0.82 && y > 0.07 },
        // 背鳍需支撑自身重量保持直立：根部明显更硬
        stiffFn: (x, y, z) => {
          // 支撑区进入背部，避免细鳍在根部形成柔软铰链。
          const base = smoothstep(0.22, 0.40, y) * (1 - smoothstep(0.24, 0.36, Math.abs(x)));
          if (base > 0) return 1 + base * (53 - 25 * smoothstep(0.54, 0.95, y));
          return orcaTrunk(x, y, z) > 0.01 ? 1.25 : 1;
        },
        shellAttr: (P) => {
          const n = P.length / 3, a = new Float32Array(n * 4);
          for (let i = 0; i < n; i++) {
            const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2];
            const dy = y - YC(x);
            a[i * 4] = x; a[i * 4 + 1] = dy > 0 ? dy / HT(x) : dy / HB(x); a[i * 4 + 2] = z / W(x);
            a[i * 4 + 3] = smoothstep(0.004, 0.03, orcaTrunk(x, y, z));
          }
          return a;
        },
      },
      parts: () => {
        const parts = [];
        for (const side of [1, -1]) {
          const sp = surfacePoint(orcaSDF, [0.6, 0.179, 0], [0, 0, side]);
          const c = [sp.p[0] - sp.n[0] * 0.008, sp.p[1] - sp.n[1] * 0.008, sp.p[2] - sp.n[2] * 0.008];
          parts.push({ name: 'eye', kind: 'opaque', matId: MAT.EYE_DARK, ...uvSphere(c, 0.0165, 22, 16, [1.2, 0.9, 1]), labelOf: () => 0 });
        }
        // 两排圆锥状糖果牙齿
        for (const jaw of [1, 2]) {
          const list = [];
          // 牙根沿椭圆牙床布置。上下排错开半个齿距，尖端略向口腔内收。
          const sign = jaw === 1 ? 1 : -1;
          for (const side of [1, -1]) for (let i = 0; i < 8; i++) {
            const x = .756 + .027 * i + (jaw === 2 ? .0135 : 0);
            const y = mouthY(x) + sign * (GAP(x) + .0008);
            const width = W(x) * Math.sqrt(Math.max(0, 1 - ((y-YC(x))/HT(x)) ** 2));
            const scale = .012 + .0017 * Math.sin(i * .45);
            list.push(lathe([x, y, side*(width-.021)], [0,-sign*.995,-side*.1], scale, TOOTH, 10));
          }
          parts.push({ name: 'teeth', kind: 'opaque', matId: MAT.TOOTH, ...mergeMeshes(list), labelOf: () => jaw });
        }
        return parts.concat(stomach);
      },
      props: [{ key: 'fish', count: 4, matId: MAT.FISH, spec: { sdf: fishSDF, bmin: [-0.17, 0, -0.045], bmax: [0.11, 0.13, 0.045], renderStep: 0.0065, cell: 0.03 } }],
      trackers: {
        snout: [0.985, 0.14, 0, 1], notch: [-1.07, FLUKE_Y, 0],
        mouth: [0.94, mouthY(0.94), 0, 1], hinge: [CORNER_X - 0.02, mouthY(CORNER_X), 0],
        upper: [0.92, mouthY(0.92) + 0.045, 0, 1], lower: [0.92, mouthY(0.92) - 0.045, 0, 2],
      },
    };
  },

  createController(app) {
    const { world } = app;
    const body = world.bodies[0];
    const R = world.rest;
    const mesh = body.mesh;
    // ---- 下颌/上颌铰链驱动 ----
    const hx = CORNER_X - 0.02, hy = mouthY(CORNER_X);
    const jawN = [], jawW = [];
    for (let n = body.n0; n < body.n1; n++) {
      const x = R[n * 3], y = R[n * 3 + 1], L = mesh.nodeLabel[n - body.n0];
      let w = 0;
      if (L === 2) w = -smoothstep(CORNER_X - 0.06, CORNER_X + 0.08, x);
      else if (L === 1) w = 0.55 * smoothstep(CORNER_X - 0.06, CORNER_X + 0.1, x);
      else if (x > CORNER_X - 0.2 && x < CORNER_X + 0.05) w = (y < hy ? -0.45 : 0.25) * smoothstep(CORNER_X - 0.2, CORNER_X, x);
      if (w !== 0) { jawN.push(n); jawW.push(w); }
    }
    const mark = new Uint8Array(world.n); for (const n of jawN) mark[n] = 1;
    const jawTets = [];
    for (let t = body.t0; t < body.t1; t++) { const T = world.tets; if (mark[T[t * 4]] || mark[T[t * 4 + 1]] || mark[T[t * 4 + 2]] || mark[T[t * 4 + 3]]) jawTets.push(t); }
    const jawTetList = new Int32Array(jawTets);
    const target = world.rest.slice();
    let gape = 0, gapeV = 0, gapeTarget = 0, jawActive = false;
    // 相邻颌节点不会触发常规自碰撞。在两侧牙床及中线建立成对的接触和开度限制。
    // 法向由头内两点给出，抓起和侧翻时跟随头部，不依赖世界竖直轴。
    const guides = bindPoints([.55,.29,0, .55,.095,0], 2, mesh);
    const pairs = [];
    for (let x = .711; x < .984; x += .012) {
      const y = mouthY(x), g = GAP(x);
      const width = W(x) * Math.sqrt(Math.max(0, 1 - ((y - g - YC(x)) / HT(x)) ** 2));
      for (const z of [.021 - width, 0, width - .021]) {
        const { idx, w } = bindPoints([x,y+g,z, x,y-g,z], 2, mesh, i => i + 1);
        let den = 0;
        for (let i = 0; i < 8; i++) {
          if (i >= 4) w[i] *= -1;
          den += w[i] * w[i] * world.invMass[idx[i]];
        }
        pairs.push({ idx, w, den, gap: g * 1.92, lever: x - CORNER_X });
      }
    }
    const u = [0,0,0], l = [0,0,0];
    world.colliders.push({ apply({ x, invMass }) {
      skinPoint(x, guides.idx, guides.w, 0, u);
      skinPoint(x, guides.idx, guides.w, 1, l);
      let a = u[0]-l[0], b = u[1]-l[1], c = u[2]-l[2];
      const len = Math.hypot(a,b,c) || 1;
      a /= len; b /= len; c /= len;
      // 上顶下颌时抓取位移可能超过一次接触校正，迭代消除邻近接触点的残差。
      for (let pass = 0; pass < 3; pass++) for (const p of pairs) {
        skinPoint(x, p.idx, p.w, 0, u);
        skinPoint(x, p.idx, p.w, 1, l); // 下颌权重已取负
        const dx = u[0]+l[0], dy = u[1]+l[1], dz = u[2]+l[2];
        let need = p.gap + p.lever * gape * .82 - (dx*a + dy*b + dz*c);
        let nx = a, ny = b, nz = c;
        // 闭合时优先防穿透。张开时按到嘴角的距离限制拉伸，侧向拖动同样生效。
        if (need <= 0) {
          const span = Math.hypot(dx, dy, dz);
          need = p.gap + p.lever * .97 - span;
          if (need >= 0) continue;
          nx = dx/span; ny = dy/span; nz = dz/span;
        }
        if (p.den <= 0) continue;
        const push = .76 * Math.max(-.009, Math.min(need, .016)) / p.den;
        for (let i = 0; i < 8; i++) {
          const n = p.idx[i], d = push * p.w[i] * invMass[n];
          x[3*n] += d*nx; x[3*n+1] += d*ny; x[3*n+2] += d*nz;
        }
      }
    } });

    function applyJaw(g) {
      for (let i = 0; i < jawN.length; i++) {
        const n = jawN[i], a = g * jawW[i], c = Math.cos(a), s = Math.sin(a);
        const dx = R[n * 3] - hx, dy = R[n * 3 + 1] - hy;
        target[n * 3] = hx + dx * c - dy * s; target[n * 3 + 1] = hy + dx * s + dy * c; target[n * 3 + 2] = R[n * 3 + 2];
      }
      world.restQFrom(target, 0, 0, jawTetList);
    }
    const bend = new SpineBend(world, body, { pivot: 0.25, xmin: -1.0, YC });
    let biteT = -1, slapT = -1, eatT = -1, swallowed = 0, stomachNext = 0;
    app.stomachActive = new Array(STOMACH.length).fill(false);

    const ctl = {
      action(id) {
        if (id === 'bite') biteT = 0;
        if (id === 'slap') slapT = 0;
        if (id === 'feed') {
          const r = Math.random;
          app.spawn('fish', [1.25 + r() * 0.25, 0.75 + r() * 0.2, 0.15 + r() * 0.35], [-0.4 * r(), 0, -0.2 * r()], r() * 6.28, (r() - 0.5) * 6);
        }
      },
      update(dt) {
        // ---- 喂食：小鱼靠近张开的嘴 → 张嘴、捕获、吞咽 ----
        const mouth = app.track('mouth');
        let near = false;
        for (const b of app.propBodies('fish')) {
          if (!b.active) continue;
          const c = world.centroid(b);
          const d = Math.hypot(c[0] - mouth[0], c[1] - mouth[1], c[2] - mouth[2]);
          if (d < 0.5) near = true;
          if (d < 0.22 && gape > 0.2 && eatT < 0) {
            app.releaseGrab(b);
            world.park(b);
            app.stomachActive[stomachNext] = true;
            stomachNext = (stomachNext + 1) % STOMACH.length;
            swallowed++;
            eatT = 0;
          }
        }
        // ---- 颌部目标角 ----
        gapeTarget = 0;
        if (near && eatT < 0) gapeTarget = 0.42;
        if (eatT >= 0) { eatT += dt; if (eatT > 0.6) eatT = -1; }
        if (biteT >= 0) {
          biteT += dt;
          if (biteT < 0.42) gapeTarget = 0.5; else if (biteT < 0.62) gapeTarget = 0;
          if (biteT > 1.0) biteT = -1;
        }
        // 颌部弹簧只允许向外张开，避免咬合回弹把两颌推过彼此
        gapeV += ((gapeTarget - gape) * 140 - gapeV * 13) * dt;
        gape += gapeV * dt;
        if (gape < 0) { gape = 0; gapeV = 0; }
        if (Math.abs(gape) > 1e-4 || Math.abs(gapeV) > 1e-3) { applyJaw(gape); jawActive = true; }
        else if (jawActive) { world.restQFrom(world.rest, 0, 0, jawTetList); jawActive = false; gape = 0; gapeV = 0; }
        // ---- Tail slap：抬起尾柄与尾鳍，快速拍击桌面 ----
        if (slapT >= 0) {
          slapT += dt;
          let a;
          if (slapT < 0.55) a = 1.9 * easeInOut(slapT / 0.55);
          else if (slapT < 0.72) a = 1.9 - 3.1 * easeInOut((slapT - 0.55) / 0.17);
          else if (slapT < 1.4) a = -1.2 * (1 - easeInOut((slapT - 0.72) / 0.68));
          else { a = 0; slapT = -1; bend.restore(); }
          if (slapT >= 0) bend.apply((x) => a * smoothstep(0.25, -0.75, x) ** 2 * 1.6);
        }
        // 动作执行中（含等待与保持阶段）禁止休眠。
        return biteT >= 0 || slapT >= 0 || eatT >= 0 || Math.abs(gapeTarget - gape) > 1e-4 || Math.abs(gapeV) > 1e-3;
      },
      reset() {
        biteT = slapT = eatT = -1; gape = gapeV = gapeTarget = 0; swallowed = 0; stomachNext = 0;
        app.stomachActive.fill(false);
        world.restQFrom(world.rest, 0, 0, jawTetList); jawActive = false; bend.restore();
      },
      readouts() {
        const a = app.track('snout'), b = app.track('notch');
        const h = app.track('hinge'), u = app.track('upper'), l = app.track('lower');
        // GAPE 表示当前两条颌向量的真实夹角，独立于整体旋转与初始开口。
        const a0 = u[0] - h[0], a1 = u[1] - h[1], a2 = u[2] - h[2];
        const b0 = l[0] - h[0], b1 = l[1] - h[1], b2 = l[2] - h[2];
        const cross = Math.hypot(a1 * b2 - a2 * b1, a2 * b0 - a0 * b2, a0 * b1 - a1 * b0);
        const gapeDeg = Math.atan2(cross, a0 * b0 + a1 * b1 + a2 * b2) * 180 / Math.PI;
        return [
          { v: Math.round(app.massGrams).toLocaleString('en-US').replace(/,/g, ' '), u: 'g' },
          { v: (Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) * app.unitCm).toFixed(1), u: 'cm' },
          { v: gapeDeg.toFixed(1), u: '°' },
          { v: String(swallowed), u: '' },
        ];
      },
    };
    return ctl;
  },
};